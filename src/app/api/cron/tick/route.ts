import { timingSafeEqual } from "crypto";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { flushPushNotifications } from "@/lib/push-notifications";
import { count, eq } from "drizzle-orm";
import { NextRequest, NextResponse, after } from "next/server";
import { db } from "@/db";
import { consumeRecentEngineMilestone, runLiveEngine } from "@/db/engine";
import { ensureSeeded } from "@/db/seed";
import { adminSettings, appUser, matches, predictionQuestions } from "@/db/schema";
import {
  ensureMatchStoreHydrated,
  getCachedActiveVirtualMatches,
  getCachedOpenManualMatches,
  invalidateAllActiveCaches,
} from "@/lib/active-state-cache";
import { pruneExpiredIdempotencyKeys } from "@/lib/idempotency";
import { ensureMlLoaded, retrainAllMlModels } from "@/lib/ml-engine";
import { oddsProviderStats, refreshOddsProvider } from "@/lib/odds-1xbet";
import { expireStaleGatewayDeposits } from "@/lib/payments";
import { expireStaleSmsPayments } from "@/lib/sms-payment/service";
import { sweepAdminAlerts } from "@/lib/admin-push";
import { ensureOpenPredictions, settleResolvedQuestions } from "@/lib/predictions";
import { syncRealMatchesThrottled } from "@/lib/real-sports-feed";
import {
  invalidatePublicApiCaches,
  rejectUnexpectedQueryParams,
} from "@/lib/response-cache";
import { getAuthUserId } from "@/lib/session";
import { settleFinishedBets } from "@/lib/settle";
import { syncPlatformStateThrottled } from "@/lib/sync-throttle";
import { checkActiveVisitorsForCron } from "@/lib/visitor-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Le cron externe (cron-job.org) appelle `mode=light` toutes les 60 s. Le
// plafond de 5 min transformait 4 appels sur 5 en « skipped » et cassait la
// cadence virtuelle ; 45 s laisse passer chaque appel sans autoriser un déluge.
const MIN_UNAUTH_CRON_INTERVAL_MS = 45_000;
/** Dernier passage du refresh cotes lancé par ce tick — visible en prod via /api/health. */
const ODDS_REFRESH_KEY = "cron_odds_refresh";
let lastCronRunAtMs = 0;

function safeBearerEquals(headerValue: string | null, expectedSecret: string): boolean {
  if (!headerValue) return false;
  const expected = `Bearer ${expectedSecret}`;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Mode léger (« light ») conçu pour tourner toutes les ~25 min — planifié UNIQUEMENT par
 * cron-job.org (le GitHub Actions `virtual-heartbeat.yml` n'est qu'un secours manuel,
 * aucun `schedule:` dans les workflows — un seul scheduler automatique, cf. #8)
 * tout en préservant ~75 % du quota mensuel gratuit de calcul Neon PostgreSQL :
 *  - Zéro ré-entraînement ML lourd (réservé au mode `full` nocturne, déclenché par un
 *    planificateur externe : `?mode=full` ou le header `X-Cron-Mode: full`).
 *  - Zéro requête ESPN si aucun match réel n'est en cours, en attente de fin ou à moins de 3h.
 *  - Clôture immédiate des matchs terminés, règlement des paris / combinés / prédictions
 *    et purge ciblée du cache Edge CDN uniquement en cas de changement réel.
 */
async function runLightCronTick() {
  const now = Date.now();

  // Ne démarre la synchronisation Cron que s'il y a 0 visiteur actif (< 3 min) :
  // tant qu'au moins un visiteur navigue sur le site, ses requêtes font déjà tourner
  // le moteur en temps réel — le Cron se met donc immédiatement en attente (0 SQL en RAM chaude).
  const visitorStatus = await checkActiveVisitorsForCron(now);
  if (visitorStatus.hasActiveVisitors) {
    // Même avec un visiteur actif, le cron doit garantir le coup d'envoi de la
    // minute : le trafic peut être sur une page qui ne fait pas tourner le
    // moteur (admin, compte, pari…). On saute seulement les tâches lourdes.
    await ensureSeeded();
    await ensureMatchStoreHydrated();
    await runLiveEngine();
    if (consumeRecentEngineMilestone()) {
      invalidateAllActiveCaches(true);
    }
    return {
      ok: true,
      mode: "light" as const,
      skippedHeavy: true,
      reason: "visitors_active" as const,
      virtualEngine: "ran" as const,
      detectedVia: visitorStatus.detectedVia,
      lastVisitorAgoSec: visitorStatus.lastVisitorAgoSec,
      activeVirtualCount: getCachedActiveVirtualMatches().length,
      syncedAt: new Date(now).toISOString(),
    };
  }

  // Cotes bookmaker : sans visiteur, aucune route de trafic ne rafraîchit les flux1xbet
  // (au-delà d1 h, oddsCoverage et les cotes book retombent à0). On les repousse depuis ce
  // tick cron-job.org existant (~25 min) — non bloquant : la réponse part immédiatement et
  // settlements/push ne sont jamais retardés par un timeout du provider. Le throttle interne
  // (TTL12 s /300 s) évite tout travail superflu quand du trafic vient de rafraîchir.
  after(async () => {
    await refreshOddsProvider().catch(() => undefined);
    // Trace persistante AVEC l'état des flux : le refresh tourne dans l'isolate du cron
    // (RAM par isolate) — seule la DB permet de prouver son passage et son résultat
    // depuis /api/health (autre isolate). lineQuotes/liveQuotes >0 = flux récupérés.
    const st = oddsProviderStats();
    const value = {
      at: new Date().toISOString(),
      lineQuotes: st.line.quotes,
      liveQuotes: st.live.quotes,
      lineError: st.line.lastError,
      liveError: st.live.lastError,
    };
    await db
      .insert(adminSettings)
      .values({ settingKey: ODDS_REFRESH_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: adminSettings.settingKey,
        set: { value, updatedAt: new Date() },
      })
      .catch(() => undefined);
  });

  await ensureSeeded();
  await ensureMlLoaded();
  await ensureMatchStoreHydrated();

  const openManual = getCachedOpenManualMatches().filter((m) => m.autoSync);
  const hasRelevantRealMatch = openManual.some(
    (m) =>
      m.status === "live" ||
      m.feedFinishedAt != null ||
      !m.externalId ||
      !m.feedSyncedAt ||
      m.startsAt.getTime() <= now + 3 * 3600_000
  );

  const [, realSummary] = await Promise.all([
    runLiveEngine(),
    hasRelevantRealMatch ? syncRealMatchesThrottled(false) : Promise.resolve(null),
  ]);

  const hadVirtualMilestone = consumeRecentEngineMilestone();
  const realChanged =
    Boolean(realSummary) &&
    ((realSummary?.settledCount ?? 0) > 0 || (realSummary?.syncedCount ?? 0) > 0);

  await Promise.all([settleFinishedBets(), settleResolvedQuestions()]);
  await Promise.all([
    ensureOpenPredictions(now),
    expireStaleGatewayDeposits(),
    // Paiements par SMS dont la fenêtre de 30 min est dépassée (1 UPDATE ciblé).
    expireStaleSmsPayments(),
  ]);

  if (hadVirtualMilestone || realChanged) {
    invalidateAllActiveCaches(true);
  }

  await ensureMatchStoreHydrated();
  const activeVirtual = getCachedActiveVirtualMatches();
  const activeManual = getCachedOpenManualMatches();

  return {
    ok: true,
    mode: "light" as const,
    syncedAt: new Date().toISOString(),
    realFeedChecked: hasRelevantRealMatch,
    realSync: realSummary,
    activeVirtualCount: activeVirtual.length,
    openRealCount: activeManual.length,
  };
}

/**
 * Point d'entrée autonome des planificateurs externes :
 * - `cron-job.org` toutes les ~25 min, en mode `light` (par défaut) ;
 * - GitHub Actions `virtual-heartbeat.yml` (secours manuel), mode `light` ;
 * - un appel nocturne explicite en mode `full` (`?mode=full` ou `X-Cron-Mode: full`).
 *
 * Sur Cloudflare, le cron quotidien du Worker ne couvre que `/api/cron/archive`
 * (`wrangler.jsonc`) ; le tick reste volontairement piloté en externe.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  enterDbEgressRoute("GET /api/cron/tick");
  if (params.size > 1 || (params.size === 1 && !params.has("mode"))) {
    return rejectUnexpectedQueryParams("Seul le paramètre optionnel mode=light|full est autorisé");
  }
  const queryMode = params.get("mode");
  if (queryMode !== null && queryMode !== "light" && queryMode !== "full") {
    return rejectUnexpectedQueryParams("Valeur mode invalide (attendu : light ou full)");
  }

  const headerMode = req.headers.get("x-cron-mode")?.trim().toLowerCase();
  const ua = req.headers.get("user-agent")?.toLowerCase() ?? "";
  const isVercelNightlyCron = ua.includes("vercel-cron"); // compatibilité Vercel
  // Par défaut, tout moniteur externe (cron-job.org, UptimeRobot…) exécute le mode `light`
  // économe en quota Neon sans nécessiter ni header ni paramètre d'URL. Un appel explicite
  // (`mode=full`, `X-Cron-Mode: full`) — ou l'ancien UA `vercel-cron/1.0` — exécute la
  // maintenance complète + ML.
  const isFullMode =
    queryMode === "full" ||
    headerMode === "full" ||
    (isVercelNightlyCron && queryMode !== "light" && headerMode !== "light");
  const isLightMode = !isFullMode;

  const cronSecret = process.env.CRON_SECRET?.trim();
  if (cronSecret) {
    if (!safeBearerEquals(req.headers.get("authorization"), cronSecret)) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }
  } else {
    // Si CRON_SECRET n'est pas défini, n'autorise qu'un admin authentifié ou au maximum
    // 1 exécution toutes les 5 minutes pour empêcher tout épuisement malveillant du quota Neon.
    const uid = await getAuthUserId(req);
    let isAdmin = false;
    if (uid) {
      const [u] = await db
        .select({ role: appUser.role })
        .from(appUser)
        .where(eq(appUser.id, uid));
      isAdmin = u?.role === "admin";
    }
    const now = Date.now();
    if (!isAdmin && now - lastCronRunAtMs < MIN_UNAUTH_CRON_INTERVAL_MS) {
      return NextResponse.json(
        { ok: true, skipped: true, reason: "Cron déjà exécuté récemment" },
        { status: 200 }
      );
    }
    lastCronRunAtMs = now;
  }

  try {
    if (isLightMode) {
      const lightResult = await runLightCronTick();
      await ensureSeeded();
      await flushPushNotifications().catch((e) => console.error("[push] cron", e));
      // Alertes de l'app admin (dépôts SMS à valider, passerelle muette).
      await sweepAdminAlerts().catch((e) => console.error("[admin-push] cron", e));
      return NextResponse.json(lightResult);
    }

    await ensureSeeded();
    await syncPlatformStateThrottled(true, { fromCron: true });
    await flushPushNotifications().catch((e) => console.error("[push] cron", e));
    await sweepAdminAlerts().catch((e) => console.error("[admin-push] cron", e));
    await pruneExpiredIdempotencyKeys();
    const ml = await retrainAllMlModels();
    invalidatePublicApiCaches(true);

    const [[liveRow], [upcomingCount], [openPreds]] = await Promise.all([
      db
        .select({
          id: matches.id,
          homeTeam: matches.homeTeam,
          awayTeam: matches.awayTeam,
          minute: matches.minute,
          homeScore: matches.homeScore,
          awayScore: matches.awayScore,
        })
        .from(matches)
        .where(eq(matches.status, "live"))
        .limit(1),
      db
        .select({ n: count() })
        .from(matches)
        .where(eq(matches.status, "upcoming")),
      db
        .select({ n: count() })
        .from(predictionQuestions)
        .where(eq(predictionQuestions.status, "open")),
    ]);

    return NextResponse.json({
      ok: true,
      mode: "full",
      syncedAt: new Date().toISOString(),
      liveMatch: liveRow ?? null,
      upcomingCount: upcomingCount?.n ?? 0,
      openPredictions: openPreds?.n ?? 0,
      mlVersion: ml.sharpMeta.version,
    });
  } catch (err) {
    console.error("[cron/tick] failed:", err);
    return NextResponse.json({ ok: false, error: "Erreur de synchronisation" }, { status: 500 });
  }
}
