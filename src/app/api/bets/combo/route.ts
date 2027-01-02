import { normalizeRealLiveMinuteLabel } from "@/lib/live-clock";
import { isPubliclyOfferedMatch } from "@/lib/real-leagues";
import { refreshOddsProvider } from "@/lib/odds-1xbet";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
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
import {
  appUser,
  bets,
  comboBets,
  matches,
  predictionQuestions,
  type ComboLeg,
} from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { notifyNewBetPlaced } from "@/lib/active-state-cache";
import {
  computeComboQuote,
  MAX_COMBO_LEGS,
  MIN_COMBO_LEGS,
} from "@/lib/combo-math";
import { invalidateHouseHealthCache } from "@/lib/house-brain";
import { invalidatePredictionsCatalogCache } from "@/lib/response-cache";
import {
  effectiveMatchMinuteNumber,
  isKnownMarket,
  isRealMatchKickoffReached,
  liveMarketOddsFor,
  marketLabelFor,
  marketOddsFor,
  betOutcomeAlreadyDecided,
  minuteNumber,
  realMatchOddsFor,
} from "@/lib/markets";
import { getBettingLimits } from "@/lib/betting-limits";
import { limitsForCurrency } from "@/lib/betting-limits-shared";
import { getComboBoostSettings } from "@/lib/admin-settings-server";
import {
  checkOddsChange,
  extractIdempotencyKey,
  normalizeOddsPolicy,
  ODDS_CHANGED_CODE,
  roundOdds2,
  type OddsChangedDetails,
  type OddsChangedLegDetail,
} from "@/lib/odds-lock";
import {
  computeIdempotencyHash,
  idempotencyConflictResponse,
  lookupIdempotencyRecord,
  saveIdempotencyRecord,
} from "@/lib/idempotency";
import { formatServerErrorResponse } from "@/lib/db-error";
import { ensureMlLoaded } from "@/lib/ml-engine";
import { verifyLiveRealMatchesBeforeBet } from "@/lib/real-sports-feed";
import {
  formatEurAsCurrency,
  getCurrencyConfig,
  localToEur,
  roundEurPivot,
} from "@/lib/countries";
import { requireUserId } from "@/lib/session";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { teamLogo } from "@/lib/team-logos";
import { maintenanceBlock } from "@/lib/maintenance";
import { isBettingClosed } from "@/lib/prediction-live";

export const dynamic = "force-dynamic";

const BET_COOLDOWN_MS = 700;
const LIVE_VALIDATION_MS = 300;

interface IncomingLeg {
  kind: "sport" | "prediction";
  matchId?: number;
  questionId?: number;
  market?: string;
  selection: string;
  expectedOdds?: number;
}

export async function POST(req: NextRequest) {
  // Cotes du bookmaker de référence : on rafraîchit le cache local avant de pricer, pour que
  // le prix validé soit exactement celui affiché (aucun écart au moment de miser).
  await refreshOddsProvider();
  enterDbEgressRoute("POST /api/bets/combo");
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
      legs?: IncomingLeg[];
      stake?: number;
      expectedTotalOdds?: number;
      oddsPolicy?: string;
      idempotencyKey?: string;
      expectedMaxPayoutXof?: number;
    };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const rawLegs = Array.isArray(body.legs) ? body.legs : [];
    const stake = Number(body.stake);
    const expectedTotalOdds = Number(body.expectedTotalOdds);
    const oddsPolicy = normalizeOddsPolicy(body.oddsPolicy);
    const idempotencyKey = extractIdempotencyKey(
      body.idempotencyKey,
      req.headers.get("idempotency-key"),
    );

    if (!idempotencyKey) {
      return NextResponse.json(
        { error: "Clé d'idempotence manquante ou invalide" },
        { status: 400 },
      );
    }
    if (rawLegs.length < MIN_COMBO_LEGS) {
      return NextResponse.json(
        { error: `Un combiné nécessite au moins ${MIN_COMBO_LEGS} sélections` },
        { status: 400 },
      );
    }
    const [bettingLimits, comboBoost] = await Promise.all([
      getBettingLimits(),
      getComboBoostSettings(),
    ]);
    const comboLimit = Math.min(MAX_COMBO_LEGS, bettingLimits.maxComboLegs);

    const [currencyUser] = await db
      .select({ currency: appUser.currency, stakeLimit: appUser.stakeLimit })
      .from(appUser)
      .where(eq(appUser.id, uid))
      .limit(1);
    const userCurrency = getCurrencyConfig(currencyUser?.currency);
    const { minEur: minStakeEur, maxEur: maxStakeEur } = limitsForCurrency(
      bettingLimits,
      userCurrency.code,
    );
    // Plafond de mise manuel admin (prioritaire sur le plafond global).
    const manualStakeLimit = Number(currencyUser?.stakeLimit ?? 0);
    const effectiveMaxStakeEur =
      manualStakeLimit > 0
        ? Math.min(maxStakeEur, manualStakeLimit)
        : maxStakeEur;

    if (!Number.isFinite(expectedTotalOdds) || expectedTotalOdds <= 1) {
      return NextResponse.json(
        {
          error:
            "Cote totale attendue manquante ou invalide — veuillez rafraîchir le coupon",
        },
        { status: 400 },
      );
    }

    // Règle anti-corrélation bookmaker : 1 seule sélection par match et 1 seule par question !
    const seenMatches = new Set<number>();
    const seenQuestions = new Set<number>();

    for (const l of rawLegs) {
      if (!l || !l.selection) {
        return NextResponse.json(
          { error: "Sélection invalide dans le combiné" },
          { status: 400 },
        );
      }
      const legExpected = Number(l.expectedOdds);
      if (!Number.isFinite(legExpected) || legExpected <= 1) {
        return NextResponse.json(
          {
            error: "Cote affichée manquante sur l'une des sélections du coupon",
          },
          { status: 400 },
        );
      }
      if (l.kind === "sport") {
        const mid = Number(l.matchId);
        if (!mid)
          return NextResponse.json(
            { error: "Match manquant" },
            { status: 400 },
          );
        if (seenMatches.has(mid)) {
          return NextResponse.json(
            { error: "Impossible de combiner deux sélections d'un même match" },
            { status: 400 },
          );
        }
        seenMatches.add(mid);
      } else if (l.kind === "prediction") {
        const qid = Number(l.questionId);
        if (!qid)
          return NextResponse.json(
            { error: "Question manquante" },
            { status: 400 },
          );
        if (seenQuestions.has(qid)) {
          return NextResponse.json(
            { error: "Impossible de combiner deux choix d'une même question" },
            { status: 400 },
          );
        }
        seenQuestions.add(qid);
      } else {
        return NextResponse.json(
          { error: "Type de sélection inconnu" },
          { status: 400 },
        );
      }
    }

    const roundedInputStake = roundEurPivot(stake);
    const requestHash = computeIdempotencyHash({
      legs: rawLegs.map((l) => ({
        kind: l.kind,
        matchId: l.kind === "sport" ? Number(l.matchId) : null,
        questionId: l.kind === "prediction" ? Number(l.questionId) : null,
        market: l.market ?? "result",
        selection: l.selection,
        expectedOdds: roundOdds2(Number(l.expectedOdds)),
      })),
      stake: roundedInputStake,
      expectedTotalOdds: roundOdds2(expectedTotalOdds),
    });

    const preIdem = await lookupIdempotencyRecord(
      db,
      uid,
      "bet:combo",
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

    // Fallback O(1) sur la colonne `combo_bets.idempotency_key`
    const [alreadyPlaced] = await db
      .select()
      .from(comboBets)
      .where(
        and(
          eq(comboBets.userId, uid),
          eq(comboBets.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (alreadyPlaced) {
      const sameLegs =
        Array.isArray(alreadyPlaced.legs) &&
        alreadyPlaced.legs.length === rawLegs.length &&
        alreadyPlaced.legs.every((storedLeg, idx) => {
          const inc = rawLegs[idx];
          return (
            storedLeg.kind === inc.kind &&
            (storedLeg.matchId ?? null) ===
              (inc.kind === "sport" ? Number(inc.matchId) : null) &&
            (storedLeg.questionId ?? null) ===
              (inc.kind === "prediction" ? Number(inc.questionId) : null) &&
            storedLeg.selection === inc.selection
          );
        });
      if (
        !sameLegs ||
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

    if (rawLegs.length > comboLimit) {
      return NextResponse.json(
        { error: `Maximum ${comboLimit} sélections par combiné` },
        { status: 400 },
      );
    }

    const initialMatchRows =
      seenMatches.size > 0
        ? await db
            .select()
            .from(matches)
            .where(inArray(matches.id, [...seenMatches]))
        : [];

    const initialMatchMap =
      await checkpointVirtualMatchesForBet(initialMatchRows);
    const syncedMatchRows = [...initialMatchMap.values()];

    // Séparation stricte : interdiction absolue de mélanger des matchs réels et des matchs virtuels
    const hasRealMatch = syncedMatchRows.some((m) => m.source === "manual");
    const hasVirtualMatch = syncedMatchRows.some((m) => m.source !== "manual");
    if (hasRealMatch && hasVirtualMatch) {
      return NextResponse.json(
        {
          error:
            "Impossible de mélanger des matchs réels et des matchs virtuels dans un même pari combiné",
        },
        { status: 400 },
      );
    }

    for (const m of syncedMatchRows) {
      if (!isPubliclyOfferedMatch(m)) {
        return NextResponse.json(
          { error: "Une compétition ne propose plus de nouveaux paris" },
          { status: 400 },
        );
      }
      if (m.suspended) {
        return NextResponse.json(
          { error: `Cotes suspendues sur ${m.homeTeam} – ${m.awayTeam}` },
          { status: 400 },
        );
      }
      if (m.source === "manual" && isRealMatchKickoffReached(m)) {
        return NextResponse.json(
          { error: `Coup d'envoi dépassé sur ${m.homeTeam} – ${m.awayTeam}` },
          { status: 400 },
        );
      }
    }

    // Capture de l'état live initial et délai anti-but avant d'ouvrir la transaction SQL
    const liveInitial = new Map<
      number,
      { homeScore: number; awayScore: number; redHome: number; redAway: number }
    >();
    const liveRealRows = syncedMatchRows.filter(
      (m) => m.status === "live" && m.source === "manual",
    );
    for (const m of syncedMatchRows) {
      if (m.status === "live") {
        if (
          m.suspended ||
          (m.source === "virtual" && isVirtualLateLock(m.startsAt, Date.now(), m.virtualDurationSeconds))
        ) {
          return NextResponse.json(
            { error: `Marché verrouillé sur ${m.homeTeam} – ${m.awayTeam}` },
            { status: 400 },
          );
        }
        liveInitial.set(m.id, {
          homeScore: m.homeScore ?? 0,
          awayScore: m.awayScore ?? 0,
          redHome: m.redHome ?? 0,
          redAway: m.redAway ?? 0,
        });
      }
    }

    if (liveInitial.size > 0) {
      if (liveRealRows.length > 0) {
        const realGuard = await verifyLiveRealMatchesBeforeBet(liveRealRows);
        if (!realGuard.ok) {
          return NextResponse.json({ error: realGuard.error }, { status: 409 });
        }
      } else {
        await new Promise((r) => setTimeout(r, LIVE_VALIDATION_MS));
        if (hasVirtualMatch) {
          await runLiveEngine();
        }
        const freshMatches = await db
          .select()
          .from(matches)
          .where(inArray(matches.id, [...seenMatches]));
        await checkpointVirtualMatchesForBet(freshMatches);
      }
    }

    const roundedStake = roundEurPivot(stake);

    type ComboTxOutcome =
      | {
          kind: "ok";
          bet: typeof comboBets.$inferSelect;
          balance: number;
          predQuestionIds: number[];
          deduplicated?: boolean;
        }
      | { kind: "idempotency_conflict" }
      | { kind: "error"; status: number; error: string }
      | { kind: "odds_changed"; details: OddsChangedDetails };

    // Transaction SQL courte (0 appel externe) :
    //  1) `SET LOCAL lock_timeout = '2500ms'`
    //  2) `ORDER BY id FOR SHARE` sur `matches` puis `prediction_questions` (ordre canonique global,
    //     les verrous partagés ne bloquent pas les autres parieurs entre eux)
    //  3) Comparaison des cotes AVANT tout débit
    //  4) `FOR UPDATE` sur `app_user` + déduplication `idempotencyKey` + insertion + débit solde
    const txResult: ComboTxOutcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5000ms'`);

      const lockedMatchesRaw =
        seenMatches.size > 0
          ? await tx
              .select()
              .from(matches)
              .where(inArray(matches.id, [...seenMatches]))
              .orderBy(asc(matches.id))
              .for("share")
          : [];

      const lockedQuestions =
        seenQuestions.size > 0
          ? await tx
              .select()
              .from(predictionQuestions)
              .where(inArray(predictionQuestions.id, [...seenQuestions]))
              .orderBy(asc(predictionQuestions.id))
              .for("share")
          : [];

      const [lockedUser] = await tx
        .select({ id: appUser.id, balance: appUser.balance })
        .from(appUser)
        .where(eq(appUser.id, uid))
        .for("update");

      if (!lockedUser) {
        return { kind: "error", status: 404, error: "Compte introuvable" };
      }

      const inTxIdem = await lookupIdempotencyRecord(
        tx,
        uid,
        "bet:combo",
        idempotencyKey,
        requestHash,
      );
      if (inTxIdem.kind === "conflict") {
        return { kind: "idempotency_conflict" };
      }
      if (inTxIdem.kind === "hit" && inTxIdem.responseBody.bet) {
        return {
          kind: "ok",
          bet: inTxIdem.responseBody.bet as typeof comboBets.$inferSelect,
          balance: lockedUser.balance,
          predQuestionIds: [],
          deduplicated: true,
        };
      }

      const [concurrentExisting] = await tx
        .select()
        .from(comboBets)
        .where(
          and(
            eq(comboBets.userId, uid),
            eq(comboBets.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);
      if (concurrentExisting) {
        const sameLegs =
          Array.isArray(concurrentExisting.legs) &&
          concurrentExisting.legs.length === rawLegs.length &&
          concurrentExisting.legs.every((storedLeg, idx) => {
            const inc = rawLegs[idx];
            return (
              storedLeg.kind === inc.kind &&
              (storedLeg.matchId ?? null) ===
                (inc.kind === "sport" ? Number(inc.matchId) : null) &&
              (storedLeg.questionId ?? null) ===
                (inc.kind === "prediction" ? Number(inc.questionId) : null) &&
              storedLeg.selection === inc.selection
            );
          });
        if (
          !sameLegs ||
          Math.abs(concurrentExisting.stake - roundedStake) > 1e-5
        ) {
          return { kind: "idempotency_conflict" };
        }
        return {
          kind: "ok",
          bet: concurrentExisting,
          balance: lockedUser.balance,
          predQuestionIds: [],
          deduplicated: true,
        };
      }

      const nowMs = Date.now();
      const txMatchMap = new Map(
        lockedMatchesRaw.map((raw) => [
          raw.id,
          raw.source === "manual" || raw.status !== "live" || raw.suspended
            ? raw
            : hydrateLiveMatchRow(raw, nowMs),
        ]),
      );
      const txQuestionMap = new Map(lockedQuestions.map((q) => [q.id, q]));

      for (const [mid, init] of liveInitial.entries()) {
        const fm = txMatchMap.get(mid);
        if (
          !fm ||
          fm.status === "finished" ||
          fm.suspended ||
          (fm.source === "virtual" && isVirtualLateLock(fm.startsAt, Date.now(), fm.virtualDurationSeconds))
        ) {
          return {
            kind: "error",
            status: 400,
            error:
              "Un match en direct a été suspendu ou terminé pendant la validation",
          };
        }
        if (
          (fm.homeScore ?? 0) !== init.homeScore ||
          (fm.awayScore ?? 0) !== init.awayScore ||
          (fm.redHome ?? 0) !== init.redHome ||
          (fm.redAway ?? 0) !== init.redAway
        ) {
          return {
            kind: "error",
            status: 409,
            error: "Action décisive en direct — cotes mises à jour, réessayez",
          };
        }
      }

      const pricedLegs: ComboLeg[] = [];
      const updatedLegs: OddsChangedLegDetail[] = [];
      let anyLegBlockedByPolicy = false;

      for (const leg of rawLegs) {
        const legExpectedOdds = Number(leg.expectedOdds);

        if (leg.kind === "sport") {
          const m = txMatchMap.get(Number(leg.matchId));
          if (!m || m.status === "finished") {
            return {
              kind: "error",
              status: 400,
              error: "L'un des matchs sélectionnés est déjà terminé",
            };
          }
          if (!isPubliclyOfferedMatch(m)) {
            return {
              kind: "error",
              status: 400,
              error: "Une compétition ne propose plus de nouveaux paris",
            };
          }
          if (m.suspended) {
            return {
              kind: "error",
              status: 400,
              error: `Cotes suspendues sur ${m.homeTeam} – ${m.awayTeam}`,
            };
          }
          if (m.source === "manual" && isRealMatchKickoffReached(m)) {
            return {
              kind: "error",
              status: 400,
              error: `Coup d'envoi dépassé sur ${m.homeTeam} – ${m.awayTeam}`,
            };
          }

          const market = leg.market ?? "result";
          if (
            !isKnownMarket(market) &&
            !(m.source === "manual" && m.markets?.length)
          ) {
            return { kind: "error", status: 400, error: "Marché invalide" };
          }

          const h = m.homeScore ?? 0;
          const a = m.awayScore ?? 0;
          const min =
            m.source === "virtual"
              ? virtualMinuteNumber(m.startsAt, Date.now(), m.virtualDurationSeconds)
              : effectiveMatchMinuteNumber(m);
          const formOpts = {
            homeForm: m.homeForm ?? 1,
            awayForm: m.awayForm ?? 1,
            redHome: m.redHome ?? 0,
            redAway: m.redAway ?? 0,
            events: m.events ?? [],
            regime: m.regime ?? null,
            league: m.league ?? null,
            matchId: m.id,
          };

          if (
            m.status === "live" &&
            isKnownMarket(market) &&
            betOutcomeAlreadyDecided(m.source, market, leg.selection, h, a, m.source === "manual" ? normalizeRealLiveMinuteLabel(m) : min, formOpts)
          ) {
            return {
              kind: "error",
              status: 400,
              error: `Sélection déjà décidée sur ${m.homeTeam} – ${m.awayTeam}`,
            };
          }

          let rawOdds: number | null = null;
          let selectionLabel: string | null = null;

          if (m.source === "manual") {
            const realHit = realMatchOddsFor(m, market, leg.selection);
            if (realHit) {
              rawOdds = realHit.odds;
              selectionLabel = realHit.label;
            }
          } else {
            // Match virtuel : cotation par le moteur virtuel (prix affiché à l'écran).
            const quote = virtualQuote(m, market, leg.selection);
            rawOdds = quote?.odds ?? null;
            selectionLabel = quote?.label ?? null;
          }

          if (rawOdds == null || selectionLabel == null) {
            return {
              kind: "error",
              status: 400,
              error: `Sélection fermée sur ${m.homeTeam} – ${m.awayTeam}`,
            };
          }

          const serverLegOdds = roundOdds2(rawOdds);
          if (m.status === "live" && serverLegOdds <= 1.04) {
            return {
              kind: "error",
              status: 400,
              error: `Cote verrouillée sur ${m.homeTeam} – ${m.awayTeam}`,
            };
          }

          const legCheck = checkOddsChange({
            expectedOdds: legExpectedOdds,
            serverOdds: serverLegOdds,
            policy: oddsPolicy,
          });
          if (!legCheck.ok) {
            anyLegBlockedByPolicy = true;
            updatedLegs.push({
              kind: "sport",
              matchId: m.id,
              market,
              selection: leg.selection,
              previousOdds: legCheck.roundedExpectedOdds,
              currentOdds: legCheck.roundedServerOdds,
              direction: legCheck.direction,
            });
          } else if (
            Math.round(serverLegOdds * 100) !==
            Math.round(legExpectedOdds * 100)
          ) {
            updatedLegs.push({
              kind: "sport",
              matchId: m.id,
              market,
              selection: leg.selection,
              previousOdds: roundOdds2(legExpectedOdds),
              currentOdds: serverLegOdds,
              direction: serverLegOdds >= legExpectedOdds ? "up" : "down",
            });
          }

          pricedLegs.push({
            kind: "sport",
            matchId: m.id,
            questionId: null,
            sport: m.sport,
            league: m.league,
            title: `${m.homeTeam} – ${m.awayTeam}`,
            homeTeam: m.homeTeam,
            awayTeam: m.awayTeam,
            homeLogo: teamLogo(m.homeTeam, m.homeLogo),
            awayLogo: teamLogo(m.awayTeam, m.awayLogo),
            market,
            selection: leg.selection,
            selectionLabel,
            odds: serverLegOdds,
            status: "pending",
          });
        } else {
          const q = txQuestionMap.get(Number(leg.questionId));
          if (!q || isBettingClosed(q, new Date(nowMs))) {
            return {
              kind: "error",
              status: 400,
              error: "L'une des questions sélectionnées est clôturée",
            };
          }

          let rawOdds: number | null = null;
          let selectionLabel: string | null = null;
          const isMulti = Array.isArray(q.options) && q.options.length >= 2;

          if (isMulti && q.options) {
            const opt = q.options.find((o) => o.key === leg.selection);
            if (opt) {
              rawOdds = opt.odds;
              selectionLabel = opt.label;
            }
          } else if (leg.selection === "yes" || leg.selection === "no") {
            rawOdds = leg.selection === "yes" ? q.oddsYes : q.oddsNo;
            selectionLabel = leg.selection === "yes" ? "Oui" : "Non";
          }

          if (rawOdds == null || selectionLabel == null) {
            return {
              kind: "error",
              status: 400,
              error: `Choix invalide sur « ${q.question} »`,
            };
          }

          const serverLegOdds = roundOdds2(rawOdds);
          const marketKey = isMulti ? "multichoice" : "yesno";

          const legCheck = checkOddsChange({
            expectedOdds: legExpectedOdds,
            serverOdds: serverLegOdds,
            policy: oddsPolicy,
          });
          if (!legCheck.ok) {
            anyLegBlockedByPolicy = true;
            updatedLegs.push({
              kind: "prediction",
              questionId: q.id,
              market: marketKey,
              selection: leg.selection,
              previousOdds: legCheck.roundedExpectedOdds,
              currentOdds: legCheck.roundedServerOdds,
              direction: legCheck.direction,
            });
          } else if (
            Math.round(serverLegOdds * 100) !==
            Math.round(legExpectedOdds * 100)
          ) {
            updatedLegs.push({
              kind: "prediction",
              questionId: q.id,
              market: marketKey,
              selection: leg.selection,
              previousOdds: roundOdds2(legExpectedOdds),
              currentOdds: serverLegOdds,
              direction: serverLegOdds >= legExpectedOdds ? "up" : "down",
            });
          }

          pricedLegs.push({
            kind: "prediction",
            matchId: null,
            questionId: q.id,
            sport: "prédiction",
            league: q.category,
            title: q.question,
            market: marketKey,
            selection: leg.selection,
            selectionLabel,
            odds: serverLegOdds,
            status: "pending",
          });
        }
      }

      // Cote totale calculée EXCLUSIVEMENT à partir des cotes serveur verrouillées
      const serverQuote = computeComboQuote(
        pricedLegs.map((l) => l.odds),
        roundedStake,
        localToEur(bettingLimits.maxPayoutXof, "XOF"),
        comboBoost,
      );

      if (
        !Number.isFinite(serverQuote.totalOdds) ||
        !Number.isFinite(serverQuote.potentialWin)
      ) {
        return {
          kind: "error" as const,
          status: 400,
          error: "Cote combinée trop élevée pour être calculée en sécurité.",
        };
      }
      const totalCheck = checkOddsChange({
        expectedOdds: expectedTotalOdds,
        serverOdds: serverQuote.totalOdds,
        policy: oddsPolicy,
      });

      if (anyLegBlockedByPolicy || !totalCheck.ok) {
        const roundedPrevTotal = roundOdds2(expectedTotalOdds);
        return {
          kind: "odds_changed",
          details: {
            previousOdds: roundedPrevTotal,
            currentOdds: serverQuote.totalOdds,
            direction:
              serverQuote.totalOdds >= roundedPrevTotal ? "up" : "down",
            updatedLegs,
          },
        };
      }

      if (lockedUser.balance < roundedStake) {
        return { kind: "error", status: 400, error: "Solde insuffisant" };
      }

      const [lastComboInTx] = await tx
        .select({ placedAt: comboBets.placedAt })
        .from(comboBets)
        .where(eq(comboBets.userId, uid))
        .orderBy(desc(comboBets.placedAt))
        .limit(1);
      if (
        lastComboInTx &&
        Date.now() - lastComboInTx.placedAt.getTime() < BET_COOLDOWN_MS
      ) {
        return {
          kind: "error",
          status: 429,
          error: "Trop rapide — veuillez patienter",
        };
      }

      const [inserted] = await tx
        .insert(comboBets)
        .values({
          userId: uid,
          legs: pricedLegs,
          baseOdds: serverQuote.baseOdds,
          boostPct: serverQuote.boostPct,
          totalOdds: serverQuote.totalOdds,
          stake: roundedStake,
          potentialWin: serverQuote.potentialWin,
          status: "pending",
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
        scope: "bet:combo",
        idempotencyKey,
        requestHash,
        statusCode: 200,
        responseBody: { bet: inserted, balance: updatedUser.balance },
      });

      const predQuestionIds = pricedLegs
        .filter((l) => l.kind === "prediction" && l.questionId != null)
        .map((l) => l.questionId as number);

      return {
        kind: "ok",
        bet: inserted,
        balance: updatedUser.balance,
        predQuestionIds,
      };
    });

    if (txResult.kind === "idempotency_conflict") {
      return idempotencyConflictResponse();
    }

    if (txResult.kind === "odds_changed") {
      const dirLabel =
        txResult.details.direction === "up" ? "augmenté" : "évolué";
      return NextResponse.json(
        {
          error: `Les cotes du coupon ont ${dirLabel} (${txResult.details.previousOdds.toFixed(2).replace(".", ",")} → ${txResult.details.currentOdds.toFixed(2).replace(".", ",")}). Confirmez pour valider.`,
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
      if (txResult.predQuestionIds.length > 0) {
        const share = roundEurPivot(roundedStake / Math.max(1, rawLegs.length));
        await db
          .update(predictionQuestions)
          .set({ volume: sql`${predictionQuestions.volume} + ${share}` })
          .where(inArray(predictionQuestions.id, txResult.predQuestionIds))
          .catch(() => undefined);
        invalidatePredictionsCatalogCache();
      }
      notifyNewBetPlaced({ userId: uid, kind: "combo" });
      invalidateHouseHealthCache();
    }

    return NextResponse.json({
      bet: txResult.bet,
      balance: txResult.balance,
      ...(txResult.deduplicated ? { deduplicated: true } : {}),
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/bets/combo");
  }
}
