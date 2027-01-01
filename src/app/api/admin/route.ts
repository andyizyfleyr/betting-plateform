import { schedulePushNotifications } from "@/lib/push-notifications";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { adminPublicUserColumns, requireAdmin } from "@/lib/admin-auth";
import { db } from "@/db";
import { grantDepositBonusInTx } from "@/lib/deposit-bonus";
import {
  backdateStartsAtForMinute,
  demoteOtherLiveMatches,
  forceMatchFinalScore,
  getAdminMatchForecasts,
  lockMatchScenario,
  rerollMatchScenario,
  setScenarioMode,
  unlockMatchScenario,
} from "@/db/engine";
import { liveOddsFor, pickScorerName, type MatchTimelineEvent } from "@/db/fixtures";
import {
  appUser,
  bets,
  comboBets,
  deposits,
  matches,
  predictionBets,
  predictionQuestions,
  walletAdjustments,
  withdrawals,
  type MatchRow,
  type PredictionOption,
  type RealMatchStats,
} from "@/db/schema";
import { publicUser, hashPassword } from "@/lib/auth";
import { getBettingLimits, saveBettingLimits, validateBettingLimits } from "@/lib/betting-limits";
import { getCachedAdminMlOverview, getCachedAdminPanel, invalidateAdminPanelCache } from "@/lib/admin-panel-cache";
import { invalidateAllActiveCaches, notifyBetsSettledOrMutated } from "@/lib/active-state-cache";
import { settlePendingCombos, resolveComboLegStatus } from "@/lib/combo";
import { getComboBoostSettings } from "@/lib/admin-settings-server";
import {
  creditedPayoutForCombo,
  creditedPayoutForSimpleBet,
  lookupSelection,
  preMatchSelectionCatalogue,
  resolveRealBetOutcome,
  rollupComboAfterEdit,
} from "@/lib/bet-selection-edit";
import { settlementPayout } from "@/lib/settlement-payout";
import { invalidateHouseHealthCache } from "@/lib/house-brain";
import { invalidatePublicApiCaches } from "@/lib/response-cache";
import { customMarketOdds, isKnownMarket, marketLabelFor, marketOutcomeSettled, minuteNumber } from "@/lib/markets";
import { displayHydrationColumns } from "@/lib/match-hydration-projection";
import { reconcileRedCardCounts, sanitizeMatchEvents } from "@/lib/match-events";
import { getAdminMlOverview, retrainAllMlModels } from "@/lib/ml-engine";
import {
  createEspnMatchPredictionQuestion,
  PREDICTION_MATCH_RULES,
  reopenSettledQuestion,
  round2,
  settleQuestion,
  slugifyOptionKey,
} from "@/lib/predictions";
import { OFFERED_SOCCER_LEAGUES, isAllowedRealLeague } from "@/lib/real-leagues";
import {
  discoverUpcomingRealMatches,
  getRealMatchSettlementMode,
  setRealMatchSettlementMode,
  syncRealMatchesThrottled,
  syncSingleRealMatchNow,
} from "@/lib/real-sports-feed";
import { STALE_LATENCY_MS } from "@/lib/risk";
import { invalidateUserSessionCache } from "@/lib/session";
import { logAdminAction } from "@/lib/admin-audit";
import { settleFinishedBets, settleMatchBets, voidMatchBets } from "@/lib/settle";
import { resetSyncThrottle, syncPlatformStateThrottled } from "@/lib/sync-throttle";
import { teamLogo } from "@/lib/team-logos";
import { VIRTUAL_MATCH_SECONDS } from "@/lib/virtual-match";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADMIN_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  "CDN-Cache-Control": "private, no-store",
  "Vercel-CDN-Cache-Control": "private, no-store",
  Vary: "Cookie, Accept-Encoding",
  "X-Content-Type-Options": "nosniff",
} as const;

// Projection des matchs affichés dans l'admin : même contenu utile que l'affichage
// public (score, minute, cotes, marchés personnalisés, scénario), sans l'historique
// de cotes (`tick_history`) qu'aucun écran d'administration n'utilise.
const adminMatchColumns = {
  ...displayHydrationColumns,
  tickHistory: sql<MatchRow["tickHistory"]>`'[]'::jsonb`,
};

/** Statistiques synchronisées du tableau de bord + listes de pilotage. */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/admin");
  const auth = await requireAdmin(req);
  if (typeof auth !== "number") return auth;

  // Synchronise le moteur live et les règlements sans forcer les appels externes à chaque poll
  await syncPlatformStateThrottled(false);

  // Le panneau est interrogé toutes les 5 s : le payload complet est servi depuis la
  // RAM pendant 10 s (voir `admin-panel-cache.ts`). Toute mutation admin vide ce cache.
  const payload = await getCachedAdminPanel(buildAdminPanel);
  return NextResponse.json(payload, { headers: ADMIN_NO_STORE_HEADERS });
}

/** Construit le payload complet du panneau (hors autorisation et synchronisation). */
async function buildAdminPanel(): Promise<Record<string, unknown>> {

  // 1 seule requête SQL CTE pour agréger les 12 indicateurs globaux du dashboard admin (au lieu de 12 allers-retours SQL)
  const aggRes = await db.execute(sql`
    SELECT
      (SELECT COUNT(*)::int FROM "app_user") AS total_users,
      (SELECT COALESCE(SUM("balance"), 0)::float8 FROM "app_user") AS total_balance,
      (SELECT COUNT(*)::int FROM "bets") AS total_bets,
      (SELECT COUNT(*)::int FROM "prediction_bets") AS total_pred_bets,
      (SELECT COUNT(*)::int FROM "combo_bets") AS total_combo_bets,
      (SELECT COUNT(*)::int FROM "deposits") AS total_deposits,
      (SELECT COUNT(*)::int FROM "withdrawals" WHERE "status" = 'pending') AS pending_wd_count,
      (SELECT COUNT(*)::int FROM "matches" WHERE "status" = 'live') AS live_matches,
      (SELECT COUNT(*)::int FROM "prediction_questions" WHERE "status" = 'open') AS open_questions,
      (SELECT COALESCE(SUM("stake"), 0)::float8 FROM "bets") AS sport_stake,
      (SELECT COALESCE(SUM(CASE
        WHEN "status" = 'won' THEN "potential_win"
        WHEN "status" = 'cashed' THEN COALESCE("cash_out_amount", 0)
        WHEN "status" = 'void' THEN "stake"
        ELSE 0 END), 0)::float8 FROM "bets") AS sport_payouts,
      (SELECT COALESCE(SUM("stake"), 0)::float8 FROM "prediction_bets") AS pred_stake,
      (SELECT COALESCE(SUM(CASE
        WHEN "status" = 'won' THEN "potential_win"
        WHEN "status" = 'cashed' THEN COALESCE("cash_out_amount", 0)
        WHEN "status" = 'void' THEN "stake"
        ELSE 0 END), 0)::float8 FROM "prediction_bets") AS pred_payouts,
      (SELECT COALESCE(SUM("stake"), 0)::float8 FROM "combo_bets") AS combo_stake,
      (SELECT COALESCE(SUM(CASE
        WHEN "status" = 'won' THEN "potential_win"
        WHEN "status" = 'cashed' THEN COALESCE("cash_out_amount", 0)
        WHEN "status" = 'void' THEN "stake"
        ELSE 0 END), 0)::float8 FROM "combo_bets") AS combo_payouts
  `);

  const agg = (aggRes.rows?.[0] ?? {}) as Record<string, number | string | null>;
  const totalUsers = { value: Number(agg.total_users ?? 0) };
  const totalBets = { value: Number(agg.total_bets ?? 0) };
  const totalPredBets = { value: Number(agg.total_pred_bets ?? 0) };
  const totalComboBets = { value: Number(agg.total_combo_bets ?? 0) };
  const totalDeposits = { value: Number(agg.total_deposits ?? 0) };
  const pendingWdCount = { value: Number(agg.pending_wd_count ?? 0) };
  const liveMatch = { n: Number(agg.live_matches ?? 0) };
  const openQuestions = { n: Number(agg.open_questions ?? 0) };
  const totalBalance = { value: Number(agg.total_balance ?? 0) };

  const stake = round2(
    Number(agg.sport_stake ?? 0) + Number(agg.pred_stake ?? 0) + Number(agg.combo_stake ?? 0)
  );
  const payouts = round2(
    Number(agg.sport_payouts ?? 0) + Number(agg.pred_payouts ?? 0) + Number(agg.combo_payouts ?? 0)
  );

  const [
    users,
    betsRows,
    depRows,
    wdRows,
    manualMatchRows,
    virtualMatchRows,
    questionRows,
    predBetsRows,
    comboRows,
  ] = await Promise.all([
    db.select(adminPublicUserColumns).from(appUser).orderBy(desc(appUser.id)),
    db.select().from(bets).orderBy(desc(bets.placedAt)).limit(200),
    db.select().from(deposits).orderBy(desc(deposits.createdAt)).limit(100),
    db.select().from(withdrawals).orderBy(desc(withdrawals.createdAt)).limit(100),
    db
      .select(adminMatchColumns)
      .from(matches)
      .where(eq(matches.source, "manual"))
      .orderBy(
        sql`CASE ${matches.status} WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END`,
        sql`CASE WHEN ${matches.status} IN ('live', 'upcoming') THEN EXTRACT(EPOCH FROM ${matches.startsAt}) ELSE -EXTRACT(EPOCH FROM COALESCE(${matches.finishedAt}, ${matches.startsAt})) END ASC`,
        matches.id
      )
      .limit(100),
    db
      .select(adminMatchColumns)
      .from(matches)
      .where(ne(matches.source, "manual"))
      .orderBy(
        sql`CASE ${matches.status} WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END`,
        sql`CASE WHEN ${matches.status} IN ('live', 'upcoming') THEN EXTRACT(EPOCH FROM ${matches.startsAt}) ELSE -EXTRACT(EPOCH FROM COALESCE(${matches.finishedAt}, ${matches.startsAt})) END ASC`,
        matches.id
      )
      .limit(40),
    db.select().from(predictionQuestions).orderBy(desc(predictionQuestions.id)).limit(120),
    db.select().from(predictionBets).orderBy(desc(predictionBets.placedAt)).limit(200),
    db.select().from(comboBets).orderBy(desc(comboBets.placedAt)).limit(120),
  ]);
  const matchRows = [...manualMatchRows, ...virtualMatchRows];

  const userNameMap = new Map(users.map((u) => [u.id, u.name]));
  const userCountryMap = new Map(users.map((u) => [u.id, u.countryCode ?? "FR"]));
  const userCurrencyMap = new Map(users.map((u) => [u.id, u.currency ?? "EUR"]));

  const seenQ = new Set<string>();
  const uniqueQuestions = questionRows.filter((q) => {
    const k = q.question.trim().toLowerCase();
    if (seenQ.has(k)) return false;
    seenQ.add(k);
    return true;
  });

  const pendingDepCount = depRows.filter((d) => d.status === "pending_review").length;
  const [ml, scenarioInfo, realSettlementMode] = await Promise.all([
    getCachedAdminMlOverview(getAdminMlOverview),
    getAdminMatchForecasts(matchRows),
    getRealMatchSettlementMode(),
  ]);

  const bettingLimits = await getBettingLimits();
  return {
    bettingLimits,
    ml,
    scenarioMode: scenarioInfo.mode,
    realSettlementMode,
    officialLeagues: OFFERED_SOCCER_LEAGUES,
    matchForecasts: scenarioInfo.forecasts,
    stats: {
      totalUsers: totalUsers?.value ?? 0,
      totalBets:
        (totalBets?.value ?? 0) + (totalPredBets?.value ?? 0) + (totalComboBets?.value ?? 0),
      sportsBets: totalBets?.value ?? 0,
      predBets: totalPredBets?.value ?? 0,
      comboBets: totalComboBets?.value ?? 0,
      deposits: Number(totalDeposits?.value ?? 0),
      pendingDeposits: pendingDepCount,
      pendingWithdrawals: Number(pendingWdCount?.value ?? 0),
      stake,
      payouts,
      balance: round2(Number(totalBalance?.value ?? 0)),
      liveMatches: liveMatch?.n ?? 0,
      openQuestions: openQuestions?.n ?? 0,
      netRevenue: round2(stake - payouts),
    },
    users,
    bets: (() => {
      const mById = new Map(matchRows.map((m) => [m.id, m]));
      return betsRows.map((b) => {
        const m = b.matchId ? mById.get(b.matchId) : undefined;
        return {
          ...b,
          homeLogo: teamLogo(b.homeTeam, m?.homeLogo),
          awayLogo: teamLogo(b.awayTeam, m?.awayLogo),
          matchSource: m?.source ?? null,
          homeScore: m?.homeScore ?? null,
          awayScore: m?.awayScore ?? null,
          selectionLabel: isKnownMarket(b.market)
            ? (marketLabelFor(b.market, b.selection, b.homeTeam, b.awayTeam) ?? b.selectionLabel)
            : b.selectionLabel,
        };
      });
    })(),
    predictionBets: predBetsRows,
    comboBets: (() => {
      const mById = new Map(matchRows.map((m) => [m.id, m]));
      return comboRows.map((cb) => ({
        ...cb,
        legs: (cb.legs ?? []).map((l) => {
          if (l.kind !== "sport") return l;
          const m = l.matchId ? mById.get(l.matchId) : undefined;
          const homeTeam = l.homeTeam || m?.homeTeam;
          const awayTeam = l.awayTeam || m?.awayTeam;
          return {
            ...l,
            homeTeam,
            awayTeam,
            homeLogo: teamLogo(homeTeam, l.homeLogo ?? m?.homeLogo),
            awayLogo: teamLogo(awayTeam, l.awayLogo ?? m?.awayLogo),
            matchSource: m?.source ?? null,
            homeScore: m?.homeScore ?? null,
            awayScore: m?.awayScore ?? null,
            selectionLabel:
              homeTeam && awayTeam && isKnownMarket(l.market)
                ? (marketLabelFor(l.market, l.selection, homeTeam, awayTeam) ?? l.selectionLabel)
                : l.selectionLabel,
          };
        }),
      }));
    })(),
    deposits: depRows.map((d) => ({
      ...d,
      userName: userNameMap.get(d.userId) ?? `Joueur #${d.userId}`,
      userCountryCode: userCountryMap.get(d.userId) ?? "FR",
      userCurrency: userCurrencyMap.get(d.userId) ?? "EUR",
    })),
    withdrawals: wdRows.map((w) => ({
      ...w,
      userName: userNameMap.get(w.userId) ?? `Joueur #${w.userId}`,
      userCountryCode: userCountryMap.get(w.userId) ?? "FR",
      userCurrency: userCurrencyMap.get(w.userId) ?? "EUR",
    })),
    matches: matchRows.map((m) => {
      const cleanEvents = sanitizeMatchEvents(m.events, m.homeScore, m.awayScore);
      const { redHome, redAway } = reconcileRedCardCounts(
        m.events,
        cleanEvents,
        m.redHome,
        m.redAway
      );
      return {
        ...m,
        events: cleanEvents,
        redHome,
        redAway,
        homeLogo: teamLogo(m.homeTeam, m.homeLogo),
        awayLogo: teamLogo(m.awayTeam, m.awayLogo),
      };
    }),
    questions: uniqueQuestions.map((q) => ({
      ...q,
      resolvesAt: q.resolvesAt.toISOString(),
      resolvedAt: q.resolvedAt ? q.resolvedAt.toISOString() : null,
    })),
  };
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  enterDbEgressRoute("POST /api/admin");
  if (typeof auth !== "number") return auth;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
  }

  const action = String(body.action ?? "");
  const res = await handleAdminPost(body, action, auth);

  // Toute mutation admin invalide immédiatement les caches RAM et déclenche en arrière-plan
  // la purge `Vercel-Cache-Tag` (sans émettre d'en-tête HTTP synchrone trompeur).
  invalidateAllActiveCaches();
  invalidateAdminPanelCache();
  invalidatePublicApiCaches(true, true);
  return res;
}

async function handleAdminPost(
  body: Record<string, unknown>,
  action: string,
  actorId: number
): Promise<NextResponse> {
  try {
    resetSyncThrottle();
    if (action === "setBettingLimits") {
      const limits = validateBettingLimits(body.limits);
      if (!limits) return NextResponse.json({ error: "Limites de paris invalides" }, { status: 400 });
      await saveBettingLimits(limits);
      await logAdminAction({
        actorId,
        action: "setBettingLimits",
        targetType: "platform",
        summary: "Limites de paris de la plateforme mises à jour",
        details: limits as unknown as Record<string, unknown>,
      });
      return NextResponse.json({ ok: true, limits });
    }
    if (action === "setBalance") {
      const userId = Number(body.userId);
      const rawNum = Number(body.amount);
      const amount = Number.isFinite(rawNum)
        ? Math.round(rawNum * 1_000_000) / 1_000_000
        : null;
      if (!userId || amount == null || amount < 0) {
        return NextResponse.json({ error: "Montant valide requis (≥ 0)" }, { status: 400 });
      }
      const [prevUser] = await db
        .select({ balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, userId));
      if (!prevUser) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });

      const delta = Math.round((amount - (prevUser.balance ?? 0)) * 1_000_000) / 1_000_000;
      const [u] = await db
        .update(appUser)
        .set({ balance: amount })
        .where(eq(appUser.id, userId))
        .returning();
      if (Math.abs(delta) >= 0.0001) {
        await db.insert(walletAdjustments).values({
          userId,
          amount: delta,
          reason: `Mise à jour manuelle du solde`,
        });
      }
      await logAdminAction({
        actorId,
        action: "setBalance",
        targetType: "user",
        targetId: userId,
        summary: `Solde de ${u.name} fixé à ${amount} € (${delta >= 0 ? "+" : ""}${delta} €)`,
        details: { before: prevUser.balance ?? 0, after: amount, delta },
      });
      return NextResponse.json({ ok: true, user: publicUser(u) });
    }

    /**
     * Annulation + remboursement d'un pari (sport, pronostic ou combiné).
     * Cas d'usage : cote erronée, sélection mal réglée, geste commercial.
     * Refusé si le pari est déjà gagné, vendu (cash out) ou déjà annulé.
     */
    if (action === "voidBet") {
      const kind = String(body.kind ?? "");
      const betId = Number(body.id);
      if (!Number.isSafeInteger(betId) || betId <= 0 || !["sport", "prediction", "combo"].includes(kind)) {
        return NextResponse.json({ error: "Pari invalide" }, { status: 400 });
      }

      const outcome = await db.transaction(async (tx) => {
        let userId = 0;
        let stake = 0;
        let status = "";
        let label = "";
        let playerName = "";

        if (kind === "sport") {
          const [row] = await tx.select().from(bets).where(eq(bets.id, betId)).for("update");
          if (!row) return { error: "Pari introuvable", code: 404 as const };
          ({ userId, stake, status } = row);
          label = `${row.homeTeam} – ${row.awayTeam} · ${row.selectionLabel}`;
        } else if (kind === "prediction") {
          const [row] = await tx.select().from(predictionBets).where(eq(predictionBets.id, betId));
          if (!row) return { error: "Pronostic introuvable", code: 404 as const };
          ({ userId, stake, status } = row);
          label = `Pronostic · ${row.selectionLabel}`;
        } else {
          const [row] = await tx.select().from(comboBets).where(eq(comboBets.id, betId)).for("update");
          if (!row) return { error: "Combiné introuvable", code: 404 as const };
          ({ userId, stake, status } = row);
          label = `Combiné ${(row.legs ?? []).length} sélections`;
        }

        if (status === "void") return { error: "Ce pari est déjà annulé", code: 400 as const };
        if (status === "won" || status === "cashed") {
          return {
            error:
              status === "cashed"
                ? "Pari déjà vendu (cash out) : le rembourser créerait un double paiement"
                : "Pari déjà gagné et payé : utilise plutôt un crédit de solde",
            code: 400 as const,
          };
        }

        const now = new Date();
        if (kind === "sport") {
          await tx
            .update(bets)
            .set({ status: "void", settledAt: now, stakeReturned: stake })
            .where(eq(bets.id, betId));
        } else if (kind === "prediction") {
          await tx
            .update(predictionBets)
            .set({ status: "void", settledAt: now })
            .where(eq(predictionBets.id, betId));
        } else {
          await tx
            .update(comboBets)
            .set({ status: "void", settledAt: now })
            .where(eq(comboBets.id, betId));
        }

        const [player] = await tx
          .update(appUser)
          .set({ balance: sql`${appUser.balance} + ${stake}` })
          .where(eq(appUser.id, userId))
          .returning({ id: appUser.id, name: appUser.name, balance: appUser.balance });
        playerName = player?.name ?? "";

        await tx.insert(walletAdjustments).values({
          userId,
          amount: stake,
          reason: `Pari annulé par l'administration (remboursement de la mise)`,
        });

        return { userId, stake, label, playerName, balance: player?.balance ?? 0, code: 200 as const };
      });

      if ("error" in outcome) {
        return NextResponse.json({ error: outcome.error }, { status: outcome.code });
      }

      await logAdminAction({
        actorId,
        action: "voidBet",
        targetType: "bet",
        targetId: betId,
        summary: `${kind === "combo" ? "Combiné" : kind === "prediction" ? "Pronostic" : "Pari"} n°${betId} annulé et ${outcome.stake} € remboursés à ${outcome.playerName}`,
        details: { kind, stake: outcome.stake, label: outcome.label, userId: outcome.userId },
      });
      invalidateAdminPanelCache();
      invalidateAllActiveCaches();
      schedulePushNotifications();
      return NextResponse.json({ ok: true, refunded: outcome.stake, balance: outcome.balance });
    }

    /**
     * Modification par l'admin de la sélection d'un pari joueur (simple ou
     * sélection de combiné) sur MATCH RÉEL — possible même après la fin des
     * matchs et le règlement. La cote du ticket est conservée (seul le choix
     * change) ; le pari est re-réglié selon la nouvelle sélection et le solde
     * du joueur est ajusté de la différence exacte.
     */
    if (action === "editBetSelection") {
      const kind = String(body.kind ?? "");
      const betId = Number(body.id);
      const legIndexRaw = body.legIndex;
      const legIndex = legIndexRaw == null || legIndexRaw === "" ? null : Number(legIndexRaw);
      const market = String(body.market ?? "").trim();
      const selection = String(body.selection ?? "").trim();

      if (!Number.isSafeInteger(betId) || betId <= 0 || !["sport", "combo"].includes(kind)) {
        return NextResponse.json({ error: "Pari invalide" }, { status: 400 });
      }
      if (legIndex != null && (!Number.isSafeInteger(legIndex) || legIndex < 0)) {
        return NextResponse.json({ error: "Sélection invalide" }, { status: 400 });
      }
      if (kind === "sport" && legIndex != null) {
        return NextResponse.json({ error: "Paramètre legIndex inattendu" }, { status: 400 });
      }
      if (!market || !selection) {
        return NextResponse.json({ error: "Marché et sélection requis" }, { status: 400 });
      }

      const nowMs = Date.now();
      const outcome = await db.transaction(async (tx) => {
        if (kind === "sport") {
          const [betRow] = await tx.select().from(bets).where(eq(bets.id, betId)).for("update");
          if (!betRow) return { error: "Pari introuvable", code: 404 as const };
          if (betRow.status === "cashed") {
            return {
              error: "Pari vendu (cash out) : la modification de sélection est impossible",
              code: 409 as const,
            };
          }
          const [matchRow] = betRow.matchId
            ? await tx.select().from(matches).where(eq(matches.id, betRow.matchId))
            : [null];
          if (!matchRow) return { error: "Match introuvable", code: 404 as const };
          if (matchRow.source !== "manual") {
            return {
              error: "Matchs réels uniquement : ce pari porte sur un match virtuel",
              code: 409 as const,
            };
          }
          if (market === betRow.market && selection === betRow.selection) {
            return { error: "Sélection inchangée", code: 400 as const };
          }

          const hit = lookupSelection(preMatchSelectionCatalogue(matchRow), market, selection);
          if (!hit) {
            return { error: "Sélection inconnue sur ce match (hors catalogue)", code: 400 as const };
          }

          const oldPayout = creditedPayoutForSimpleBet(betRow);
          const newOutcome = resolveRealBetOutcome(matchRow, market, selection, nowMs);
          let newStatus: "pending" | "won" | "lost" | "void" = "pending";
          let newPayout = 0;
          let settledAt: Date | null = null;
          if (newOutcome) {
            newStatus = newOutcome.voided ? "void" : newOutcome.won ? "won" : "lost";
            newPayout = settlementPayout(betRow, newOutcome.won, newOutcome.voided);
            const rawFinishedMs = matchRow.finishedAt ? matchRow.finishedAt.getTime() : nowMs;
            const minSettledMs = betRow.placedAt ? betRow.placedAt.getTime() + 1_000 : 0;
            settledAt = new Date(Math.min(nowMs, Math.max(minSettledMs, rawFinishedMs)));
          }
          const closingOdds =
            customMarketOdds(matchRow.markets ?? null, market, selection) ??
            (market === "result"
              ? selection === "home"
                ? matchRow.oddsHome
                : selection === "draw"
                  ? matchRow.oddsDraw
                  : matchRow.oddsAway
              : null) ??
            betRow.odds;

          const delta = round2(newPayout - oldPayout);
          await tx
            .update(bets)
            .set({
              market,
              selection,
              selectionLabel: hit.label,
              status: newStatus,
              settledAt,
              closingOdds,
            })
            .where(eq(bets.id, betId));

          if (Math.abs(delta) >= 0.0001) {
            await tx
              .update(appUser)
              .set({ balance: sql`${appUser.balance} + ${delta}` })
              .where(eq(appUser.id, betRow.userId));
            await tx.insert(walletAdjustments).values({
              userId: betRow.userId,
              amount: delta,
              reason: `Re-règlement après modification de sélection (Pari n°${betId})`,
            });
          }

          return {
            userId: betRow.userId,
            delta,
            newStatus,
            summary: `Pari n°${betId} · ${matchRow.homeTeam} – ${matchRow.awayTeam} : ${betRow.selectionLabel} → ${hit.label} (cote ${betRow.odds} conservée)`,
            details: {
              kind: "sport",
              before: { market: betRow.market, selection: betRow.selection, selectionLabel: betRow.selectionLabel, status: betRow.status, payout: oldPayout },
              after: { market, selection, selectionLabel: hit.label, status: newStatus, payout: newPayout },
              odds: betRow.odds,
              delta,
            },
            code: 200 as const,
          };
        }

        // kind === "combo"
        const [cbRow] = await tx.select().from(comboBets).where(eq(comboBets.id, betId)).for("update");
        if (!cbRow) return { error: "Combiné introuvable", code: 404 as const };
        if (cbRow.status === "cashed") {
          return {
            error: "Combiné vendu (cash out) : la modification de sélection est impossible",
            code: 409 as const,
          };
        }
        const legs = cbRow.legs ?? [];
        if (legIndex == null || legIndex >= legs.length) {
          return { error: "Sélection du combiné requise", code: 400 as const };
        }
        const leg = legs[legIndex];
        if (leg.kind !== "sport") {
          return {
            error: "Seules les sélections sport (matchs réels) sont modifiables",
            code: 409 as const,
          };
        }
        const [matchRow] = leg.matchId
          ? await tx.select().from(matches).where(eq(matches.id, leg.matchId))
          : [null];
        if (!matchRow) return { error: "Match introuvable", code: 404 as const };
        if (matchRow.source !== "manual") {
          return {
            error: "Matchs réels uniquement : cette sélection porte sur un match virtuel",
            code: 409 as const,
          };
        }
        if (market === leg.market && selection === leg.selection) {
          return { error: "Sélection inchangée", code: 400 as const };
        }

        const hit = lookupSelection(preMatchSelectionCatalogue(matchRow), market, selection);
        if (!hit) {
          return { error: "Sélection inconnue sur ce match (hors catalogue)", code: 400 as const };
        }

        const matchMap = new Map([[matchRow.id, matchRow]]);
        const editedPending = {
          ...leg,
          market,
          selection,
          selectionLabel: hit.label,
          status: "pending" as const,
        };
        const resolvedStatus = resolveComboLegStatus(editedPending, matchMap, new Map(), { nowMs });
        const nextLegs = legs.map((l, i) =>
          i === legIndex ? { ...editedPending, status: resolvedStatus } : l,
        );

        const oldPayout = creditedPayoutForCombo(cbRow);
        const boost = await getComboBoostSettings();
        const resolvedAtMs =
          matchRow.finishedAt != null
            ? matchRow.finishedAt.getTime()
            : resolvedStatus === "pending"
              ? null
              : nowMs;
        const rollup = rollupComboAfterEdit(cbRow, nextLegs, boost, resolvedAtMs, nowMs);
        const delta = round2(rollup.payout - oldPayout);

        await tx
          .update(comboBets)
          .set({
            legs: nextLegs,
            status: rollup.status,
            potentialWin: rollup.potentialWin,
            settledAt: rollup.settledAt,
          })
          .where(eq(comboBets.id, betId));

        if (Math.abs(delta) >= 0.0001) {
          await tx
            .update(appUser)
            .set({ balance: sql`${appUser.balance} + ${delta}` })
            .where(eq(appUser.id, cbRow.userId));
          await tx.insert(walletAdjustments).values({
            userId: cbRow.userId,
            amount: delta,
            reason: `Re-règlement après modification de sélection (Combiné n°${betId}, sélection ${legIndex + 1})`,
          });
        }

        return {
          userId: cbRow.userId,
          delta,
          newStatus: rollup.status,
          summary: `Combiné n°${betId} · sélection ${legIndex + 1} : ${leg.selectionLabel} → ${hit.label} (cote ${leg.odds} conservée)`,
          details: {
            kind: "combo",
            legIndex,
            before: { market: leg.market, selection: leg.selection, selectionLabel: leg.selectionLabel, status: leg.status },
            after: { market, selection, selectionLabel: hit.label, status: resolvedStatus },
            comboBefore: { status: cbRow.status, potentialWin: cbRow.potentialWin, payout: oldPayout },
            comboAfter: { status: rollup.status, potentialWin: rollup.potentialWin, payout: rollup.payout },
            odds: leg.odds,
            delta,
          },
          code: 200 as const,
        };
      });

      if ("error" in outcome) {
        return NextResponse.json({ error: outcome.error }, { status: outcome.code });
      }

      await logAdminAction({
        actorId,
        action: "editBetSelection",
        targetType: "bet",
        targetId: betId,
        summary: outcome.summary,
        details: outcome.details,
      });
      invalidateAdminPanelCache();
      notifyBetsSettledOrMutated([outcome.userId]);
      invalidateHouseHealthCache();
      schedulePushNotifications();
      return NextResponse.json({
        ok: true,
        delta: outcome.delta,
        newStatus: outcome.newStatus,
      });
    }

    // --- Gestion avancée des joueurs (suspension, plafond, mot de passe) ---
    if (action === "suspendUser") {
      const userId = Number(body.userId);
      if (!userId) return NextResponse.json({ error: "Utilisateur requis" }, { status: 400 });
      const suspended = Boolean(body.suspended);
      const untilMs = Number(body.suspendedUntilMs);
      const until =
        Number.isFinite(untilMs) && untilMs > 0 ? new Date(untilMs) : null;
      const [u] = await db
        .update(appUser)
        .set({
          suspended,
          suspendedUntil: suspended ? until : null,
          // Toute suspension invalide les sessions existantes.
          tokenVersion: suspended ? sql`${appUser.tokenVersion} + 1` : appUser.tokenVersion,
        })
        .where(eq(appUser.id, userId))
        .returning();
      if (!u) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
      // Invalide immédiatement la session en cache (le tokenVersion bump invalide aussi le JWT).
      invalidateUserSessionCache(userId);
      invalidateAllActiveCaches(true);
      await logAdminAction({
        actorId,
        action: suspended ? "suspendUser" : "restoreUser",
        targetType: "user",
        targetId: userId,
        summary: suspended
          ? `Joueur ${u.name} suspendu${until ? ` jusqu'au ${until.toISOString().slice(0, 10)}` : ""}`
          : `Joueur ${u.name} rétabli`,
        details: { until: until ? until.toISOString() : null },
      });
      return NextResponse.json({ ok: true, user: publicUser(u) });
    }

    if (action === "setUserStakeLimit") {
      const userId = Number(body.userId);
      const rawLimit = Number(body.stakeLimit);
      if (!userId || !Number.isFinite(rawLimit) || rawLimit < 0) {
        return NextResponse.json({ error: "Plafond valide requis (≥ 0)" }, { status: 400 });
      }
      const [u] = await db
        .update(appUser)
        .set({ stakeLimit: Math.round(rawLimit * 1_000_000) / 1_000_000 })
        .where(eq(appUser.id, userId))
        .returning();
      if (!u) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
      await logAdminAction({
        actorId,
        action: "setUserStakeLimit",
        targetType: "user",
        targetId: userId,
        summary: `Plafond de mise de ${u.name} fixé à ${u.stakeLimit} €`,
        details: { stakeLimit: u.stakeLimit },
      });
      return NextResponse.json({ ok: true, user: publicUser(u) });
    }

    if (action === "resetUserPassword") {
      const userId = Number(body.userId);
      const rawPw = String(body.password ?? "");
      if (!userId || rawPw.length < 8) {
        return NextResponse.json({ error: "Mot de passe ≥ 8 caractères requis" }, { status: 400 });
      }
      const [u] = await db
        .update(appUser)
        .set({
          passwordHash: hashPassword(rawPw),
          tokenVersion: sql`${appUser.tokenVersion} + 1`,
        })
        .where(eq(appUser.id, userId))
        .returning();
      if (!u) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
      invalidateAllActiveCaches(true);
      await logAdminAction({
        actorId,
        action: "resetUserPassword",
        targetType: "user",
        targetId: userId,
        summary: `Mot de passe de ${u.name} réinitialisé par l'administration`,
      });
      return NextResponse.json({ ok: true, user: publicUser(u) });
    }

    // --- Rôle administrateur : promotion / révocation sans SQL ---
    if (action === "setUserRole") {
      const userId = Number(body.userId);
      const nextRole = body.role === "admin" ? "admin" : "user";
      if (!userId) return NextResponse.json({ error: "Utilisateur requis" }, { status: 400 });

      const [target] = await db
        .select({ id: appUser.id, name: appUser.name, email: appUser.email, role: appUser.role })
        .from(appUser)
        .where(eq(appUser.id, userId));
      if (!target) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });

      const currentRole = target.role === "admin" ? "admin" : "user";
      if (currentRole === nextRole) {
        return NextResponse.json({ ok: true, unchanged: true, role: currentRole });
      }
      if (nextRole === "user") {
        if (userId === actorId) {
          return NextResponse.json(
            { error: "Vous ne pouvez pas retirer votre propre accès administrateur" },
            { status: 400 }
          );
        }
        const [counts] = await db
          .select({ admins: sql<number>`count(*)::int` })
          .from(appUser)
          .where(eq(appUser.role, "admin"));
        if (Number(counts?.admins ?? 0) <= 1) {
          return NextResponse.json(
            { error: "Il doit rester au moins un administrateur sur la plateforme" },
            { status: 400 }
          );
        }
      }

      // Le bump de `token_version` prend effet immédiatement : un admin rétrogradé
      // perd son accès à la requête suivante, sans attendre l'expiration du jeton.
      const [u] = await db
        .update(appUser)
        .set({ role: nextRole, tokenVersion: sql`${appUser.tokenVersion} + 1` })
        .where(eq(appUser.id, userId))
        .returning();
      if (!u) return NextResponse.json({ error: "Utilisateur introuvable" }, { status: 404 });
      invalidateUserSessionCache(userId);
      invalidateAllActiveCaches(true);
      await logAdminAction({
        actorId,
        action: nextRole === "admin" ? "grantAdmin" : "revokeAdmin",
        targetType: "admin",
        targetId: userId,
        summary:
          nextRole === "admin"
            ? `${u.name} (${u.email ?? "sans e-mail"}) devient administrateur`
            : `Accès administrateur retiré à ${u.name} (${u.email ?? "sans e-mail"})`,
        details: { before: currentRole, after: nextRole },
      });
      return NextResponse.json({ ok: true, user: publicUser(u) });
    }

    if (action === "addMatch") {
      const home = String(body.home ?? "").trim();
      const away = String(body.away ?? "").trim();
      if (!home || !away) {
        return NextResponse.json({ error: "Les deux équipes sont requises" }, { status: 400 });
      }
      if (home.toLowerCase() === away.toLowerCase()) {
        return NextResponse.json({ error: "Les deux équipes doivent être différentes" }, { status: 400 });
      }
      const league = String(body.league ?? "Football").trim() || "Football";
      const oddsHome = Math.max(1.02, roundNumber(body.oddsHome) ?? 1.9);
      const oddsDraw = Math.max(1.02, roundNumber(body.oddsDraw) ?? 3.3);
      const oddsAway = Math.max(1.02, roundNumber(body.oddsAway) ?? 3.1);
      const status = body.status === "live" ? "live" : "upcoming";
      const source = body.source === "virtual" ? "virtual" : "manual";

      let startsAt = new Date(status === "live" ? Date.now() : Date.now() + 10 * 60_000);
      if (typeof body.startsAt === "string" && body.startsAt.trim()) {
        const parsed = new Date(body.startsAt);
        if (!Number.isNaN(parsed.getTime())) startsAt = parsed;
      }

      const rawMarkets = Array.isArray(body.markets) ? (body.markets as unknown[]) : null;
      const markets =
        rawMarkets && rawMarkets.length > 0
          ? rawMarkets.map((mm) => {
              const g = mm as {
                key?: string;
                label?: string;
                short?: string;
                outcomes?: unknown[];
                rows?: unknown[];
              };
              return {
                key: String(g.key ?? ""),
                label: String(g.label ?? ""),
                short: String(g.short ?? ""),
                outcomes: Array.isArray(g.outcomes)
                  ? g.outcomes.map((oo) => {
                      const o = oo as { key?: string; label?: string; short?: string; odds?: number };
                      return {
                        key: String(o.key ?? ""),
                        label: String(o.label ?? ""),
                        short: String(o.short ?? ""),
                        odds: Math.max(1.02, roundNumber(o.odds) ?? 2),
                      };
                    })
                  : [],
                rows: Array.isArray(g.rows)
                  ? g.rows.map((rr) => {
                      const r = rr as { label?: string; outcomes?: unknown[] };
                      return {
                        label: String(r.label ?? ""),
                        outcomes: Array.isArray(r.outcomes)
                          ? r.outcomes.map((oo) => {
                              const o = oo as { key?: string; label?: string; short?: string; odds?: number };
                              return {
                                key: String(o.key ?? ""),
                                label: String(o.label ?? ""),
                                short: String(o.short ?? ""),
                                odds: Math.max(1.02, roundNumber(o.odds) ?? 2),
                              };
                            })
                          : [],
                      };
                    })
                  : undefined,
              };
            })
          : null;

      let h = oddsHome;
      let d = oddsDraw;
      let a = oddsAway;
      if (markets) {
        const res = markets.find((m) => m.key === "result");
        const pick = (k: string) => res?.outcomes.find((o) => o.key === k)?.odds;
        const vh = pick("home");
        const vd = pick("draw");
        const va = pick("away");
        if (vh) h = vh;
        if (vd) d = vd;
        if (va) a = va;
      }

      const customHomeLogo =
        typeof body.homeLogo === "string" && body.homeLogo.trim() ? body.homeLogo.trim() : null;
      const customAwayLogo =
        typeof body.awayLogo === "string" && body.awayLogo.trim() ? body.awayLogo.trim() : null;
      const externalId =
        source === "manual" && typeof body.externalId === "string" && body.externalId.trim()
          ? body.externalId.trim()
          : null;
      const externalLeague =
        source === "manual" &&
        typeof body.externalLeague === "string" &&
        body.externalLeague.trim()
          ? body.externalLeague.trim()
          : null;
      const autoSync =
        source === "manual"
          ? body.autoSync === undefined
            ? true
            : Boolean(body.autoSync)
          : false;

      if (source === "manual" && !isAllowedRealLeague(externalLeague, league)) {
        return NextResponse.json({ error: "Cette compétition réelle ne fait pas partie des compétitions autorisées" }, { status: 400 });
      }

      if (externalId) {
        const [dup] = await db
          .select({ id: matches.id })
          .from(matches)
          .where(eq(matches.externalId, externalId))
          .limit(1);
        if (dup) {
          return NextResponse.json(
            { error: "Cette affiche officielle est déjà importée dans les matchs réels" },
            { status: 400 }
          );
        }
      }

      const [m] = await db
        .insert(matches)
        .values({
          sport: "football",
          league,
          homeTeam: home,
          awayTeam: away,
          homeLogo: teamLogo(home, customHomeLogo),
          awayLogo: teamLogo(away, customAwayLogo),
          homeScore: status === "live" ? 0 : null,
          awayScore: status === "live" ? 0 : null,
          status,
          minute: status === "live" ? "1'" : null,
          startsAt,
          oddsHome: h,
          oddsDraw: d,
          oddsAway: a,
          suspended: false,
          redHome: 0,
          redAway: 0,
          events: [],
          tickHistory: [],
          regime: source === "manual" && !externalId ? "admin_odds_locked" : "balanced",
          homeForm: 1,
          awayForm: 1,
          markets,
          source,
          ...(source === "virtual"
            ? { virtualDurationSeconds: VIRTUAL_MATCH_SECONDS }
            : {}),
          externalId,
          externalLeague,
          autoSync,
        })
        .returning();

      let syncedMatch = m;
      if (m && source === "manual" && autoSync) {
        const refreshed = await syncSingleRealMatchNow(m.id).catch(() => null);
        if (refreshed) syncedMatch = refreshed;
      }
      return NextResponse.json({ ok: true, match: syncedMatch });
    }

    if (action === "discoverRealMatches") {
      const rawSlug =
        typeof body.leagueSlug === "string" && body.leagueSlug.trim()
          ? body.leagueSlug.trim()
          : "top";
      const leagueSlug = rawSlug === "all" ? "top" : rawSlug;
      if (leagueSlug !== "top" && !isAllowedRealLeague(leagueSlug)) {
        return NextResponse.json({ error: "Compétition non autorisée" }, { status: 400 });
      }
      const daysAhead =
        typeof body.daysAhead === "number" && Number.isFinite(body.daysAhead)
          ? Math.max(1, Math.min(14, Math.round(body.daysAhead)))
          : 7;

      const { fixtures, reachable, extendedWindow } = await discoverUpcomingRealMatches(
        leagueSlug,
        daysAhead
      );
      return NextResponse.json({
        ok: true,
        reachable,
        extendedWindow,
        fixtures,
      });
    }

    if (action === "discoverPredictionFixtures") {
      const rawSlug =
        typeof body.leagueSlug === "string" && body.leagueSlug.trim()
          ? body.leagueSlug.trim()
          : "top";
      const leagueSlug = rawSlug === "all" ? "top" : rawSlug;
      if (leagueSlug !== "top" && !isAllowedRealLeague(leagueSlug)) {
        return NextResponse.json({ error: "Compétition non autorisée" }, { status: 400 });
      }
      const daysAhead =
        typeof body.daysAhead === "number" && Number.isFinite(body.daysAhead)
          ? Math.max(1, Math.min(14, Math.round(body.daysAhead)))
          : 7;

      const { fixtures, reachable } = await discoverUpcomingRealMatches(
        leagueSlug,
        daysAhead
      );

      const refs = fixtures.map((f) => f.externalId);
      const linkedByRef = new Map<string, string[]>();
      if (refs.length > 0) {
        const linked = await db
          .select({
            ref: predictionQuestions.sourceRef,
            rule: predictionQuestions.rule,
          })
          .from(predictionQuestions)
          .where(
            and(
              eq(predictionQuestions.source, "espn_match"),
              eq(predictionQuestions.status, "open"),
              inArray(predictionQuestions.sourceRef, refs)
            )
          );
        for (const l of linked) {
          if (!l.ref) continue;
          const arr = linkedByRef.get(l.ref) ?? [];
          arr.push(l.rule);
          linkedByRef.set(l.ref, arr);
        }
      }

      return NextResponse.json({
        ok: true,
        reachable,
        fixtures: fixtures.map((f) => ({
          ...f,
          predictionLinkedRules: linkedByRef.get(f.externalId) ?? [],
        })),
      });
    }

    if (action === "importPredictionQuestion") {
      const fx = (body.fixture ?? {}) as Record<string, unknown>;
      const externalId = String(fx.externalId ?? "").trim();
      const externalLeague = String(fx.externalLeague ?? "").trim();
      const homeTeam = String(fx.homeTeam ?? "").trim();
      const awayTeam = String(fx.awayTeam ?? "").trim();
      if (!externalId || !homeTeam || !awayTeam) {
        return NextResponse.json({ error: "Affiche incomplète" }, { status: 400 });
      }
      if (!externalLeague || !isAllowedRealLeague(externalLeague)) {
        return NextResponse.json({ error: "Compétition non autorisée" }, { status: 400 });
      }
      const startsAt = new Date(String(fx.startsAt ?? ""));
      if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
        return NextResponse.json({ error: "Match déjà commencé ou date invalide" }, { status: 400 });
      }
      const rule =
        typeof body.rule === "string" &&
        (PREDICTION_MATCH_RULES as readonly string[]).includes(body.rule)
          ? body.rule
          : "over25";
      const numOdds = (v: unknown): number | null => {
        const n = Number(v);
        return Number.isFinite(n) && n > 1.01 ? n : null;
      };
      const res = await createEspnMatchPredictionQuestion({
        externalId,
        externalLeague,
        homeTeam,
        awayTeam,
        startsAt,
        rule,
        oddsHome: numOdds(fx.oddsHome),
        oddsDraw: numOdds(fx.oddsDraw),
        oddsAway: numOdds(fx.oddsAway),
      }, { fetchLines: true });
      return NextResponse.json({
        ok: true,
        created: res.created,
        duplicate: !res.created,
        id: res.id ?? null,
      });
    }

    if (action === "importRealMatches") {
      const rawFixtures = Array.isArray(body.fixtures) ? body.fixtures : [];
      if (rawFixtures.length === 0) {
        return NextResponse.json({ error: "Aucune affiche sélectionnée" }, { status: 400 });
      }

      const existingRows = await db
        .select({ externalId: matches.externalId })
        .from(matches)
        .where(eq(matches.source, "manual"));
      const importedSet = new Set(
        existingRows
          .map((r) => r.externalId)
          .filter((x): x is string => typeof x === "string" && x.length > 0)
      );

      const rowsToInsert: Array<typeof matches.$inferInsert> = [];
      const liveExternalIds = new Set<string>();
      let skipped = 0;

      for (const item of rawFixtures.slice(0, 30)) {
        const f = item as Record<string, unknown>;
        const externalId = String(f.externalId ?? "").trim();
        const externalLeague = String(f.leagueSlug ?? f.externalLeague ?? "").trim() || null;
        const league = String(f.leagueLabel ?? f.league ?? "Football").trim() || "Football";
        const homeTeam = String(f.homeTeam ?? "").trim();
        const awayTeam = String(f.awayTeam ?? "").trim();
        if (!externalId || !homeTeam || !awayTeam) continue;
        if (!externalLeague || !isAllowedRealLeague(externalLeague)) { skipped++; continue; }
        if (importedSet.has(externalId)) {
          skipped++;
          continue;
        }
        importedSet.add(externalId);

        const startsAtParsed =
          typeof f.startsAt === "string" ? new Date(f.startsAt) : new Date();
        const startsAt = Number.isNaN(startsAtParsed.getTime())
          ? new Date(Date.now() + 3600_000)
          : startsAtParsed;

        const oddsHome = Math.max(1.04, roundNumber(f.oddsHome ?? f.suggestedOddsHome) ?? 2.1);
        const oddsDraw = Math.max(1.04, roundNumber(f.oddsDraw ?? f.suggestedOddsDraw) ?? 3.3);
        const oddsAway = Math.max(1.04, roundNumber(f.oddsAway ?? f.suggestedOddsAway) ?? 3.2);
        const isLive = f.status === "live";
        if (isLive) liveExternalIds.add(externalId);
        const homeLogo =
          typeof f.homeLogo === "string" && f.homeLogo.trim()
            ? f.homeLogo.trim()
            : teamLogo(homeTeam);
        const awayLogo =
          typeof f.awayLogo === "string" && f.awayLogo.trim()
            ? f.awayLogo.trim()
            : teamLogo(awayTeam);

        const htHomeScore =
          isLive && typeof f.htHomeScore === "number" ? Math.max(0, Math.round(f.htHomeScore)) : null;
        const htAwayScore =
          isLive && typeof f.htAwayScore === "number" ? Math.max(0, Math.round(f.htAwayScore)) : null;
        const redHome =
          isLive && typeof f.redHome === "number" ? Math.max(0, Math.round(f.redHome)) : 0;
        const redAway =
          isLive && typeof f.redAway === "number" ? Math.max(0, Math.round(f.redAway)) : 0;
        const liveHomeScore = isLive ? Math.max(0, Number(f.homeScore ?? 0)) : null;
        const liveAwayScore = isLive ? Math.max(0, Number(f.awayScore ?? 0)) : null;
        const initialEvents =
          isLive && Array.isArray(f.events)
            ? sanitizeMatchEvents(
                f.events as MatchTimelineEvent[],
                liveHomeScore,
                liveAwayScore
              )
            : [];
        const initialStats =
          isLive && f.realStats && typeof f.realStats === "object"
            ? (f.realStats as RealMatchStats)
            : null;
        const liveMinute =
          isLive && typeof f.minute === "string" && f.minute.trim()
            ? f.minute.trim()
            : isLive
              ? "1'"
              : null;

        rowsToInsert.push({
          sport: "football",
          league,
          homeTeam,
          awayTeam,
          homeLogo,
          awayLogo,
          homeScore: liveHomeScore,
          awayScore: liveAwayScore,
          htHomeScore,
          htAwayScore,
          status: isLive ? "live" : "upcoming",
          minute: liveMinute,
          startsAt,
          oddsHome,
          oddsDraw,
          oddsAway,
          suspended: false,
          redHome,
          redAway,
          events: initialEvents,
          tickHistory: [],
          regime: "balanced",
          homeForm: 1,
          awayForm: 1,
          markets: null,
          source: "manual",
          externalId,
          externalLeague,
          autoSync: true,
          realStats: initialStats,
          feedSyncedAt: new Date(),
          feedStatusNote: isLive
            ? `Direct synchronisé (${liveMinute ?? "LIVE"})`
            : "Relié au flux officiel · En attente du coup d'envoi",
        });
      }

      // Insertion groupée en UNE SEULE requête multi-lignes `INSERT INTO matches VALUES (...), (...)`
      const createdRows =
        rowsToInsert.length > 0
          ? await db
              .insert(matches)
              .values(rowsToInsert)
              .returning({ id: matches.id, externalId: matches.externalId })
          : [];

      const liveCreated = createdRows.filter(
        (c) => c.externalId && liveExternalIds.has(c.externalId)
      );
      if (liveCreated.length > 0) {
        await Promise.all(
          liveCreated.map((c) => syncSingleRealMatchNow(c.id).catch(() => null))
        );
      }

      return NextResponse.json({
        ok: true,
        importedCount: createdRows.length,
        skippedCount: skipped,
      });
    }

    if (action === "syncRealMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const updated = await syncSingleRealMatchNow(matchId);
      if (!updated) {
        return NextResponse.json(
          { error: "Match réel introuvable" },
          { status: 404 }
        );
      }
      await Promise.all([settleFinishedBets(), settlePendingCombos()]);
      return NextResponse.json({
        ok: true,
        match: updated,
        linked: Boolean(updated.externalId),
      });
    }

    if (action === "syncAllRealMatches") {
      const summary = await syncRealMatchesThrottled(true);
      await Promise.all([settleFinishedBets(), settlePendingCombos()]);
      return NextResponse.json({ ok: true, summary });
    }

    if (action === "toggleAutoSync") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const autoSync = Boolean(body.autoSync);
      const [updated] = await db
        .update(matches)
        .set({ autoSync })
        .where(eq(matches.id, matchId))
        .returning();
      if (updated && autoSync) {
        await syncSingleRealMatchNow(updated.id).catch(() => null);
      }
      return NextResponse.json({ ok: true, match: updated });
    }

    if (action === "setRealSettlementMode") {
      const mode = body.mode === "confirm" ? "confirm" : "auto";
      const applied = await setRealMatchSettlementMode(mode);
      return NextResponse.json({ ok: true, realSettlementMode: applied });
    }

    if (action === "voidMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status === "finished" && m.feedStatusNote === "VOIDED") {
        return NextResponse.json({ error: "Ce match a déjà été annulé et remboursé" }, { status: 400 });
      }

      const [updated] = await db
        .update(matches)
        .set({
          status: "finished",
          minute: "Annulé",
          suspended: false,
          autoSync: false,
          feedStatusNote: "VOIDED",
          finishedAt: new Date(),
        })
        .where(eq(matches.id, matchId))
        .returning();

      const refundedCount = await voidMatchBets(matchId);
      await settlePendingCombos();
      invalidateHouseHealthCache();
      await logAdminAction({
        actorId,
        action: "voidMatch",
        targetType: "match",
        targetId: matchId,
        summary: `Match ${m.homeTeam} – ${m.awayTeam} annulé · ${refundedCount} pari(s) remboursé(s)`,
        details: { refundedCount },
      });

      return NextResponse.json({ ok: true, match: updated, refundedCount });
    }

    if (action === "editMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });

      const homeTeam = String(body.home ?? m.homeTeam).trim() || m.homeTeam;
      const awayTeam = String(body.away ?? m.awayTeam).trim() || m.awayTeam;
      const league = String(body.league ?? m.league).trim() || m.league;
      const oddsHome = Math.max(1.02, roundNumber(body.oddsHome) ?? m.oddsHome);
      const oddsDraw = Math.max(1.02, roundNumber(body.oddsDraw) ?? m.oddsDraw ?? 3.2);
      const oddsAway = Math.max(1.02, roundNumber(body.oddsAway) ?? m.oddsAway);

      let updatedMarkets = m.markets;
      if (updatedMarkets && updatedMarkets.length > 0) {
        updatedMarkets = updatedMarkets.map((g) => {
          if (g.key !== "result" || g.rows) return g;
          return {
            ...g,
            outcomes: g.outcomes.map((o) => {
              if (o.key === "home") return { ...o, odds: oddsHome };
              if (o.key === "draw") return { ...o, odds: oddsDraw };
              if (o.key === "away") return { ...o, odds: oddsAway };
              return o;
            }),
          };
        });
      }

      const oddsManuallyEdited =
        m.source === "manual" &&
        (Math.abs(oddsHome - m.oddsHome) >= 0.01 ||
          Math.abs(oddsDraw - (m.oddsDraw ?? 3.2)) >= 0.01 ||
          Math.abs(oddsAway - m.oddsAway) >= 0.01);

      const [updated] = await db
        .update(matches)
        .set({
          homeTeam,
          awayTeam,
          league,
          oddsHome,
          oddsDraw,
          oddsAway,
          ...(oddsManuallyEdited ? { regime: "admin_odds_locked" } : {}),
          homeLogo: teamLogo(homeTeam, homeTeam === m.homeTeam ? m.homeLogo : null),
          awayLogo: teamLogo(awayTeam, awayTeam === m.awayTeam ? m.awayLogo : null),
          markets: updatedMarkets,
        })
        .where(eq(matches.id, matchId))
        .returning();

      return NextResponse.json({ ok: true, match: updated });
    }

    if (action === "deleteMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });

      // Remboursement groupé + suppression en cascade en 1 seule transaction SQL sans boucle N+1
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          WITH refunded AS (
            SELECT "user_id", SUM(ROUND(("stake")::numeric, 6)::float8)::float8 AS refund
            FROM "bets"
            WHERE "match_id" = ${matchId}
              AND "status" = 'pending'
            GROUP BY "user_id"
          )
          UPDATE "app_user" AS u
          SET "balance" = u."balance" + refunded.refund
          FROM refunded
          WHERE u."id" = refunded."user_id"
            AND refunded.refund > 0
        `);
        await tx.delete(bets).where(eq(bets.matchId, matchId));
        await tx.delete(matches).where(eq(matches.id, matchId));
      });
      await settlePendingCombos();
      invalidateHouseHealthCache();
      await logAdminAction({
        actorId,
        action: "deleteMatch",
        targetType: "match",
        targetId: matchId,
        summary: `Match #${matchId} supprimé (paris en cours remboursés)`,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "toggleMatch") {
      const matchId = Number(body.matchId);
      const suspended = Boolean(body.suspended);
      await db.update(matches).set({ suspended }).where(eq(matches.id, matchId));
      return NextResponse.json({ ok: true });
    }

    if (action === "markGoal") {
      const matchId = Number(body.matchId);
      const team = body.team === "away" ? "away" : "home";
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });

      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status === "finished") {
        return NextResponse.json(
          { error: "Impossible de marquer un but : match déjà terminé" },
          { status: 400 }
        );
      }

      const currentHome = m.homeScore ?? 0;
      const currentAway = m.awayScore ?? 0;
      const homeScore = team === "home" ? currentHome + 1 : currentHome;
      const awayScore = team === "away" ? currentAway + 1 : currentAway;

      let gameMinute = minuteNumber(m.minute);
      if (typeof body.minute === "number" && Number.isFinite(body.minute)) {
        gameMinute = body.minute;
      }
      gameMinute = Math.max(1, Math.min(90, Math.round(gameMinute || 1)));

      const isReal = m.source === "manual";
      const scorer = isReal
        ? undefined
        : pickScorerName(
            team === "home" ? m.homeTeam : m.awayTeam,
            matchId * 37 + homeScore + awayScore
          );
      const events = [...(m.events ?? [])];
      events.push({
        type: "goal",
        team,
        minute: gameMinute,
        ...(scorer ? { player: scorer } : {}),
      });

      // Pour un match réel, on conserve les cotes de l'admin et l'heure officielle de coup d'envoi
      // (le match passe en `suspended: true` pour permettre à l'admin d'ajuster ses cotes live avant réouverture).
      const dynOdds = isReal
        ? { oddsHome: m.oddsHome, oddsDraw: m.oddsDraw, oddsAway: m.oddsAway }
        : liveOddsFor(m.homeTeam, m.awayTeam, homeScore, awayScore, gameMinute, {
            homeForm: m.homeForm ?? 1,
            awayForm: m.awayForm ?? 1,
            redHome: m.redHome ?? 0,
            redAway: m.redAway ?? 0,
          });

      const reprice = await db
        .update(matches)
        .set({
          homeScore,
          awayScore,
          minute: `${gameMinute}'`,
          status: "live",
          oddsHome: dynOdds.oddsHome,
          oddsDraw: dynOdds.oddsDraw,
          oddsAway: dynOdds.oddsAway,
          lastGoalAt: new Date(),
          ...(isReal
            ? {}
            : { startsAt: backdateStartsAtForMinute(gameMinute, Date.now(), m.source, m.id) }),
          suspended: true,
          events,
        })
        .where(eq(matches.id, matchId))
        .returning();

      const staleCutoff = new Date(Date.now() - STALE_LATENCY_MS);
      const staleBets = await db
        .select({ id: bets.id, market: bets.market, selection: bets.selection })
        .from(bets)
        .where(
          and(
            eq(bets.matchId, matchId),
            eq(bets.status, "pending"),
            sql`${bets.placedAt} >= ${staleCutoff}`
          )
        );
      for (const sb of staleBets) {
        const settledAfterGoal = marketOutcomeSettled(
          sb.market,
          sb.selection,
          homeScore,
          awayScore,
          gameMinute
        );
        const settledBeforeGoal = marketOutcomeSettled(
          sb.market,
          sb.selection,
          currentHome,
          currentAway,
          gameMinute
        );
        if (settledAfterGoal && !settledBeforeGoal) {
          await db.update(bets).set({ riskFlag: "stale_mark_goal" }).where(eq(bets.id, sb.id));
        }
      }

      await demoteOtherLiveMatches(matchId);
      return NextResponse.json({ ok: true, match: reprice[0] });
    }

    if (action === "setMinute") {
      const matchId = Number(body.matchId);
      const minuteText = String(body.minute ?? "").trim();
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status === "finished") {
        return NextResponse.json({ error: "Rouvrir d'abord le match avant de modifier la minute" }, { status: 400 });
      }

      const isReal = m.source === "manual";
      const upper = minuteText.toUpperCase();
      const formattedMinute =
        upper === "MT" || upper === "HT"
          ? "MT"
          : /^\d+\+\d+'?$/.test(minuteText)
            ? minuteText.endsWith("'")
              ? minuteText
              : `${minuteText}'`
            : `${Math.max(1, Math.min(90, minuteNumber(minuteText) || 1))}'`;

      const target = formattedMinute === "MT" ? 45 : Math.max(1, Math.min(90, minuteNumber(formattedMinute) || 1));
      const dynOdds = isReal
        ? { oddsHome: m.oddsHome, oddsDraw: m.oddsDraw, oddsAway: m.oddsAway }
        : liveOddsFor(
            m.homeTeam,
            m.awayTeam,
            m.homeScore ?? 0,
            m.awayScore ?? 0,
            target,
            {
              homeForm: m.homeForm ?? 1,
              awayForm: m.awayForm ?? 1,
              redHome: m.redHome ?? 0,
              redAway: m.redAway ?? 0,
            }
          );

      const [updated] = await db
        .update(matches)
        .set({
          minute: formattedMinute,
          status: "live",
          homeScore: m.homeScore ?? 0,
          awayScore: m.awayScore ?? 0,
          oddsHome: dynOdds.oddsHome,
          oddsDraw: dynOdds.oddsDraw,
          oddsAway: dynOdds.oddsAway,
          ...(isReal
            ? m.externalId
              ? {}
              : { feedSyncedAt: new Date() }
            : { startsAt: backdateStartsAtForMinute(target, Date.now(), m.source, m.id) }),
        })
        .where(eq(matches.id, matchId))
        .returning();
      await demoteOtherLiveMatches(matchId);
      return NextResponse.json({ ok: true, match: updated });
    }

    if (action === "setScore") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status === "finished") {
        return NextResponse.json({ error: "Le match est déjà terminé" }, { status: 400 });
      }
      const homeScore = Math.max(0, Math.round(roundNumber(body.homeScore) ?? m.homeScore ?? 0));
      const awayScore = Math.max(0, Math.round(roundNumber(body.awayScore) ?? m.awayScore ?? 0));
      const scoreChanged =
        homeScore !== (m.homeScore ?? 0) || awayScore !== (m.awayScore ?? 0);
      const [updated] = await db
        .update(matches)
        .set({
          homeScore,
          awayScore,
          status: "live",
          minute: m.minute ?? "1'",
          ...(scoreChanged ? { lastGoalAt: new Date() } : {}),
        })
        .where(eq(matches.id, matchId))
        .returning();
      return NextResponse.json({ ok: true, match: updated });
    }

    if (action === "startMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      const isReal = m.source === "manual";
      const [updated] = await db
        .update(matches)
        .set({
          status: "live",
          homeScore: m.homeScore ?? 0,
          awayScore: m.awayScore ?? 0,
          minute: "1'",
          suspended: false,
          ...(isReal
            ? m.externalId
              ? {}
              : { feedSyncedAt: new Date() }
            : { startsAt: new Date() }),
          lastGoalAt: null,
        })
        .where(eq(matches.id, matchId))
        .returning();
      await demoteOtherLiveMatches(matchId);
      return NextResponse.json({ ok: true, match: updated });
    }

    if (action === "finishMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status === "finished") {
        return NextResponse.json({ error: "Le match est déjà terminé" }, { status: 400 });
      }

      const givenHome = roundNumber(body.homeScore);
      const givenAway = roundNumber(body.awayScore);
      const homeScore = givenHome != null ? Math.max(0, Math.round(givenHome)) : m.homeScore ?? 0;
      const awayScore = givenAway != null ? Math.max(0, Math.round(givenAway)) : m.awayScore ?? 0;

      const givenHtHome = roundNumber(body.htHomeScore);
      const givenHtAway = roundNumber(body.htAwayScore);
      const htHomeScore =
        givenHtHome != null
          ? Math.max(0, Math.min(homeScore, Math.round(givenHtHome)))
          : (m.htHomeScore ?? m.realStats?.htHomeScore ?? null);
      const htAwayScore =
        givenHtAway != null
          ? Math.max(0, Math.min(awayScore, Math.round(givenHtAway)))
          : (m.htAwayScore ?? m.realStats?.htAwayScore ?? null);

      const [updated] = await db
        .update(matches)
        .set({
          status: "finished",
          minute: "Terminé",
          suspended: false,
          homeScore,
          awayScore,
          htHomeScore,
          htAwayScore,
          feedStatusNote:
            m.source === "manual" ? "ADMIN_CONFIRMED_FT" : m.feedStatusNote,
          finishedAt: new Date(),
        })
        .where(eq(matches.id, matchId))
        .returning();

      await settleMatchBets(matchId);
      invalidateHouseHealthCache();

      return NextResponse.json({ ok: true, match: updated, settled: true });
    }

    if (action === "reopenMatch") {
      const matchId = Number(body.matchId);
      if (!matchId) return NextResponse.json({ error: "matchId requis" }, { status: 400 });
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (!m) return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
      if (m.status !== "finished") {
        return NextResponse.json({ error: "Seul un match terminé peut être rouvert" }, { status: 400 });
      }

      const isReal = m.source === "manual";
      const reopenMin = 75;
      let updatedMatch = m;

      await db.transaction(async (tx) => {
        await tx.execute(sql`
          WITH previous_bets AS MATERIALIZED (
            SELECT b."id", b."status", b."stake", b."odds", b."potential_win", b."payout_multiplier", b."stake_returned"
            FROM "bets" b WHERE b."match_id" = ${matchId} AND b."status" IN ('won', 'lost', 'void')
            ORDER BY b."id" FOR UPDATE OF b
          ), reopened AS (
            UPDATE "bets" AS b
            SET
              "status" = 'pending',
              "settled_at" = NULL
            FROM previous_bets old
            WHERE b."id" = old."id"
            RETURNING
              b."user_id",
              CASE
                WHEN old."status" = 'void' THEN ROUND((old."stake")::numeric, 6)::float8
                WHEN old."status" = 'won' THEN ROUND(LEAST(old."potential_win", old."stake" * old."odds" * COALESCE(old."payout_multiplier", 1) + COALESCE(old."stake_returned", 0))::numeric, 6)::float8
                ELSE 0::float8
              END AS clawback
          )
          UPDATE "app_user" AS u
          SET "balance" = GREATEST(0, u."balance" - agg.total_clawback)
          FROM (
            SELECT "user_id", SUM(clawback)::float8 AS total_clawback
            FROM reopened
            WHERE clawback > 0
            GROUP BY "user_id"
          ) AS agg
          WHERE u."id" = agg."user_id"
        `);

        const [u] = await tx
          .update(matches)
          .set({
            status: "live",
            minute: `${reopenMin}'`,
            finishedAt: null,
            suspended: false,
            ...(isReal
              ? {}
              : { startsAt: backdateStartsAtForMinute(reopenMin, Date.now(), m.source, m.id) }),
          })
          .where(eq(matches.id, matchId))
          .returning();
        if (u) updatedMatch = u;
      });

      await demoteOtherLiveMatches(matchId);
      invalidateHouseHealthCache();
      return NextResponse.json({ ok: true, match: updatedMatch });
    }

    if (action === "addQuestion") {
      const question = String(body.question ?? "").trim();
      if (!question) {
        return NextResponse.json({ error: "La question est requise" }, { status: 400 });
      }

      const [dup] = await db
        .select({ id: predictionQuestions.id })
        .from(predictionQuestions)
        .where(sql`LOWER(TRIM(${predictionQuestions.question})) = LOWER(TRIM(${question}))`)
        .limit(1);
      if (dup) {
        return NextResponse.json({ error: "Cette question existe déjà" }, { status: 400 });
      }

      const category = String(body.category ?? "Sport").trim() || "Sport";
      const isMultiMode = body.mode === "multi" || Array.isArray(body.options);
      const parsedOptions = isMultiMode ? parseQuestionOptions(body.options) : null;
      if (isMultiMode && (!parsedOptions || parsedOptions.length < 2)) {
        return NextResponse.json(
          { error: "Ajoutez au moins 2 choix avec un nom et une cote valide (> 1,01)" },
          { status: 400 }
        );
      }

      const oddsYes = Math.max(1.02, roundNumber(body.oddsYes) ?? 1.9);
      const oddsNo = Math.max(1.02, roundNumber(body.oddsNo) ?? 1.8);
      const hours = Math.max(0.1, Number(body.resolvesAt) || 72);
      const resolvesAt = new Date(Date.now() + hours * 3_600_000);

      const existingSeeds = await db
        .select({ seedValue: predictionQuestions.seedValue })
        .from(predictionQuestions);
      const usedSeeds = new Set(existingSeeds.map((s) => s.seedValue));
      let seedValue = Math.floor(Math.random() * 10000) + 1;
      let attempts = 0;
      while (usedSeeds.has(seedValue) && attempts < 100) {
        seedValue = Math.floor(Math.random() * 10000) + 1;
        attempts++;
      }

      const [q] = await db
        .insert(predictionQuestions)
        .values({
          question,
          category,
          status: "open",
          resolution: null,
          seedValue,
          oddsYes,
          oddsNo,
          options: parsedOptions,
          volume: 0,
          yesCount: 0,
          noCount: 0,
          resolvesAt,
        })
        .returning();
      return NextResponse.json({ ok: true, question: q });
    }

    if (action === "editQuestion") {
      const questionId = Number(body.questionId);
      if (!questionId) return NextResponse.json({ error: "questionId requis" }, { status: 400 });
      const question = String(body.question ?? "").trim();
      const category = String(body.category ?? "Sport").trim() || "Sport";
      const oddsYes = Math.max(1.02, roundNumber(body.oddsYes) ?? 1.9);
      const oddsNo = Math.max(1.02, roundNumber(body.oddsNo) ?? 1.8);
      const hasOptionsField = Array.isArray(body.options);
      const parsedOptions = hasOptionsField ? parseQuestionOptions(body.options) : undefined;
      if (hasOptionsField && (!parsedOptions || parsedOptions.length < 2)) {
        return NextResponse.json(
          { error: "Une question à choix multiples doit comporter au moins 2 choix valides" },
          { status: 400 }
        );
      }

      const hoursRaw = roundNumber(body.hours);
      const nextResolvesAt =
        hoursRaw != null && hoursRaw > 0
          ? new Date(Date.now() + hoursRaw * 3_600_000)
          : undefined;

      const [updated] = await db
        .update(predictionQuestions)
        .set({
          ...(question ? { question } : {}),
          category,
          oddsYes,
          oddsNo,
          ...(parsedOptions !== undefined ? { options: parsedOptions } : {}),
          ...(nextResolvesAt ? { resolvesAt: nextResolvesAt } : {}),
        })
        .where(eq(predictionQuestions.id, questionId))
        .returning();
      if (!updated) return NextResponse.json({ error: "Question introuvable" }, { status: 404 });
      return NextResponse.json({ ok: true, question: updated });
    }

    if (action === "resolveQuestion") {
      const questionId = Number(body.questionId);
      const rawRes = String(body.resolution ?? "").trim();
      const [q] = await db
        .select()
        .from(predictionQuestions)
        .where(eq(predictionQuestions.id, questionId));
      if (!q) return NextResponse.json({ error: "Question introuvable" }, { status: 404 });

      let resolution: string;
      if (Array.isArray(q.options) && q.options.length >= 2) {
        const matched = q.options.find((o) => o.key === rawRes);
        if (!matched) {
          return NextResponse.json({ error: "Choix gagnant invalide" }, { status: 400 });
        }
        resolution = matched.key;
      } else {
        resolution = rawRes === "yes" ? "yes" : "no";
      }

      await settleQuestion(questionId, resolution);
      await logAdminAction({
        actorId,
        action: "resolveQuestion",
        targetType: "question",
        targetId: questionId,
        summary: `Pronostic « ${q.question} » réglé sur « ${resolution} »`,
        details: { resolution },
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "reopenQuestion") {
      const questionId = Number(body.questionId);
      if (!questionId) return NextResponse.json({ error: "questionId requis" }, { status: 400 });
      const found = await reopenSettledQuestion(questionId);
      if (!found) return NextResponse.json({ error: "Question introuvable" }, { status: 404 });
      return NextResponse.json({ ok: true });
    }

    if (action === "deleteQuestion") {
      const questionId = Number(body.questionId);
      if (!questionId) return NextResponse.json({ error: "questionId requis" }, { status: 400 });

      await db.transaction(async (tx) => {
        // Remboursement groupé en 1 seule requête SQL + suppression en cascade
        await tx.execute(sql`
          WITH refunded AS (
            SELECT "user_id", SUM(ROUND(("stake")::numeric, 6)::float8)::float8 AS refund
            FROM "prediction_bets"
            WHERE "question_id" = ${questionId}
              AND "status" = 'pending'
            GROUP BY "user_id"
          )
          UPDATE "app_user" AS u
          SET "balance" = u."balance" + refunded.refund
          FROM refunded
          WHERE u."id" = refunded."user_id"
            AND refunded.refund > 0
        `);
        await tx.delete(predictionBets).where(eq(predictionBets.questionId, questionId));
        await tx.delete(predictionQuestions).where(eq(predictionQuestions.id, questionId));
      });
      await settlePendingCombos();
      invalidateHouseHealthCache();
      return NextResponse.json({ ok: true });
    }

    if (action === "approveWithdrawal") {
      const wid = Number(body.withdrawalId);
      const note = body.note ? String(body.note).trim() : null;
      if (!wid) return NextResponse.json({ error: "withdrawalId requis" }, { status: 400 });

      const [updated] = await db
        .update(withdrawals)
        .set({
          status: "approved",
          processedAt: new Date(),
          ...(note ? { adminNote: note } : {}),
        })
        .where(and(eq(withdrawals.id, wid), eq(withdrawals.status, "pending")))
        .returning();

      if (!updated) {
        return NextResponse.json({ error: "Ce retrait a déjà été traité" }, { status: 400 });
      }
      schedulePushNotifications();
      await logAdminAction({
        actorId,
        action: "approveWithdrawal",
        targetType: "withdrawal",
        targetId: wid,
        summary: `Retrait #${wid} de ${updated.amount} € (joueur #${updated.userId}) approuvé`,
        details: { amount: updated.amount, userId: updated.userId, note },
      });
      return NextResponse.json({ ok: true, withdrawal: updated });
    }

    if (action === "rejectWithdrawal") {
      const wid = Number(body.withdrawalId);
      const note = body.note ? String(body.note).trim() : null;
      if (!wid) return NextResponse.json({ error: "withdrawalId requis" }, { status: 400 });

      const updated = await db.transaction(async (tx) => {
        const [rejected] = await tx
          .update(withdrawals)
          .set({
            status: "rejected",
            processedAt: new Date(),
            ...(note ? { adminNote: note } : {}),
          })
          .where(and(eq(withdrawals.id, wid), eq(withdrawals.status, "pending")))
          .returning();

        if (!rejected) return null;

        await tx
          .update(appUser)
          .set({
            balance: sql`ROUND((${appUser.balance} + ${ Math.round(rejected.amount * 1_000_000) / 1_000_000 })::numeric, 6)::float8`,
          })
          .where(eq(appUser.id, rejected.userId));

        return rejected;
      });

      if (!updated) {
        return NextResponse.json({ error: "Ce retrait a déjà été traité" }, { status: 400 });
      }
      schedulePushNotifications();
      await logAdminAction({
        actorId,
        action: "rejectWithdrawal",
        targetType: "withdrawal",
        targetId: wid,
        summary: `Retrait #${wid} de ${updated.amount} € (joueur #${updated.userId}) refusé · solde recrédité`,
        details: { amount: updated.amount, userId: updated.userId, note },
      });
      return NextResponse.json({ ok: true, withdrawal: updated });
    }

    if (action === "approveDeposit") {
      const did = Number(body.depositId);
      if (!did) return NextResponse.json({ error: "depositId requis" }, { status: 400 });

      const updated = await db.transaction(async (tx) => {
        const [credited] = await tx
          .update(deposits)
          .set({ status: "credited", updatedAt: new Date() })
          .where(and(eq(deposits.id, did), eq(deposits.status, "pending_review")))
          .returning();

        if (!credited) return null;

        await tx
          .update(appUser)
          .set({
            balance: sql`ROUND((${appUser.balance} + ${ Math.round(credited.amount * 1_000_000) / 1_000_000 })::numeric, 6)::float8`,
          })
          .where(eq(appUser.id, credited.userId));

        // Bonus de dépôt accordé à la validation manuelle du dépôt.
        await grantDepositBonusInTx(tx, credited.userId, credited.amount);

        return credited;
      });

      if (!updated) {
        return NextResponse.json({ error: "Ce dépôt a déjà été traité" }, { status: 400 });
      }
      await logAdminAction({
        actorId,
        action: "approveDeposit",
        targetType: "deposit",
        targetId: did,
        summary: `Dépôt #${did} de ${updated.amount} € (joueur #${updated.userId}) validé et crédité`,
        details: { amount: updated.amount, userId: updated.userId, provider: updated.provider },
      });
      return NextResponse.json({ ok: true, deposit: updated });
    }

    if (action === "rejectDeposit") {
      const did = Number(body.depositId);
      if (!did) return NextResponse.json({ error: "depositId requis" }, { status: 400 });

      const [rejected] = await db
        .update(deposits)
        .set({ status: "rejected", updatedAt: new Date() })
        .where(and(eq(deposits.id, did), eq(deposits.status, "pending_review")))
        .returning();

      if (!rejected) {
        return NextResponse.json({ error: "Ce dépôt a déjà été traité" }, { status: 400 });
      }
      await logAdminAction({
        actorId,
        action: "rejectDeposit",
        targetType: "deposit",
        targetId: did,
        summary: `Dépôt #${did} de ${rejected.amount} € (joueur #${rejected.userId}) refusé`,
        details: { amount: rejected.amount, userId: rejected.userId, provider: rejected.provider },
      });
      return NextResponse.json({ ok: true, deposit: rejected });
    }

    if (action === "retrainMl") {
      await retrainAllMlModels();
      const ml = await getAdminMlOverview();
      return NextResponse.json({ ok: true, ml });
    }

    if (action === "setScenarioMode") {
      const nextMode = body.mode === "locked" ? "locked" : "dynamic";
      const applied = await setScenarioMode(nextMode);
      await logAdminAction({
        actorId,
        action: "setScenarioMode",
        targetType: "platform",
        summary:
          applied === "locked"
            ? "Mode « scénarios verrouillés » activé (résultats figés avant le coup d'envoi)"
            : "Mode « scénarios dynamiques » activé",
        details: { mode: applied },
      });
      return NextResponse.json({ ok: true, scenarioMode: applied });
    }

    if (action === "lockMatchScenario") {
      const mid = Number(body.matchId);
      if (!Number.isFinite(mid)) {
        return NextResponse.json({ error: "matchId invalide" }, { status: 400 });
      }
      const forecast = await lockMatchScenario(mid);
      if (!forecast) {
        return NextResponse.json({ error: "Match introuvable ou déjà terminé" }, { status: 400 });
      }
      return NextResponse.json({ ok: true, forecast });
    }

    if (action === "unlockMatchScenario") {
      const mid = Number(body.matchId);
      if (!Number.isFinite(mid)) {
        return NextResponse.json({ error: "matchId invalide" }, { status: 400 });
      }
      await unlockMatchScenario(mid);
      return NextResponse.json({ ok: true });
    }

    if (action === "rerollMatchScenario") {
      const mid = Number(body.matchId);
      if (!Number.isFinite(mid)) {
        return NextResponse.json({ error: "matchId invalide" }, { status: 400 });
      }
      const forecast = await rerollMatchScenario(mid);
      if (!forecast) {
        return NextResponse.json({ error: "Match introuvable ou déjà terminé" }, { status: 400 });
      }
      return NextResponse.json({ ok: true, forecast });
    }

    if (action === "forceMatchFinalScore") {
      const mid = Number(body.matchId);
      const hs = Number(body.homeScore);
      const as = Number(body.awayScore);
      if (!Number.isFinite(mid) || !Number.isFinite(hs) || !Number.isFinite(as)) {
        return NextResponse.json({ error: "Paramètres de score invalides" }, { status: 400 });
      }
      const forecast = await forceMatchFinalScore(mid, hs, as);
      if (!forecast) {
        return NextResponse.json({ error: "Score impossible : match terminé, score inférieur au score actuel ou temps insuffisant." }, { status: 400 });
      }
      await logAdminAction({
        actorId,
        action: "forceMatchFinalScore",
        targetType: "match",
        targetId: mid,
        summary: `Score final du match #${mid} forcé à ${hs} – ${as}`,
        details: { homeScore: hs, awayScore: as },
      });
      return NextResponse.json({ ok: true, forecast });
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (err) {
    console.error("[admin API error]", err);
    const msg = err instanceof Error ? err.message : "Erreur interne lors de l'opération";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

function roundNumber(v: unknown): number | null {
  const n = typeof v === "string" ? parseFloat(v.replace(",", ".")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function parseQuestionOptions(raw: unknown): PredictionOption[] | null {
  if (!Array.isArray(raw)) return null;
  const used = new Set<string>();
  const out: PredictionOption[] = [];
  raw.forEach((item, idx) => {
    const obj = item as { key?: unknown; label?: unknown; odds?: unknown };
    const label = String(obj?.label ?? "").trim();
    const odds = roundNumber(obj?.odds);
    if (!label || odds == null || odds <= 1.01) return;
    let key =
      typeof obj?.key === "string" && obj.key.trim()
        ? slugifyOptionKey(obj.key, idx)
        : slugifyOptionKey(label, idx);
    let suffix = 2;
    while (used.has(key)) {
      key = `${slugifyOptionKey(label, idx)}_${suffix++}`;
    }
    used.add(key);
    out.push({ key, label, odds });
  });
  return out.length >= 2 ? out : null;
}
