import { isPubliclyOfferedMatch } from "@/lib/real-leagues";
import { refreshOddsProvider } from "@/lib/odds-1xbet";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import {
  checkpointVirtualMatchesForBet,
  hydrateLiveMatchRow,
  runLiveEngine,
} from "@/db/engine";
import {
  isVirtualLateLock,
  virtualMinuteNumber,
  virtualQuote,
} from "@/db/virtual-sim";
import { virtualOutcomeProbability } from "@/lib/virtual-markets";
import {
  resolveVirtualDurationSeconds,
  virtualElapsedSeconds,
} from "@/lib/virtual-match";
import {
  appUser,
  bets,
  comboBets,
  matches,
  predictionBets,
  predictionQuestions,
  type MatchRow,
  type PredictionQuestionRow,
} from "@/db/schema";
import {
  ensureMatchStoreHydrated,
  getCachedMatchById,
  getCachedUserBetsResponse,
  notifyNewBetPlaced,
  setCachedUserBetsResponse,
} from "@/lib/active-state-cache";
import {
  buildServerClockAnchor,
  normalizeRealLiveMinuteLabel,
} from "@/lib/live-clock";
import { computeCashOut, computePredictionCashOut } from "@/lib/cashout";
import { computeComboCashOut, resolveComboLegStatus } from "@/lib/combo";
import { sortComboBetLegsChronologically } from "@/lib/combo-math";
import {
  effectiveMatchMinuteNumber,
  isKnownMarket,
  isRealMatchKickoffReached,
  isRealMatchPostIncidentSuspended,
  liveMarketOddsFor,
  marketLabelFor,
  marketOddsFor,
  betOutcomeAlreadyDecided,
  minuteNumber,
  realMatchOddsFor,
} from "@/lib/markets";
import { ensureMlLoaded } from "@/lib/ml-engine";
import {
  isRealMatchFeedStale,
  verifyLiveRealMatchesBeforeBet,
} from "@/lib/real-sports-feed";
import { clvOf, isNearDecided } from "@/lib/risk";
import { getBettingLimits } from "@/lib/betting-limits";
import { limitsForCurrency } from "@/lib/betting-limits-shared";
import {
  checkOddsChange,
  extractIdempotencyKey,
  normalizeOddsPolicy,
  ODDS_CHANGED_CODE,
  roundOdds2,
  type OddsChangedDetails,
} from "@/lib/odds-lock";
import {
  computeIdempotencyHash,
  idempotencyConflictResponse,
  lookupIdempotencyRecord,
  saveIdempotencyRecord,
} from "@/lib/idempotency";
import {
  formatEurAsCurrency,
  getCurrencyConfig,
  localToEur,
  roundEurPivot,
} from "@/lib/countries";
import { requireUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { isManualRefreshRequest, jsonWithEtag } from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { teamLogo } from "@/lib/team-logos";
import {
  decodeHistoryCursor,
  getFinishedBetPageKeys,
} from "@/lib/bet-pagination";
import {
  readPrivateHistoryCache,
  writePrivateHistoryCache,
} from "@/lib/private-history-cache";
import { maintenanceBlock } from "@/lib/maintenance";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Anti-triche : intervalle minimal entre deux paris. */
const BET_COOLDOWN_MS = 700;
/** Délai court de validation des paris en direct (recotation serveur + vérification anti-but). */
const LIVE_VALIDATION_MS = 300;

export async function GET(req: NextRequest) {
  // Cotes du bookmaker de référence : on rafraîchit le cache local avant de pricer, pour que
  // le prix validé soit exactement celui affiché (aucun écart au moment de miser).
  await refreshOddsProvider();
  enterDbEgressRoute("GET /api/bets");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;
    const uid = auth;

    const manualRefresh = isManualRefreshRequest(req);
    const filter = req.nextUrl.searchParams.get("filter") ?? "all";
    const targetKindParam = req.nextUrl.searchParams.get("kind");
    const targetIdParam = req.nextUrl.searchParams.get("id");
    const targetId = targetIdParam ? Number(targetIdParam) : NaN;
    const hasTarget =
      (targetKindParam === "sport" ||
        targetKindParam === "prediction" ||
        targetKindParam === "combo") &&
      Number.isInteger(targetId) &&
      targetId > 0;

    // Opt-in : les anciennes APK conservent intégralement le contrat historique.
    const pageSizeParam = req.nextUrl.searchParams.get("pageSize");
    const pagedHistory = pageSizeParam !== null;
    const rawCursor = req.nextUrl.searchParams.get("cursor");
    if (
      pagedHistory &&
      (pageSizeParam !== "20" || filter !== "finished" || hasTarget)
    ) {
      return NextResponse.json(
        { error: "Pagination invalide" },
        { status: 400 },
      );
    }
    if (!pagedHistory && rawCursor !== null)
      return NextResponse.json({ error: "Curseur invalide" }, { status: 400 });
    const cursor = rawCursor ? decodeHistoryCursor(rawCursor) : null;
    if (rawCursor !== null && !cursor)
      return NextResponse.json({ error: "Curseur invalide" }, { status: 400 });
    // Rejeter les paramètres invalides avant les synchronisations coûteuses.
    await syncLiveMatchesThrottled(false, { manualRefresh });
    await ensureMatchStoreHydrated(manualRefresh);

    // La première page reste fraîche ; seules les pages anciennes peuvent être mises
    // en cache. Le solde est toujours relu en base et jamais écrit dans R2.
    if (pagedHistory && rawCursor && !manualRefresh) {
      const cached = await readPrivateHistoryCache(uid, rawCursor);
      if (cached) {
        const [freshUser] = await db
          .select({ balance: appUser.balance })
          .from(appUser)
          .where(eq(appUser.id, uid));
        return jsonWithEtag(req, {
          ...cached,
          balance: freshUser?.balance ?? null,
          serverTime: new Date().toISOString(),
        });
      }
    }
    const page = pagedHistory
      ? await getFinishedBetPageKeys(uid, cursor, 20)
      : null;
    const sportIds =
      page?.keys.filter((k) => k.kind === "sport").map((k) => k.id) ?? [];
    const predictionIds =
      page?.keys.filter((k) => k.kind === "prediction").map((k) => k.id) ?? [];
    const comboIds =
      page?.keys.filter((k) => k.kind === "combo").map((k) => k.id) ?? [];

    if (!hasTarget && !manualRefresh && !pagedHistory) {
      const cachedResp = getCachedUserBetsResponse(uid, filter);
      if (cachedResp) {
        return jsonWithEtag(req, null, cachedResp);
      }
    }

    const SETTLED_HISTORY_LIMIT = 60;
    const nowMs = Date.now();

    // Projection SQL ultra-légère pour les paris déjà réglés : n'extrait AUCUN JSONB (`markets`,
    // `scripted_events`, `tick_history`, `real_stats`, `events`) des matchs terminés !
    const settledMatchScalarCols = {
      id: matches.id,
      status: matches.status,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      homeScore: matches.homeScore,
      awayScore: matches.awayScore,
      homeLogo: matches.homeLogo,
      awayLogo: matches.awayLogo,
      minute: matches.minute,
      startsAt: matches.startsAt,
      source: matches.source,
      oddsHome: matches.oddsHome,
      oddsDraw: matches.oddsDraw,
      oddsAway: matches.oddsAway,
      suspended: matches.suspended,
    };

    // Exécution groupée en 1 seule vague parallèle
    const [
      pendingSportRows,
      settledSportRawRows,
      pendingPredRows,
      settledPredRows,
      pendingComboRows,
      settledComboRows,
      [user],
    ] = await Promise.all([
      hasTarget
        ? targetKindParam === "sport"
          ? db
              .select({ bet: bets, match: matches })
              .from(bets)
              .leftJoin(matches, eq(bets.matchId, matches.id))
              .where(
                and(
                  eq(bets.userId, uid),
                  eq(bets.id, targetId),
                  eq(bets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "finished"
          ? Promise.resolve([])
          : db
              .select({ bet: bets, match: matches })
              .from(bets)
              .leftJoin(matches, eq(bets.matchId, matches.id))
              .where(and(eq(bets.userId, uid), eq(bets.status, "pending")))
              .orderBy(desc(bets.placedAt)),
      hasTarget
        ? targetKindParam === "sport"
          ? db
              .select({ bet: bets, match: settledMatchScalarCols })
              .from(bets)
              .leftJoin(matches, eq(bets.matchId, matches.id))
              .where(
                and(
                  eq(bets.userId, uid),
                  eq(bets.id, targetId),
                  ne(bets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "ongoing" || (pagedHistory && sportIds.length === 0)
          ? Promise.resolve([])
          : db
              .select({ bet: bets, match: settledMatchScalarCols })
              .from(bets)
              .leftJoin(matches, eq(bets.matchId, matches.id))
              .where(
                and(
                  eq(bets.userId, uid),
                  ne(bets.status, "pending"),
                  pagedHistory ? inArray(bets.id, sportIds) : undefined,
                ),
              )
              .orderBy(
                sql`${bets.settledAt} DESC NULLS LAST`,
                desc(bets.placedAt),
              )
              .limit(SETTLED_HISTORY_LIMIT),
      hasTarget
        ? targetKindParam === "prediction"
          ? db
              .select({ bet: predictionBets, question: predictionQuestions })
              .from(predictionBets)
              .leftJoin(
                predictionQuestions,
                eq(predictionBets.questionId, predictionQuestions.id),
              )
              .where(
                and(
                  eq(predictionBets.userId, uid),
                  eq(predictionBets.id, targetId),
                  eq(predictionBets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "finished"
          ? Promise.resolve([])
          : db
              .select({ bet: predictionBets, question: predictionQuestions })
              .from(predictionBets)
              .leftJoin(
                predictionQuestions,
                eq(predictionBets.questionId, predictionQuestions.id),
              )
              .where(
                and(
                  eq(predictionBets.userId, uid),
                  eq(predictionBets.status, "pending"),
                ),
              )
              .orderBy(desc(predictionBets.placedAt)),
      hasTarget
        ? targetKindParam === "prediction"
          ? db
              .select({ bet: predictionBets, question: predictionQuestions })
              .from(predictionBets)
              .leftJoin(
                predictionQuestions,
                eq(predictionBets.questionId, predictionQuestions.id),
              )
              .where(
                and(
                  eq(predictionBets.userId, uid),
                  eq(predictionBets.id, targetId),
                  ne(predictionBets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "ongoing" || (pagedHistory && predictionIds.length === 0)
          ? Promise.resolve([])
          : db
              .select({ bet: predictionBets, question: predictionQuestions })
              .from(predictionBets)
              .leftJoin(
                predictionQuestions,
                eq(predictionBets.questionId, predictionQuestions.id),
              )
              .where(
                and(
                  eq(predictionBets.userId, uid),
                  ne(predictionBets.status, "pending"),
                  pagedHistory
                    ? inArray(predictionBets.id, predictionIds)
                    : undefined,
                ),
              )
              .orderBy(
                sql`${predictionBets.settledAt} DESC NULLS LAST`,
                desc(predictionBets.placedAt),
              )
              .limit(SETTLED_HISTORY_LIMIT),
      hasTarget
        ? targetKindParam === "combo"
          ? db
              .select()
              .from(comboBets)
              .where(
                and(
                  eq(comboBets.userId, uid),
                  eq(comboBets.id, targetId),
                  eq(comboBets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "finished"
          ? Promise.resolve([])
          : db
              .select()
              .from(comboBets)
              .where(
                and(eq(comboBets.userId, uid), eq(comboBets.status, "pending")),
              )
              .orderBy(desc(comboBets.placedAt)),
      hasTarget
        ? targetKindParam === "combo"
          ? db
              .select()
              .from(comboBets)
              .where(
                and(
                  eq(comboBets.userId, uid),
                  eq(comboBets.id, targetId),
                  ne(comboBets.status, "pending"),
                ),
              )
          : Promise.resolve([])
        : filter === "ongoing" || (pagedHistory && comboIds.length === 0)
          ? Promise.resolve([])
          : db
              .select()
              .from(comboBets)
              .where(
                and(
                  eq(comboBets.userId, uid),
                  ne(comboBets.status, "pending"),
                  pagedHistory ? inArray(comboBets.id, comboIds) : undefined,
                ),
              )
              .orderBy(
                sql`${comboBets.settledAt} DESC NULLS LAST`,
                desc(comboBets.placedAt),
              )
              .limit(SETTLED_HISTORY_LIMIT),
      db
        .select({ balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, uid)),
    ]);
    const hydratedPendingSportRows = pendingSportRows.map((r) => ({
      bet: r.bet,
      match: r.match ? hydrateLiveMatchRow(r.match, nowMs) : null,
    }));
    const settledSportRows = settledSportRawRows.map((r) => ({
      bet: r.bet,
      match: r.match ? (r.match as unknown as MatchRow) : null,
    }));

    const rows = [...hydratedPendingSportRows, ...settledSportRows];
    const predRows = [...pendingPredRows, ...settledPredRows];
    const comboRows = [...pendingComboRows, ...settledComboRows];

    const mapped = rows.map(({ bet, match }) => {
      const livePending = bet.status === "pending" && match?.status === "live";
      const resolvedLabel =
        !(
          match?.source === "manual" &&
          match.markets &&
          match.markets.length > 0
        ) && isKnownMarket(bet.market)
          ? (marketLabelFor(
              bet.market,
              bet.selection,
              bet.homeTeam,
              bet.awayTeam,
            ) ?? bet.selectionLabel)
          : bet.selectionLabel;
      return {
        id: bet.id,
        kind: "sport" as const,
        matchId: bet.matchId,
        sport: bet.sport,
        league: bet.league,
        homeTeam: bet.homeTeam,
        awayTeam: bet.awayTeam,
        homeLogo: teamLogo(bet.homeTeam, match?.homeLogo),
        awayLogo: teamLogo(bet.awayTeam, match?.awayLogo),
        question: null,
        questionId: null,
        market: bet.market,
        selection: bet.selection,
        selectionLabel: resolvedLabel,
        odds: bet.odds,
        stake: bet.stake,
        potentialWin: bet.potentialWin,
        status: bet.status,
        closingOdds: bet.closingOdds ?? null,
        riskFlag: bet.riskFlag ?? null,
        clv: clvOf(bet.odds, bet.closingOdds),
        cashOutAmount: bet.cashOutAmount ?? null,
        cashOut:
          livePending &&
          match &&
          !match.suspended &&
          !(
            match.source === "manual" &&
            (isRealMatchPostIncidentSuspended(match) ||
              isRealMatchFeedStale(match))
          )
            ? computeCashOut({
                stake: bet.stake,
                odds: bet.odds,
                potentialWin: bet.potentialWin,
                sport: bet.sport,
                minute: match.minute ?? null,
                market: bet.market,
                selection: bet.selection,
                homeTeam: match.homeTeam,
                awayTeam: match.awayTeam,
                homeScore: match.homeScore ?? null,
                awayScore: match.awayScore ?? null,
                htHomeScore:
                  match.htHomeScore ?? match.realStats?.htHomeScore ?? null,
                htAwayScore:
                  match.htAwayScore ?? match.realStats?.htAwayScore ?? null,
                redHome: match.redHome ?? 0,
                redAway: match.redAway ?? 0,
                homeForm: match.homeForm ?? 1,
                awayForm: match.awayForm ?? 1,
                events: match.events ?? null,
                matchId: match.id,
                source: match.source ?? "virtual",
                externalId: match.externalId ?? null,
                autoSync: match.autoSync ?? true,
                oddsHome: match.oddsHome,
                oddsDraw: match.oddsDraw,
                oddsAway: match.oddsAway,
                realStats: match.realStats ?? null,
                markets: match.markets ?? null,
              })
            : null,
        placedAt: bet.placedAt,
        settledAt: bet.settledAt ?? null,
        matchStatus: match
          ? match.status === "live" || match.status === "finished"
            ? match.status
            : "upcoming"
          : null,
        matchHomeScore: match?.homeScore ?? null,
        matchAwayScore: match?.awayScore ?? null,
        matchMinute:
          match?.source === "manual" && match.status === "live"
            ? normalizeRealLiveMinuteLabel(match)
            : (match?.minute ?? null),
        matchStartsAt: match?.startsAt
          ? match.startsAt instanceof Date
            ? match.startsAt.toISOString()
            : String(match.startsAt)
          : null,
        matchSource: match
          ? match.source === "manual"
            ? "manual"
            : "virtual"
          : null,
        matchClockAnchor: match ? buildServerClockAnchor(match) : null,
      };
    });

    const predMapped = predRows.map(({ bet: pb, question: q }) => {
      const livePending =
        pb.status === "pending" &&
        q &&
        q.status === "open" &&
        q.resolvesAt.getTime() > Date.now();
      const cashOutVal =
        livePending && q
          ? computePredictionCashOut({
              stake: pb.stake,
              odds: pb.odds,
              potentialWin: pb.potentialWin,
              placedAt: pb.placedAt,
              resolvesAt: q.resolvesAt,
              currentOddsYes: q.oddsYes,
              currentOddsNo: q.oddsNo,
              options: q.options ?? null,
              selection: pb.selection,
            })
          : null;

      return {
        id: pb.id,
        kind: "prediction" as const,
        matchId: null,
        sport: "prédiction",
        league: pb.category,
        homeTeam: "",
        awayTeam: "",
        question: pb.question,
        questionId: pb.questionId,
        market: q?.options && q.options.length >= 2 ? "multichoice" : "yesno",
        selection: pb.selection,
        selectionLabel: pb.selectionLabel,
        odds: pb.odds,
        stake: pb.stake,
        potentialWin: pb.potentialWin,
        status: pb.status,
        closingOdds: null,
        riskFlag: null,
        clv: null,
        cashOutAmount: pb.cashOutAmount ?? null,
        cashOut: cashOutVal,
        placedAt: pb.placedAt,
        settledAt: pb.settledAt ?? null,
        matchStatus: q
          ? q.status === "open"
            ? ("upcoming" as const)
            : ("finished" as const)
          : null,
        matchHomeScore: null,
        matchAwayScore: null,
        matchMinute: null,
        matchStartsAt: q?.resolvesAt
          ? q.resolvesAt instanceof Date
            ? q.resolvesAt.toISOString()
            : String(q.resolvesAt)
          : null,
      };
    });

    const comboMatchMap = new Map<number, MatchRow>();
    const comboQuestionMap = new Map<number, PredictionQuestionRow>();

    if (comboRows.length > 0) {
      const requiredFullMatchIds = new Set<number>();
      for (const combo of comboRows) {
        for (const leg of combo.legs ?? []) {
          if (
            leg.kind === "sport" &&
            leg.matchId &&
            (combo.status === "pending" || leg.status === "pending")
          ) {
            requiredFullMatchIds.add(leg.matchId);
          }
        }
      }
      for (const r of hydratedPendingSportRows) {
        if (r.match) comboMatchMap.set(r.match.id, r.match);
      }
      for (const r of settledSportRows) {
        if (
          r.match &&
          !comboMatchMap.has(r.match.id) &&
          !requiredFullMatchIds.has(r.match.id)
        ) {
          comboMatchMap.set(r.match.id, r.match);
        }
      }
      for (const pr of predRows) {
        if (pr.question) comboQuestionMap.set(pr.question.id, pr.question);
      }

      const missingMatchIds = new Set<number>();
      // Les jambes déjà réglées n'ont besoin que du score et des métadonnées
      // d'affichage. Les jambes encore actives gardent le match complet pour le
      // règlement anticipé et le cash-out (événements, marchés, statistiques).
      const fullMatchIds = new Set<number>();
      const missingQuestionIds = new Set<number>();
      for (const c of comboRows) {
        for (const l of c.legs ?? []) {
          if (
            l.kind === "sport" &&
            l.matchId &&
            !comboMatchMap.has(l.matchId)
          ) {
            missingMatchIds.add(l.matchId);
            if (c.status === "pending" || l.status === "pending")
              fullMatchIds.add(l.matchId);
          }
          if (
            l.kind === "prediction" &&
            l.questionId &&
            !comboQuestionMap.has(l.questionId)
          ) {
            missingQuestionIds.add(l.questionId);
          }
        }
      }

      if (missingMatchIds.size > 0 || missingQuestionIds.size > 0) {
        // Cherche d'abord dans la RAM (0 SQL pour les matchs actifs ou récents !)
        const stillMissingMatches: number[] = [];
        for (const mid of missingMatchIds) {
          const fromRam = getCachedMatchById(mid);
          // Un combiné encore en cours peut utiliser le résultat pour son cash-out.
          // Les matchs terminés du cache d'affichage peuvent avoir quelques secondes
          // de retard : relire leur ligne complète en base dans ce cas sensible.
          if (
            fromRam &&
            !(fullMatchIds.has(mid) && fromRam.status === "finished")
          ) {
            comboMatchMap.set(mid, hydrateLiveMatchRow(fromRam, nowMs));
          } else {
            stillMissingMatches.push(mid);
          }
        }

        const fullIds = stillMissingMatches.filter((id) =>
          fullMatchIds.has(id),
        );
        const scalarIds = stillMissingMatches.filter(
          (id) => !fullMatchIds.has(id),
        );
        const [mRows, scalarRows, qRows] = await Promise.all([
          fullIds.length > 0
            ? db.select().from(matches).where(inArray(matches.id, fullIds))
            : Promise.resolve([] as MatchRow[]),
          scalarIds.length > 0
            ? db
                .select(settledMatchScalarCols)
                .from(matches)
                .where(inArray(matches.id, scalarIds))
            : Promise.resolve([]),
          missingQuestionIds.size > 0
            ? db
                .select()
                .from(predictionQuestions)
                .where(inArray(predictionQuestions.id, [...missingQuestionIds]))
            : Promise.resolve([] as PredictionQuestionRow[]),
        ]);
        for (const m of mRows)
          comboMatchMap.set(m.id, hydrateLiveMatchRow(m, nowMs));
        for (const m of scalarRows)
          comboMatchMap.set(m.id, m as unknown as MatchRow);
        for (const q of qRows) comboQuestionMap.set(q.id, q);
      }
    }

    const comboMapped = comboRows.map((cb) => {
      const rawLegs = (cb.legs ?? []).map((l) => {
        const resolvedStatus = resolveComboLegStatus(
          l,
          comboMatchMap,
          comboQuestionMap,
        );
        const m =
          l.kind === "sport" && l.matchId
            ? comboMatchMap.get(l.matchId)
            : undefined;
        const q =
          l.kind === "prediction" && l.questionId
            ? comboQuestionMap.get(l.questionId)
            : undefined;
        const titleParts =
          l.kind === "sport" &&
          (!l.homeTeam || !l.awayTeam) &&
          l.title.includes("–")
            ? l.title.split("–").map((s) => s.trim())
            : null;
        const homeTeam =
          l.kind === "sport"
            ? l.homeTeam || m?.homeTeam || titleParts?.[0] || undefined
            : l.homeTeam;
        const awayTeam =
          l.kind === "sport"
            ? l.awayTeam || m?.awayTeam || titleParts?.[1] || undefined
            : l.awayTeam;
        const resolvedSelLabel =
          l.kind === "sport" && homeTeam && awayTeam && isKnownMarket(l.market)
            ? (marketLabelFor(l.market, l.selection, homeTeam, awayTeam) ??
              l.selectionLabel)
            : l.selectionLabel;

        const startsAtIso = m?.startsAt
          ? m.startsAt instanceof Date
            ? m.startsAt.toISOString()
            : String(m.startsAt)
          : q?.resolvesAt
            ? q.resolvesAt instanceof Date
              ? q.resolvesAt.toISOString()
              : String(q.resolvesAt)
            : null;

        return {
          ...l,
          homeTeam,
          awayTeam,
          homeLogo:
            l.kind === "sport"
              ? teamLogo(homeTeam, l.homeLogo ?? m?.homeLogo)
              : null,
          awayLogo:
            l.kind === "sport"
              ? teamLogo(awayTeam, l.awayLogo ?? m?.awayLogo)
              : null,
          status: resolvedStatus,
          selectionLabel: resolvedSelLabel,
          matchStatus: m
            ? m.status === "live" || m.status === "finished"
              ? m.status
              : "upcoming"
            : q
              ? q.status === "open"
                ? "upcoming"
                : "finished"
              : null,
          matchHomeScore: m?.homeScore ?? null,
          matchAwayScore: m?.awayScore ?? null,
          matchMinute:
            m?.source === "manual" && m.status === "live"
              ? normalizeRealLiveMinuteLabel(m)
              : (m?.minute ?? null),
          matchStartsAt: startsAtIso,
          matchSource: m
            ? m.source === "manual"
              ? "manual"
              : "virtual"
            : null,
          matchClockAnchor: m ? buildServerClockAnchor(m) : null,
        };
      });
      const legs = sortComboBetLegsChronologically(rawLegs);
      const liveMatch = legs
        .map((l) =>
          l.kind === "sport" && l.matchId
            ? comboMatchMap.get(l.matchId)
            : undefined,
        )
        .find((m) => m?.status === "live");
      const firstActiveStartsAt =
        legs.find(
          (l) =>
            l.status === "pending" &&
            l.matchStatus !== "finished" &&
            l.matchStartsAt,
        )?.matchStartsAt ??
        legs.find((l) => l.matchStartsAt)?.matchStartsAt ??
        null;

      return {
        id: cb.id,
        kind: "combo" as const,
        matchId: null,
        sport: "combiné",
        league: `Combiné (${legs.length})`,
        homeTeam: "",
        awayTeam: "",
        question: null,
        questionId: null,
        market: "combo",
        selection: "combo",
        selectionLabel: legs.map((l) => l.selectionLabel).join(" · "),
        odds: cb.totalOdds,
        baseOdds: cb.baseOdds,
        boostPct: cb.boostPct,
        legs,
        stake: cb.stake,
        potentialWin: cb.potentialWin,
        status: cb.status,
        closingOdds: null,
        riskFlag: null,
        clv: null,
        cashOutAmount: cb.cashOutAmount ?? null,
        cashOut:
          cb.status === "pending"
            ? computeComboCashOut(cb, comboMatchMap, comboQuestionMap)
            : null,
        placedAt: cb.placedAt,
        settledAt: cb.settledAt ?? null,
        matchStatus: liveMatch ? ("live" as const) : null,
        matchHomeScore: null,
        matchAwayScore: null,
        matchMinute:
          liveMatch?.source === "manual" && liveMatch.status === "live"
            ? normalizeRealLiveMinuteLabel(liveMatch)
            : (liveMatch?.minute ?? null),
        matchStartsAt: firstActiveStartsAt,
        liveMatchId: liveMatch?.id ?? null,
        liveMatchStartsAt: liveMatch?.startsAt
          ? liveMatch.startsAt instanceof Date
            ? liveMatch.startsAt.toISOString()
            : String(liveMatch.startsAt)
          : null,
        liveMatchSource: liveMatch
          ? liveMatch.source === "manual"
            ? "manual"
            : "virtual"
          : null,
        matchClockAnchor: liveMatch ? buildServerClockAnchor(liveMatch) : null,
      };
    });

    const combined = [...comboMapped, ...predMapped, ...mapped].sort(
      (a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime(),
    );

    if (page) {
      const position = new Map(
        page.keys.map((k, index) => [`${k.kind}:${k.id}`, index]),
      );
      combined.sort(
        (a, b) =>
          (position.get(`${a.kind}:${a.id}`) ?? Infinity) -
          (position.get(`${b.kind}:${b.id}`) ?? Infinity),
      );
    }
    const filtered =
      filter === "ongoing"
        ? combined.filter((b) => b.status === "pending")
        : filter === "finished"
          ? combined.filter((b) => b.status !== "pending")
          : combined;

    const payload = {
      bets: filtered,
      balance: user?.balance ?? null,
      serverTime: new Date().toISOString(),
      ...(page ? { nextCursor: page.nextCursor } : {}),
    };
    if (page && rawCursor && !manualRefresh) {
      await writePrivateHistoryCache(uid, rawCursor, {
        bets: filtered,
        nextCursor: page.nextCursor,
      });
    }
    if (hasTarget || pagedHistory) {
      return jsonWithEtag(req, payload);
    }
    const entry = setCachedUserBetsResponse(uid, filter, payload);
    return jsonWithEtag(req, null, entry);
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/bets");
  }
}

export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/bets");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;
    const uid = auth;
    const closed = await maintenanceBlock(req, "bets");
    if (closed) return closed;
    await ensureMlLoaded();
    await syncLiveMatchesThrottled();

    let body: {
      matchId?: number;
      selection?: string;
      market?: string;
      stake?: number;
      expectedOdds?: number;
      oddsPolicy?: string;
      idempotencyKey?: string;
      expectedMaxPayoutXof?: number;
    };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const { matchId, selection, stake } = body;
    const expectedOdds = Number(body.expectedOdds);
    const oddsPolicy = normalizeOddsPolicy(body.oddsPolicy);
    const idempotencyKey = extractIdempotencyKey(
      body.idempotencyKey,
      req.headers.get("idempotency-key"),
    );
    const market = body.market ?? "result";

    if (!matchId || !selection || !stake || stake <= 0) {
      return NextResponse.json(
        { error: "Données du pari incomplètes" },
        { status: 400 },
      );
    }
    if (!idempotencyKey) {
      return NextResponse.json(
        { error: "Clé d'idempotence manquante ou invalide" },
        { status: 400 },
      );
    }
    if (!Number.isFinite(expectedOdds) || expectedOdds <= 1) {
      return NextResponse.json(
        {
          error:
            "Cote affichée manquante ou invalide — veuillez rafraîchir le coupon",
        },
        { status: 400 },
      );
    }

    const [currencyUser] = await db
      .select({ currency: appUser.currency, stakeLimit: appUser.stakeLimit })
      .from(appUser)
      .where(eq(appUser.id, uid))
      .limit(1);
    const userCurrency = getCurrencyConfig(currencyUser?.currency);
    const bettingLimits = await getBettingLimits();
    const {
      minEur: minStakeEur,
      maxEur: maxStakeEur,
      maxPayoutEur,
    } = limitsForCurrency(bettingLimits, userCurrency.code);
    // Plafond de mise manuel admin (prioritaire sur le plafond global).
    const manualStakeLimit = Number(currencyUser?.stakeLimit ?? 0);
    const effectiveMaxStakeEur =
      manualStakeLimit > 0
        ? Math.min(maxStakeEur, manualStakeLimit)
        : maxStakeEur;

    const roundedInputStake = roundEurPivot(Number(stake));
    const requestHash = computeIdempotencyHash({
      matchId: Number(matchId),
      market,
      selection,
      stake: roundedInputStake,
      expectedOdds: roundOdds2(expectedOdds),
    });

    // 1) Vérification O(1) du registre d'idempotence (avec refus 409 si contenu différent)
    const preIdem = await lookupIdempotencyRecord(
      db,
      uid,
      "bet:sport",
      idempotencyKey,
      requestHash,
    );
    if (preIdem.kind === "conflict") {
      return idempotencyConflictResponse();
    }
    if (preIdem.kind === "hit") {
      const [u] = await db
        .select({ balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, uid));
      return NextResponse.json({
        ...preIdem.responseBody,
        balance: u?.balance ?? preIdem.responseBody.balance ?? 0,
        deduplicated: true,
      });
    }

    // Fallback O(1) sur la colonne `bets.idempotency_key` (rétrocompatibilité)
    const [alreadyPlaced] = await db
      .select()
      .from(bets)
      .where(and(eq(bets.userId, uid), eq(bets.idempotencyKey, idempotencyKey)))
      .limit(1);
    if (alreadyPlaced) {
      if (
        alreadyPlaced.matchId !== Number(matchId) ||
        alreadyPlaced.market !== market ||
        alreadyPlaced.selection !== selection ||
        Math.abs(alreadyPlaced.stake - roundedInputStake) > 1e-4
      ) {
        return idempotencyConflictResponse();
      }
      const [u] = await db
        .select({ balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, uid));
      return NextResponse.json({
        bet: alreadyPlaced,
        balance: u?.balance ?? 0,
        deduplicated: true,
      });
    }

    if (body.expectedMaxPayoutXof !== bettingLimits.maxPayoutXof) {
      return NextResponse.json(
        {
          error:
            "Le plafond de gain a changé ou votre application doit être actualisée. Vérifiez le coupon avant de confirmer.",
          code: "BETTING_LIMITS_CHANGED",
        },
        { status: 409 },
      );
    }

    if (
      !Number.isFinite(stake) ||
      stake < minStakeEur - 1e-6 ||
      stake > effectiveMaxStakeEur + 1e-6
    ) {
      return NextResponse.json(
        {
          error: `Mise hors limites : ${formatEurAsCurrency(minStakeEur, userCurrency.code)} – ${formatEurAsCurrency(effectiveMaxStakeEur, userCurrency.code)}`,
        },
        { status: 400 },
      );
    }

    const [rawMatch] = await db
      .select()
      .from(matches)
      .where(eq(matches.id, matchId));
    if (!rawMatch) {
      return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
    }
    const checkpointMap = await checkpointVirtualMatchesForBet([rawMatch]);
    const match = checkpointMap.get(rawMatch.id) ?? rawMatch;
    if (!isPubliclyOfferedMatch(match)) {
      return NextResponse.json(
        { error: "Cette compétition ne propose plus de nouveaux paris" },
        { status: 400 },
      );
    }
    if (
      !isKnownMarket(market) &&
      !(match.source === "manual" && match.markets?.length)
    ) {
      return NextResponse.json({ error: "Marché invalide" }, { status: 400 });
    }
    if (match.status === "finished") {
      return NextResponse.json(
        { error: "Ce match est terminé" },
        { status: 400 },
      );
    }
    if (match.suspended) {
      return NextResponse.json(
        { error: "Les cotes de ce match sont actuellement suspendues" },
        { status: 400 },
      );
    }
    if (match.source === "manual" && isRealMatchKickoffReached(match)) {
      return NextResponse.json(
        {
          error:
            "Coup d'envoi dépassé — paris pré-match clôturés en attente du direct",
        },
        { status: 400 },
      );
    }

    // Anti-fractionnement : plafonne l'exposition cumulée d'un même joueur sur un même match
    // (exclut la clé courante afin qu'un réessai idempotent parallèle ne se bloque jamais lui-même).
    const [existingMatchStake] = await db
      .select({
        staked: sql<number>`COALESCE(SUM(${bets.stake}), 0)::float8`,
      })
      .from(bets)
      .where(
        and(
          eq(bets.userId, uid),
          eq(bets.matchId, matchId),
          eq(bets.status, "pending"),
          sql`${bets.idempotencyKey} IS DISTINCT FROM ${idempotencyKey}`,
        ),
      );
    const maxMatchCumulative = maxStakeEur * 1.5;
    if ((existingMatchStake?.staked ?? 0) + stake > maxMatchCumulative + 1e-4) {
      return NextResponse.json(
        {
          error: `Exposition maximale atteinte sur ce match (${formatEurAsCurrency(maxMatchCumulative, userCurrency.code)} cumulés)`,
        },
        { status: 400 },
      );
    }

    // Capture de l'état sportif initial pour détecter un événement réel pendant la validation
    const initialHomeScore = match.homeScore ?? 0;
    const initialAwayScore = match.awayScore ?? 0;
    const initialRedHome = match.redHome ?? 0;
    const initialRedAway = match.redAway ?? 0;

    // Validation des paris en direct : recotation serveur et rejet uniquement si un
    // événement réel (but, carton rouge, suspension ou fin de match) survient pendant l'attente.
    let pricedMatch = match;
    if (match.status === "live") {
      if (
        match.suspended ||
        (match.source === "virtual" && isVirtualLateLock(match.startsAt, Date.now(), match.virtualDurationSeconds))
      ) {
        return NextResponse.json(
          { error: "Marché verrouillé (fin de match ou action en cours)" },
          { status: 400 },
        );
      }

      if (match.source === "manual") {
        // Garde-fou anti-late-bet sur match réel : synchronisation fraîche + délai live + détection but/carton
        const realGuard = await verifyLiveRealMatchesBeforeBet([match]);
        if (!realGuard.ok) {
          return NextResponse.json({ error: realGuard.error }, { status: 409 });
        }
        pricedMatch = realGuard.refreshedMap.get(match.id) ?? match;
      } else {
        await new Promise((resolve) => setTimeout(resolve, LIVE_VALIDATION_MS));
        await runLiveEngine();
        const [freshRaw] = await db
          .select()
          .from(matches)
          .where(eq(matches.id, matchId));
        const freshMap = freshRaw
          ? await checkpointVirtualMatchesForBet([freshRaw])
          : new Map<number, MatchRow>();
        const freshMatch = freshRaw
          ? (freshMap.get(freshRaw.id) ?? freshRaw)
          : null;
        if (
          !freshMatch ||
          freshMatch.status === "finished" ||
          freshMatch.suspended ||
          (freshMatch.source === "virtual"
            ? isVirtualLateLock(freshMatch.startsAt, Date.now(), freshMatch.virtualDurationSeconds)
            : minuteNumber(freshMatch.minute) >= 85)
        ) {
          return NextResponse.json(
            {
              error:
                "Pari rejeté : marché suspendu ou match terminé pendant la validation",
            },
            { status: 400 },
          );
        }
        if (
          (freshMatch.homeScore ?? 0) !== initialHomeScore ||
          (freshMatch.awayScore ?? 0) !== initialAwayScore ||
          (freshMatch.redHome ?? 0) !== initialRedHome ||
          (freshMatch.redAway ?? 0) !== initialRedAway
        ) {
          return NextResponse.json(
            {
              error:
                "Action décisive survenue pendant la validation — cote mise à jour, réessayez",
            },
            { status: 409 },
          );
        }
        pricedMatch = freshMatch;
      }
    }

    const homeScore = pricedMatch.homeScore ?? 0;
    const awayScore = pricedMatch.awayScore ?? 0;
    const modelOpts = {
      homeForm: pricedMatch.homeForm ?? 1,
      awayForm: pricedMatch.awayForm ?? 1,
      redHome: pricedMatch.redHome ?? 0,
      redAway: pricedMatch.redAway ?? 0,
      events: pricedMatch.events ?? [],
      regime: pricedMatch.regime ?? null,
      league: pricedMatch.league ?? null,
      matchId: pricedMatch.id,
    };

    // Anti-triche : interdiction de parier sur une issue déjà décidée (gagnée ou
    // devenue impossible) — ex. « Plus de 2,5 » avec 3 buts inscrits, « 0-0 » à 1-0, etc.
    // Un match virtuel affiche une horloge mm:ss : sa « minute football » est dérivée.
    const minute =
      pricedMatch.source === "virtual"
        ? virtualMinuteNumber(pricedMatch.startsAt, Date.now(), pricedMatch.virtualDurationSeconds)
        : effectiveMatchMinuteNumber(pricedMatch);
    if (
      pricedMatch.status === "live" &&
      isKnownMarket(market) &&
      betOutcomeAlreadyDecided(
        pricedMatch.source,
        market,
        selection,
        homeScore,
        awayScore,
        pricedMatch.source === "manual" ? normalizeRealLiveMinuteLabel(pricedMatch) : minute,
        modelOpts,
      )
    ) {
      return NextResponse.json(
        { error: "Ce marché est déjà décidé" },
        { status: 400 },
      );
    }

    // Cotation fixe bookmaker totalement séparée entre Matchs Réels et Matchs Virtuels
    let odds: number | null = null;
    let selectionLabel: string | null = null;
    if (pricedMatch.source === "manual") {
      const realHit = realMatchOddsFor(pricedMatch, market, selection);
      if (!realHit) {
        return NextResponse.json(
          { error: "Sélection fermée ou invalide" },
          { status: 400 },
        );
      }
      odds = realHit.odds;
      selectionLabel = realHit.label;
    } else {
      // Marchés virtuels : cotation par le moteur virtuel, exactement le prix affiché.
      const quote = virtualQuote(pricedMatch, market, selection);
      odds = quote?.odds ?? null;
      selectionLabel = quote?.label ?? null;
    }
    if (odds == null || selectionLabel == null) {
      return NextResponse.json(
        { error: "Sélection invalide" },
        { status: 400 },
      );
    }

    // Cote obsolète / pari « quasi joué » : si l'issue a une probabilité modèle
    // quasi certaine au score courant (ex. 0-0 à la 89' sur le « moins de 2,5 »),
    // on flag le pari pour revue manuelle a posteriori (latence admin-clic sur un
    // markGoal). Le modèle live est la même source que la cotation serveur.
    const liveProb =
      pricedMatch.status === "live" && pricedMatch.source !== "manual"
        ? virtualOutcomeProbability(
            {
              home: pricedMatch.homeTeam,
              away: pricedMatch.awayTeam,
              homeScore,
              awayScore,
              elapsedSeconds: virtualElapsedSeconds(
                pricedMatch.startsAt.getTime(),
                Date.now(),
                resolveVirtualDurationSeconds(pricedMatch.virtualDurationSeconds),
              ),
              homeForm: pricedMatch.homeForm ?? 1,
              awayForm: pricedMatch.awayForm ?? 1,
              durationSeconds: resolveVirtualDurationSeconds(pricedMatch.virtualDurationSeconds),
            },
            market,
            selection,
          )
        : null;
    // Bloque en direct les issues quasi certaines (scalping à 1,01–1,03 en fin de match)
    if (
      pricedMatch.status === "live" &&
      (odds <= 1.03 || (liveProb != null && liveProb >= 0.945))
    ) {
      return NextResponse.json(
        { error: "Marché verrouillé — issue quasi acquise" },
        { status: 400 },
      );
    }

    const riskFlag =
      pricedMatch.status === "live" &&
      isNearDecided(market, selection, homeScore, awayScore, minute, liveProb)
        ? "stale_near_decided"
        : null;

    const roundedStake = roundEurPivot(stake);

    // Transaction courte purement SQL (0 appel externe) :
    //  1) `SET LOCAL lock_timeout = '2500ms'` pour éviter toute file d'attente infinie
    //  2) `FOR SHARE` sur `matches` (500 parieurs simultanés ne se bloquent pas entre eux,
    //     tout en bloquant une mutation concurrente du score/statut)
    //  3) Comparaison `expectedOdds` AVANT tout débit
    //  4) `FOR UPDATE` sur `app_user` (ordre global : `matches` -> `prediction_questions` -> `app_user`)
    //  5) Déduplication atomique `idempotencyKey` contre tout double clic simultané
    type TxOutcome =
      | {
          kind: "ok";
          bet: typeof bets.$inferSelect;
          balance: number;
          deduplicated?: boolean;
        }
      | { kind: "idempotency_conflict" }
      | { kind: "error"; status: number; error: string }
      | { kind: "odds_changed"; details: OddsChangedDetails };

    const txResult: TxOutcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5000ms'`);

      const [lockedRaw] = await tx
        .select()
        .from(matches)
        .where(eq(matches.id, matchId))
        .for("share");

      if (!lockedRaw) {
        return { kind: "error", status: 404, error: "Match introuvable" };
      }

      const [lockedUser] = await tx
        .select({ id: appUser.id, balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, uid))
        .for("update");

      if (!lockedUser) {
        return { kind: "error", status: 404, error: "Compte introuvable" };
      }

      // Déduplication atomique AVANT les contrôles dynamiques de cote/suspension :
      // 20 requêtes identiques envoyées en parallèle retournent 1 création + 19 `deduplicated: true`.
      const inTxIdem = await lookupIdempotencyRecord(
        tx,
        uid,
        "bet:sport",
        idempotencyKey,
        requestHash,
      );
      if (inTxIdem.kind === "conflict") {
        return { kind: "idempotency_conflict" };
      }
      if (inTxIdem.kind === "hit" && inTxIdem.responseBody.bet) {
        return {
          kind: "ok",
          bet: inTxIdem.responseBody.bet as typeof bets.$inferSelect,
          balance: lockedUser.balance,
          deduplicated: true,
        };
      }

      const [concurrentExisting] = await tx
        .select()
        .from(bets)
        .where(
          and(eq(bets.userId, uid), eq(bets.idempotencyKey, idempotencyKey)),
        )
        .limit(1);
      if (concurrentExisting) {
        if (
          concurrentExisting.matchId !== lockedRaw.id ||
          concurrentExisting.market !== market ||
          concurrentExisting.selection !== selection ||
          Math.abs(concurrentExisting.stake - roundedStake) > 1e-5
        ) {
          return { kind: "idempotency_conflict" };
        }
        return {
          kind: "ok",
          bet: concurrentExisting,
          balance: lockedUser.balance,
          deduplicated: true,
        };
      }

      const lockedMatch =
        lockedRaw.source === "manual" ||
        lockedRaw.status !== "live" ||
        lockedRaw.suspended
          ? lockedRaw
          : hydrateLiveMatchRow(lockedRaw, Date.now());

      if (!isPubliclyOfferedMatch(lockedMatch)) {
        return {
          kind: "error",
          status: 400,
          error: "Cette compétition ne propose plus de nouveaux paris",
        };
      }
      if (lockedMatch.status === "finished") {
        return { kind: "error", status: 400, error: "Ce match est terminé" };
      }
      if (lockedMatch.suspended) {
        return {
          kind: "error",
          status: 400,
          error: "Les cotes de ce match sont actuellement suspendues",
        };
      }
      if (
        lockedMatch.source === "manual" &&
        isRealMatchKickoffReached(lockedMatch)
      ) {
        return {
          kind: "error",
          status: 400,
          error:
            "Coup d'envoi dépassé — paris pré-match clôturés en attente du direct",
        };
      }

      const txMinute =
        lockedMatch.source === "virtual"
          ? virtualMinuteNumber(lockedMatch.startsAt, Date.now(), lockedMatch.virtualDurationSeconds)
          : effectiveMatchMinuteNumber(lockedMatch);
      const txHomeScore = lockedMatch.homeScore ?? 0;
      const txAwayScore = lockedMatch.awayScore ?? 0;

      if (lockedMatch.status === "live") {
        if (
          (lockedMatch.source === "virtual" &&
            isVirtualLateLock(
              lockedMatch.startsAt,
              Date.now(),
              lockedMatch.virtualDurationSeconds,
            ))
        ) {
          return {
            kind: "error",
            status: 400,
            error: "Marché verrouillé (fin de match ou action en cours)",
          };
        }
        if (
          txHomeScore !== initialHomeScore ||
          txAwayScore !== initialAwayScore ||
          (lockedMatch.redHome ?? 0) !== initialRedHome ||
          (lockedMatch.redAway ?? 0) !== initialRedAway
        ) {
          return {
            kind: "error",
            status: 409,
            error:
              "Action décisive survenue pendant la validation — cote mise à jour, réessayez",
          };
        }
      }

      const txModelOpts = {
        homeForm: lockedMatch.homeForm ?? 1,
        awayForm: lockedMatch.awayForm ?? 1,
        redHome: lockedMatch.redHome ?? 0,
        redAway: lockedMatch.redAway ?? 0,
        events: lockedMatch.events ?? [],
        regime: lockedMatch.regime ?? null,
        league: lockedMatch.league ?? null,
        matchId: lockedMatch.id,
      };

      if (
        lockedMatch.status === "live" &&
        isKnownMarket(market) &&
        betOutcomeAlreadyDecided(
          lockedMatch.source,
          market,
          selection,
          txHomeScore,
          txAwayScore,
          lockedMatch.source === "manual" ? normalizeRealLiveMinuteLabel(lockedMatch) : txMinute,
          txModelOpts,
        )
      ) {
        return {
          kind: "error",
          status: 400,
          error: "Ce marché est déjà décidé",
        };
      }

      let rawServerOdds: number | null = null;
      let txSelectionLabel: string | null = null;
      if (lockedMatch.source === "manual") {
        const realHit = realMatchOddsFor(lockedMatch, market, selection);
        if (!realHit) {
          return {
            kind: "error",
            status: 400,
            error: "Sélection fermée ou invalide",
          };
        }
        rawServerOdds = realHit.odds;
        txSelectionLabel = realHit.label;
      } else {
        // Prix virtuel : même moteur que la grille affichée.
        const quote = virtualQuote(lockedMatch, market, selection);
        rawServerOdds = quote?.odds ?? null;
        txSelectionLabel = quote?.label ?? null;
        if (rawServerOdds == null || txSelectionLabel == null) {
          return { kind: "error", status: 400, error: "Sélection invalide" };
        }
      }

      const serverOdds = roundOdds2(rawServerOdds);

      const txLiveProb =
        lockedMatch.status === "live" && lockedMatch.source !== "manual"
          ? virtualOutcomeProbability(
              {
                home: lockedMatch.homeTeam,
                away: lockedMatch.awayTeam,
                homeScore: txHomeScore,
                awayScore: txAwayScore,
                elapsedSeconds: virtualElapsedSeconds(
                  lockedMatch.startsAt.getTime(),
                  Date.now(),
                  resolveVirtualDurationSeconds(lockedMatch.virtualDurationSeconds),
                ),
                homeForm: lockedMatch.homeForm ?? 1,
                awayForm: lockedMatch.awayForm ?? 1,
                durationSeconds: resolveVirtualDurationSeconds(lockedMatch.virtualDurationSeconds),
              },
              market,
              selection,
            )
          : null;

      if (
        lockedMatch.status === "live" &&
        (serverOdds <= 1.03 || (txLiveProb != null && txLiveProb >= 0.945))
      ) {
        return {
          kind: "error",
          status: 400,
          error: "Marché verrouillé — issue quasi acquise",
        };
      }

      // Contrôle strict de variation de cote AVANT tout débit (ne fait JAMAIS confiance à expectedOdds pour le gain)
      const oddsCheck = checkOddsChange({
        expectedOdds,
        serverOdds,
        policy: oddsPolicy,
      });
      if (!oddsCheck.ok) {
        return {
          kind: "odds_changed",
          details: {
            previousOdds: oddsCheck.roundedExpectedOdds,
            currentOdds: oddsCheck.roundedServerOdds,
            direction: oddsCheck.direction,
          },
        };
      }

      if (lockedUser.balance < roundedStake) {
        return { kind: "error", status: 400, error: "Solde insuffisant" };
      }

      // Anti-spam sous verrou `app_user FOR UPDATE` (après contrôle idempotence et solde) :
      // bloque les rafales de paris distincts quand le solde permettrait d'en enchaîner plusieurs en < 700 ms.
      const [lastBetInTx] = await tx
        .select({ placedAt: bets.placedAt })
        .from(bets)
        .where(eq(bets.userId, uid))
        .orderBy(desc(bets.placedAt))
        .limit(1);
      if (
        lastBetInTx &&
        Date.now() - lastBetInTx.placedAt.getTime() < BET_COOLDOWN_MS
      ) {
        return {
          kind: "error",
          status: 429,
          error: "Trop rapide — veuillez patienter",
        };
      }

      const txRiskFlag =
        lockedMatch.status === "live" &&
        isNearDecided(
          market,
          selection,
          txHomeScore,
          txAwayScore,
          txMinute,
          txLiveProb,
        )
          ? "stale_near_decided"
          : null;

      // Gain potentiel calculé EXCLUSIVEMENT avec `serverOdds`
      const potentialWin = roundEurPivot(
        Math.min(maxPayoutEur, roundedStake * serverOdds),
      );

      const [bet] = await tx
        .insert(bets)
        .values({
          userId: uid,
          matchId: lockedMatch.id,
          sport: lockedMatch.sport,
          league: lockedMatch.league,
          homeTeam: lockedMatch.homeTeam,
          awayTeam: lockedMatch.awayTeam,
          market,
          selection,
          selectionLabel: txSelectionLabel,
          odds: serverOdds,
          stake: roundedStake,
          potentialWin,
          status: "pending",
          riskFlag: txRiskFlag,
          idempotencyKey,
        })
        .returning();

      const [updatedUser] = await tx
        .update(appUser)
        .set({
          balance: sql`ROUND((${appUser.balance} - ${roundedStake})::numeric, 6)::float8`,
        })
        .where(eq(appUser.id, uid))
        .returning({ balance: appUser.balance });

      await saveIdempotencyRecord(tx, {
        userId: uid,
        scope: "bet:sport",
        idempotencyKey,
        requestHash,
        statusCode: 200,
        responseBody: { bet, balance: updatedUser.balance },
      });

      return { kind: "ok", bet, balance: updatedUser.balance };
    });

    if (txResult.kind === "idempotency_conflict") {
      return idempotencyConflictResponse();
    }

    if (txResult.kind === "odds_changed") {
      const dirLabel =
        txResult.details.direction === "up" ? "augmenté" : "évolué";
      return NextResponse.json(
        {
          error: `La cote a ${dirLabel} (${txResult.details.previousOdds.toFixed(2).replace(".", ",")} → ${txResult.details.currentOdds.toFixed(2).replace(".", ",")}). Confirmez la nouvelle cote pour valider.`,
          code: ODDS_CHANGED_CODE,
          details: txResult.details,
        },
        { status: 409 },
      );
    }

    if (txResult.kind === "error") {
      return NextResponse.json(
        { error: txResult.error },
        { status: txResult.status },
      );
    }

    if (!txResult.deduplicated) {
      notifyNewBetPlaced({ userId: uid, kind: "sport" });
    }
    return NextResponse.json({
      bet: txResult.bet,
      balance: txResult.balance,
      ...(txResult.deduplicated ? { deduplicated: true } : {}),
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/bets");
  }
}
