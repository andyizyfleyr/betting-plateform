import { and, count, eq, ne } from "drizzle-orm";
import { oddsCoverage, oddsProviderStats } from "@/lib/odds-1xbet";
import { NextResponse } from "next/server";
import {
  db,
  ensureHealthyDbConnection,
  getActiveDbPoolInfo,
  getCandidateDatabaseUrls,
} from "@/db";
import { ensureSeeded } from "@/db/seed";
import { adminSettings, matches, predictionQuestions } from "@/db/schema";
import { classifyServerError } from "@/lib/db-error";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { fcmStatus } from "@/lib/fcm";
import {
  smsPaymentSettings,
  smsGatewayConfigured,
  usableAccounts,
} from "@/lib/sms-payment/config";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function maskNumber(value: string | undefined): string | null {
  const clean = (value ?? "").trim();
  if (!clean) return null;
  if (clean.length <= 5) return `${clean.slice(0, 1)}…`;
  return `${clean.slice(0, 5)}…${clean.slice(-3)}`;
}

/**
 * Voyant du canal « Paiement par SMS » : permet de vérifier, sans session
 * admin, que le réglage enregistré est bien celui qui est servi aux clients
 * (et donc de distinguer un problème de configuration d'un problème d'app).
 * Aucune donnée sensible : numéro masqué, booléens et compteurs uniquement.
 */
async function smsChannelProbe() {
  try {
    await ensureAdminSettingsWarm({ keys: ["sms_payment"] });
    const settings = smsPaymentSettings();
    const usable = usableAccounts();
    return {
      enabled: settings.enabled,
      accountsWithNumber: usable.length,
      operator: usable[0]?.operator ?? null,
      payTo: maskNumber(usable[0]?.number),
      ussd: usable[0]?.ussd || null,
      windowMinutes: settings.windowMinutes,
      gateway: smsGatewayConfigured(),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "probe failed" };
  }
}

export async function GET() {
  const envKeys = getCandidateDatabaseUrls().map((c) => c.envName);
  // Voyant de contrôle du canal push admin : simple booléen, aucun secret.
  const fcm = fcmStatus();
  const push = {
    fcmConfigured: fcm.configured,
    fcmReason: fcm.reason,
    fcmSource: fcm.source,
  };
  try {
    await ensureHealthyDbConnection();
    await ensureSeeded();

    const [[live], [matchTotal], [predTotal]] = await Promise.all([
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
      db.select({ n: count() }).from(matches),
      db.select({ n: count() }).from(predictionQuestions),
    ]);

    // Couverture réelle du bookmaker : combien de matchs réels ont une cote de référence.
    const coverageRows = await db
      .select({
        homeTeam: matches.homeTeam,
        awayTeam: matches.awayTeam,
        status: matches.status,
        homeScore: matches.homeScore,
        awayScore: matches.awayScore,
        startsAt: matches.startsAt,
      })
      .from(matches)
      .where(and(eq(matches.source, "manual"), ne(matches.status, "finished")))
      .limit(500);

    // Trace du tick cron (admin_settings) : le refresh cotes tourne dans l'isolate du
    // cron — sans marqueur DB, son passage serait invisible depuis cette instance.
    const [oddsRefreshRow] = await db
      .select({ value: adminSettings.value })
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, "cron_odds_refresh"))
      .limit(1);

    return NextResponse.json({
      ok: true,
      db: "connected",
      pool: getActiveDbPoolInfo(),
      envKeys,
      push,
      sms: await smsChannelProbe(),
      matchesCount: matchTotal?.n ?? 0,
      predictionsCount: predTotal?.n ?? 0,
      liveMatch: live ?? null,
      liveOdds: oddsProviderStats(),
      cronOddsRefresh:
        (oddsRefreshRow?.value as Record<string, unknown> | undefined) ?? null,
      oddsCoverage: oddsCoverage(coverageRows),
      ts: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[health] DB check failed:", err);
    const classified = classifyServerError(err);
    return NextResponse.json(
      {
        ok: false,
        db: "error",
        envKeys,
        push,
        code: classified.code,
        error: classified.message,
        detail: classified.detail,
      },
      { status: classified.status },
    );
  }
}
