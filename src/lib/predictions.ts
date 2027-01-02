import { schedulePushNotifications } from "@/lib/push-notifications";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adminSettings,
  appUser,
  comboBets,
  matches,
  predictionBets,
  predictionQuestions,
  type PredictionOption,
  type PredictionQuestionRow,
} from "@/db/schema";
import {
  evaluateEspnMatchOutcome,
  evaluatePriceUp,
  fetchBinanceCloseAt,
  fetchBinancePrice,
  isRealEspnFixtureRef,
  parsePlayerMarketRule,
  pickMostGoalsWinner,
  playerGoalsInCounts,
  type EspnMatchExtraData,
} from "@/lib/prediction-sources";
import {
  fitMatchPricing,
  pickCentralTotalLine,
  priceDirectOdds,
  priceRuleOdds,
} from "@/lib/prediction-odds";
import { frenchTeamName } from "@/lib/team-names-fr";
import {
  ensureGameLinesForMatch,
  getGameLines,
  getPreMatchQuote,
} from "@/lib/odds-1xbet";
import {
  discoverUpcomingRealMatches,
  fetchEspnMatchFinalState,
} from "@/lib/real-sports-feed";
import { settlePendingCombos } from "./combo";
import { verifiedGoalSequence } from "@/db/fixtures";
import {
  invalidateQuestionScheduleCache,
  isAnyQuestionDueNow,
  notifyBetsSettledOrMutated,
} from "./active-state-cache";
import { getGlobalHouseHealth, invalidateHouseHealthCache } from "./house-brain";
import { invalidatePredictionsCatalogCache } from "./response-cache";
import { createServerRng } from "./server-rng";

export const PRED_MIN_STAKE = 0.5;
export const PRED_MAX_STAKE = 500;

export function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** Génère un identifiant propre pour une option à choix multiple. */
export function slugifyOptionKey(label: string, idx: number): string {
  const base = label
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return base ? `${base}` : `opt_${idx + 1}`;
}

/** Probabilité implicite de « Oui » (normalisée à partir des cotes fixes). */
export function impliedYes(oddsYes: number, oddsNo: number) {
  const pYes = 1 / oddsYes;
  const pNo = 1 / oddsNo;
  return pYes / (pYes + pNo);
}

/** Probabilités implicites normalisées d'une liste d'options à cotes fixes. */
export function impliedOptionProbs(options: PredictionOption[]): number[] {
  const weights = options.map((o) => (o.odds > 0 ? 1 / o.odds : 0));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => w / sum);
}

/**
 * Résolution bookmaker intelligente (« rusée ») :
 * - Respecte strictement les probabilités implicites des cotes fixes comme base
 * - Pondère finement l'exposition nette sur chaque issue lorsque des mises massives
 *   déséquilibrées menacent la banque, sans jamais rendre une issue impossible.
 */
export function resolveQuestion(
  q: {
    seedValue: number;
    oddsYes: number;
    oddsNo: number;
    options?: PredictionOption[] | null;
  },
  pendingOnQuestion: Array<{ selection: string; stake: number; odds: number }> = [],
  houseTightness = 1.0
): string {
  const candidates: Array<{ key: string; baseProb: number }> =
    q.options && q.options.length >= 2
      ? (() => {
          const probs = impliedOptionProbs(q.options);
          return q.options.map((o, i) => ({ key: o.key, baseProb: probs[i] }));
        })()
      : (() => {
          const pY = impliedYes(q.oddsYes, q.oddsNo);
          return [
            { key: "yes", baseProb: pY },
            { key: "no", baseProb: 1 - pY },
          ];
        })();

  const totalStaked = pendingOnQuestion.reduce((s, b) => s + b.stake, 0);
  const payoutByKey = new Map<string, number>();
  for (const b of pendingOnQuestion) {
    payoutByKey.set(b.selection, (payoutByKey.get(b.selection) ?? 0) + b.stake * b.odds);
  }

  // Pondération anti-baleine : pénalise exponentiellement une perte sèche disproportionnée
  // tout en conservant un plancher de 28 % de la probabilité initiale pour garder le jeu vivant.
  const bankRef = Math.max(70, 115 * houseTightness);
  const adjusted = candidates.map((c) => {
    const liability = (payoutByKey.get(c.key) ?? 0) - totalStaked;
    if (liability <= 6) return c.baseProb;
    const shield = Math.max(0.28, Math.exp(-liability / bankRef));
    return c.baseProb * shield;
  });

  const sumW = adjusted.reduce((a, b) => a + b, 0) || 1;
  // Graine HMAC-SHA256 secrète côté serveur : impossible à rétro-concevoir depuis l'extérieur
  const u = createServerRng(
    `pred-resolve-v4|${q.seedValue}|${Math.round(totalStaked * 100)}`
  )();

  let cumul = 0;
  for (let i = 0; i < candidates.length; i++) {
    cumul += adjusted[i] / sumW;
    if (u < cumul) return candidates[i].key;
  }
  return candidates[candidates.length - 1].key;
}

/**
 * Règlement à cotes fixes (non mutualisé), compatible Oui/Non et choix multiples :
 * Chaque ticket gagnant touche exactement son gain garanti `mise × cote`
 * verrouillé au moment de la validation du pari.
 */
export async function settleQuestion(
  questionId: number,
  resolution: string,
  evidence?: string | null
) {
  const nowMs = Date.now();
  // Heure réelle du règlement (tick de traitement), jamais l'horaire
  // prévu `resolvesAt` : l'affichage « Résolu · il y a X » et
  // `settled_at` des tickets reflètent le paiement effectif.
  const resolvedAt = new Date(nowMs);
  const resolvedIso = resolvedAt.toISOString();
  const nowIso = new Date(nowMs).toISOString();

  // Règlement atomique en UNE SEULE requête SQL CTE :
  // clôture la question, règle tous les tickets `pending` et crédite tous les gagnants groupés par `user_id`.
  await db.execute(sql`
    WITH q_upd AS (
      UPDATE "prediction_questions"
      SET
        "status" = 'resolved',
        "resolution" = ${resolution},
        "resolution_evidence" = ${evidence ?? null},
        "resolved_at" = ${resolvedIso}::timestamptz::timestamp
      WHERE "id" = ${questionId}
      RETURNING "id"
    ),
    settled AS (
      UPDATE "prediction_bets" AS pb
      SET
        "status" = CASE WHEN pb."selection" = ${resolution} THEN 'won' ELSE 'lost' END,
        "settled_at" = LEAST(
          ${nowIso}::timestamptz::timestamp,
          GREATEST(
            COALESCE(pb."placed_at" + interval '1 second', ${resolvedIso}::timestamptz::timestamp),
            ${resolvedIso}::timestamptz::timestamp
          )
        )
      WHERE pb."question_id" = ${questionId}
        AND pb."status" = 'pending'
      RETURNING
        pb."user_id",
        CASE
          WHEN pb."selection" = ${resolution}
            THEN pb."potential_win"
          ELSE 0::float8
        END AS payout
    )
    UPDATE "app_user" AS u
    SET "balance" = ROUND((u."balance" + agg.total_payout)::numeric, 6)::float8
    FROM (
      SELECT "user_id", SUM(payout)::float8 AS total_payout
      FROM settled
      WHERE payout > 0
      GROUP BY "user_id"
    ) AS agg
    WHERE u."id" = agg."user_id"
  `);

  invalidateQuestionScheduleCache();
  invalidatePredictionsCatalogCache(true);
  schedulePushNotifications();
  notifyBetsSettledOrMutated();
  await settlePendingCombos();
  invalidateHouseHealthCache();
}

/**
 * Annule une question réelle impossible à résoudre (match annulé/introuvable,
 * source durablement injoignable) : mises remboursées en une seule requête SQL
 * CTE, puis règlement des combinés (jambes de prédiction → `void`).
 */
export async function voidQuestion(questionId: number, evidence?: string | null) {
  const nowIso = new Date().toISOString();
  await db.execute(sql`
    WITH q_upd AS (
      UPDATE "prediction_questions"
      SET
        "status" = 'void',
        "resolution_evidence" = ${evidence ?? null}
      WHERE "id" = ${questionId}
        AND "status" = 'open'
      RETURNING "id"
    ),
    voided AS (
      UPDATE "prediction_bets" AS pb
      SET
        "status" = 'void',
        "settled_at" = ${nowIso}::timestamptz::timestamp
      FROM q_upd
      WHERE pb."question_id" = ${questionId}
        AND pb."status" = 'pending'
      RETURNING pb."user_id", pb."stake"
    )
    UPDATE "app_user" AS u
    SET "balance" = ROUND((u."balance" + agg.refund)::numeric, 6)::float8
    FROM (
      SELECT "user_id", SUM("stake")::float8 AS refund
      FROM voided
      GROUP BY "user_id"
    ) AS agg
    WHERE u."id" = agg."user_id"
  `);

  invalidateQuestionScheduleCache();
  invalidatePredictionsCatalogCache(true);
  schedulePushNotifications();
  notifyBetsSettledOrMutated();
  await settlePendingCombos();
  invalidateHouseHealthCache();
}

/**
 * Réouverture propre d'une question par l'administrateur en 1 seule transaction SQL groupée :
 * - Annule les gains déjà versés sur les tickets « won » (agrégés par joueur)
 * - Remet les tickets « won » et « lost » en « pending »
 * - Repousse l'échéance si elle était déjà dépassée pour éviter une re-clôture immédiate.
 */
export async function reopenSettledQuestion(questionId: number): Promise<boolean> {
  const res = await db.execute(sql`
    WITH q_reopened AS (
      UPDATE "prediction_questions" AS pq
      SET
        "status" = 'open',
        "resolution" = NULL,
        "resolution_evidence" = NULL,
        "resolved_at" = NULL,
        "resolves_at" = CASE
          WHEN pq."resolves_at" <= now() + interval '1 minute'
            THEN now() + interval '24 hours'
          ELSE pq."resolves_at"
        END
      WHERE pq."id" = ${questionId}
      RETURNING pq."id"
    ),
    previous_bets AS MATERIALIZED (
      SELECT pb."id", pb."status", pb."potential_win" FROM "prediction_bets" pb
      JOIN q_reopened ON pb."question_id" = q_reopened."id"
      WHERE pb."status" IN ('won', 'lost') ORDER BY pb."id" FOR UPDATE OF pb
    ),
    reopened_bets AS (
      UPDATE "prediction_bets" AS pb
      SET
        "status" = 'pending',
        "settled_at" = NULL
      FROM previous_bets old
      WHERE pb."id" = old."id"
      RETURNING
        pb."user_id",
        CASE WHEN old."status" = 'won' THEN old."potential_win" ELSE 0::float8 END AS clawback
    ),
    clawed AS (
      UPDATE "app_user" AS u
      SET "balance" = GREATEST(0, u."balance" - agg.total_clawback)
      FROM (
        SELECT "user_id", SUM(clawback)::float8 AS total_clawback
        FROM reopened_bets
        WHERE clawback > 0
        GROUP BY "user_id"
      ) AS agg
      WHERE u."id" = agg."user_id"
      RETURNING u."id"
    )
    SELECT "id" FROM q_reopened
  `);

  invalidateQuestionScheduleCache();
  invalidatePredictionsCatalogCache(true);
  notifyBetsSettledOrMutated();
  invalidateHouseHealthCache();
  return (res.rows?.length ?? 0) > 0;
}

const REAL_SOURCES = new Set(["espn_match", "espn_league_goals", "binance_price"]);

/** Marqueur du nettoyage unique des anciennes questions « tirage » (voir ci-dessous). */
const LEGACY_DRAW_CLEANUP_MARKER = "predictions_legacy_draw_v1";
let legacyDrawCleanupDone = false;

/**
 * Nettoyade UNIQUE (marqueur en base, matrice `admin_settings`) des questions
 * héritées de l'ancien générateur fictif (`source = "draw"`) :
 * - ouvertes : annulées avec remboursement intégral des mises (`voidQuestion`) ;
 * - déjà résolues : réétiquetées `legacy_draw`, ce qui les masque du catalogue
 *   public (les paris et l'historique des joueurs sont inchangés).
 * Ciblée sur les questions existantes au moment du basculement : les questions
 * manuelles créées ensuite par l'admin gardent leur source `draw` et restent
 * visibles/résolues comme avant. Idempotent : un rejeu ne trouve plus rien.
 */
export async function ensureLegacyDrawQuestionsCleared(): Promise<void> {
  if (legacyDrawCleanupDone) return;
  try {
    const check = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM "admin_settings" WHERE "setting_key" = ${LEGACY_DRAW_CLEANUP_MARKER}
      ) AS done
    `);
    if ((check.rows?.[0] as { done?: boolean } | undefined)?.done) {
      legacyDrawCleanupDone = true;
      return;
    }

    const isLegacyDraw = sql`(${predictionQuestions.source} IS NULL OR ${predictionQuestions.source} = 'draw')`;

    const legacyOpens = await db
      .select({ id: predictionQuestions.id })
      .from(predictionQuestions)
      .where(and(eq(predictionQuestions.status, "open"), isLegacyDraw));
    for (const r of legacyOpens) {
      await voidQuestion(
        r.id,
        "Question remplacée par des prédictions réelles — mise remboursée"
      );
    }

    await db
      .update(predictionQuestions)
      .set({ source: "legacy_draw" })
      .where(and(eq(predictionQuestions.status, "resolved"), isLegacyDraw));

    await db
      .insert(adminSettings)
      .values({
        settingKey: LEGACY_DRAW_CLEANUP_MARKER,
        value: { ready: true },
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    legacyDrawCleanupDone = true;
  } catch {
    // Base pas encore alignée (colonnes absentes) ou erreur transitoire :
    // retenté au prochain passage, jamais bloquant pour le reste du flux.
  }
}

/**
 * Délai de grâce (72 h) après l'échéance avant l'annulation avec
 * remboursement d'une question réelle dont la source ne conclut pas.
 * Avant ce délai : la question reste ouverte et est retentée à chaque tick.
 */
const REAL_GRACE_MS = 72 * 3_600_000;

interface RealMatchLite {
  externalId: string | null;
  externalLeague: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  htHomeScore: number | null;
  htAwayScore: number | null;
  realStats: {
    cornersHome: number | null;
    cornersAway: number | null;
    yellowCardsHome: number | null;
    yellowCardsAway: number | null;
    savesHome: number | null;
    savesAway: number | null;
  } | null;
  redHome: number;
  redAway: number;
  events: Array<{ type: string; team: string; minute?: number; player?: string }> | null;
  status: string;
  feedStatusNote: string | null;
  startsAt: Date;
}

/**
 * Fermeture des paris au coup d'envoi : logique pure partagée avec le
 * client (miroir exact), ré-exportée ici pour les routes serveur.
 */
export {
  isBettingClosed,
  isPredictionLive,
  matchKickoffAt,
} from "@/lib/prediction-live";

interface GoalEventLike {
  type: string;
  team: string;
  player?: string;
}

/**
 * Comptage des buts par joueur (noms d'affichage conservés, fusion
 * insensible à la casse) — uniquement si la chronologie des buts est
 * complète et vérifiée par rapport au score officiel. Sinon `null`
 * (marchés joueurs en attente, jamais devinés).
 */
function buildPlayerGoalCounts(
  homeScore: number,
  awayScore: number,
  events: GoalEventLike[] | null | undefined
): Record<string, number> | null {
  const goals = (events ?? []).filter((e) => e.type === "goal");
  if (goals.length !== homeScore + awayScore) return null;
  if (goals.filter((g) => g.team === "home").length !== homeScore) {
    return null;
  }
  const byNorm = new Map<string, { name: string; goals: number }>();
  for (const g of goals) {
    const raw = g.player?.trim();
    if (!raw) return null;
    const key = raw.toLowerCase();
    const cur = byNorm.get(key);
    if (cur) cur.goals++;
    else byNorm.set(key, { name: raw, goals: 1 });
  }
  const counts: Record<string, number> = {};
  for (const v of byNorm.values()) counts[v.name] = v.goals;
  return counts;
}

/** Preuve lisible des marchés statistiques/joueurs (corners, cartons, doublé). */
function settleStatsSuffix(rule: string, extra: EspnMatchExtraData): string {
  if (
    rule === "corners_over" &&
    extra.cornersHome != null &&
    extra.cornersAway != null
  ) {
    return ` (corners ${extra.cornersHome}–${extra.cornersAway})`;
  }
  if (
    rule === "cards_over" &&
    extra.cardsHome != null &&
    extra.cardsAway != null
  ) {
    return ` (cartons ${extra.cardsHome}–${extra.cardsAway})`;
  }
  const named = parsePlayerMarketRule(rule);
  if (named) {
    if (named.base === "gk_saves_over") {
      const saves = named.side === "home" ? extra.savesHome : extra.savesAway;
      return saves != null ? ` (${saves} arrêts de ${named.name})` : "";
    }
    if (
      named.base === "player_anytime" ||
      named.base === "player_brace" ||
      named.base === "player_hattrick"
    ) {
      const goals = playerGoalsInCounts(extra.playerGoalCounts, named.name);
      if (goals != null && goals > 0) {
        return ` · ${named.name} (${goals} but${goals > 1 ? "s" : ""})`;
      }
    }
    return "";
  }
  if (
    (rule === "any_player_brace" || rule === "any_player_hattrick") &&
    extra.playerGoalCounts
  ) {
    const top = Object.entries(extra.playerGoalCounts)
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])[0];
    if (top) return ` · ${top[0]} (${top[1]} buts)`;
  }
  return "";
}

function isExplicitVoidNote(note: string | null | undefined): boolean {
  if (!note) return false;
  const n = note.toUpperCase();
  return (
    n.includes("CANCELLED") ||
    n.includes("CANCELED") ||
    n.includes("VOIDED") ||
    n.includes("ABANDONED")
  );
}

function formatRefPrice(n: number): string {
  return n >= 100
    ? Math.round(n).toLocaleString("fr-FR")
    : String(Number(n.toFixed(4)));
}

type RealResolution =
  | { kind: "settled"; resolution: string; evidence: string }
  | { kind: "void"; evidence: string }
  | { kind: "pending" };

/**
 * Évalue UNE question réelle échue contre sa source d'autorité.
 * - `settled` : issue réelle observée (+ preuve lisible)
 * - `pending` : source pas encore concluante → retentée au tick suivant
 * - `void`    : source définitivement muette (délai de grâce dépassé ou
 *               annulation explicite) → remboursement des mises
 * Une erreur de source ne devient JAMAIS un tirage aléatoire.
 */
async function resolveRealQuestion(
  q: PredictionQuestionRow,
  ctx: {
    matchByRef: Map<string, RealMatchLite>;
    leagueMatches: RealMatchLite[];
    nowMs: number;
  }
): Promise<RealResolution> {
  const graceExceeded = ctx.nowMs > q.resolvesAt.getTime() + REAL_GRACE_MS;

  if (q.source === "binance_price") {
    const symbol = (q.sourceRef ?? "BTCUSDT").toUpperCase();
    const reference = q.referenceValue;
    if (reference == null || !(reference > 0)) {
      return graceExceeded
        ? { kind: "void", evidence: "Prix de référence absent" }
        : { kind: "pending" };
    }
    const observed = await fetchBinanceCloseAt(symbol, q.resolvesAt.getTime());
    if (observed == null) {
      return graceExceeded
        ? { kind: "void", evidence: "Source Binance injoignable à l'échéance" }
        : { kind: "pending" };
    }
    return {
      kind: "settled",
      resolution: evaluatePriceUp(reference, observed),
      evidence: `${symbol} : ${formatRefPrice(reference)} → ${formatRefPrice(observed)} (clôture du ${q.resolvesAt.toISOString()})`,
    };
  }

  if (q.source === "espn_league_goals") {
    const options = q.options ?? [];
    const keys = options.map((o) => o.key);
    const inWindow = ctx.leagueMatches.filter(
      (m) =>
        m.externalLeague != null &&
        keys.includes(m.externalLeague) &&
        m.startsAt.getTime() >= q.createdAt.getTime() &&
        m.startsAt.getTime() <= q.resolvesAt.getTime()
    );
    const blocking = inWindow.some(
      (m) => m.status !== "finished" && !isExplicitVoidNote(m.feedStatusNote)
    );
    if (blocking || inWindow.length === 0) {
      return graceExceeded
        ? { kind: "void", evidence: "Fenêtre de ligues incomplète à l'échéance" }
        : { kind: "pending" };
    }
    const sums = new Map<string, number>();
    for (const m of inWindow) {
      if (
        m.status !== "finished" ||
        m.homeScore == null ||
        m.awayScore == null ||
        !m.externalLeague
      ) {
        continue;
      }
      sums.set(
        m.externalLeague,
        (sums.get(m.externalLeague) ?? 0) + m.homeScore + m.awayScore
      );
    }
    const winner = pickMostGoalsWinner(keys, sums);
    if (!winner) {
      return graceExceeded
        ? { kind: "void", evidence: "Aucun match terminé dans la fenêtre" }
        : { kind: "pending" };
    }
    const labelOf = new Map(options.map((o) => [o.key, o.label]));
    const evidence = keys
      .map((k) => `${labelOf.get(k) ?? k} ${sums.get(k) ?? 0} buts`)
      .join(" · ");
    return { kind: "settled", resolution: winner, evidence };
  }

  // espn_match : score final réel, en base d'abord (0 appel externe ;
  // mi-temps incluse), puis repli résumé ESPN si le match n'y figure pas
  // ou si les données temporelles manquent en base.
  const ref = q.sourceRef ?? "";
  const m = ref ? ctx.matchByRef.get(ref) : undefined;
  if (m?.status === "finished" && m.homeScore != null && m.awayScore != null) {
    const stats = m.realStats;
    const extra: EspnMatchExtraData = {
      htHomeScore: m.htHomeScore,
      htAwayScore: m.htAwayScore,
      cornersHome: stats?.cornersHome ?? null,
      cornersAway: stats?.cornersAway ?? null,
      cardsHome:
        stats?.yellowCardsHome != null
          ? stats.yellowCardsHome + (m.redHome ?? 0)
          : null,
      cardsAway:
        stats?.yellowCardsAway != null
          ? stats.yellowCardsAway + (m.redAway ?? 0)
          : null,
      savesHome: stats?.savesHome ?? null,
      savesAway: stats?.savesAway ?? null,
      playerGoalCounts: buildPlayerGoalCounts(
        m.homeScore,
        m.awayScore,
        m.events
      ),
      line: q.referenceValue,
    };
    const resolution = evaluateEspnMatchOutcome(
      q.rule,
      m.homeScore,
      m.awayScore,
      extra
    );
    if (resolution) {
      const htSuffix =
        (q.rule === "first_half_goal" ||
          q.rule === "second_half_goal" ||
          q.rule === "ht_home_win" ||
          q.rule === "ht_away_win" ||
          q.rule === "ht_draw") &&
        m.htHomeScore != null &&
        m.htAwayScore != null
          ? ` (mi-temps ${m.htHomeScore}–${m.htAwayScore})`
          : "";
      const statsSuffix = settleStatsSuffix(q.rule, extra);
      return {
        kind: "settled",
        resolution,
        evidence: `${m.homeTeam} ${m.homeScore}–${m.awayScore} ${m.awayTeam}${htSuffix}${statsSuffix} (match terminé)`,
      };
    }
    // Marché temporel sans données en base : repli résumé ESPN ci-dessous.
  } else if (m && isExplicitVoidNote(m.feedStatusNote)) {
    return { kind: "void", evidence: `Match annulé (${m.feedStatusNote})` };
  } else if (m) {
    return graceExceeded
      ? { kind: "void", evidence: "Match jamais terminé dans le délai" }
      : { kind: "pending" };
  }
  if (!ref) {
    return graceExceeded
      ? { kind: "void", evidence: "Référence de match absente" }
      : { kind: "pending" };
  }
  const feed = await fetchEspnMatchFinalState(ref, q.sourceLeague).catch(
    () => null
  );
  if (
    feed &&
    feed.status === "finished" &&
    feed.homeScore != null &&
    feed.awayScore != null
  ) {
    const seq = verifiedGoalSequence(feed.homeScore, feed.awayScore, feed.events);
    const firstGoalScorer =
      seq && seq.length > 0
        ? seq[0].side
        : feed.homeScore + feed.awayScore === 0
          ? ("none" as const)
          : null;
    const feedStats = feed.realStats;
    const extra: EspnMatchExtraData = {
      htHomeScore: feed.htHomeScore,
      htAwayScore: feed.htAwayScore,
      firstGoalScorer,
      cornersHome: feedStats?.cornersHome ?? null,
      cornersAway: feedStats?.cornersAway ?? null,
      cardsHome:
        feedStats?.yellowCardsHome != null
          ? feedStats.yellowCardsHome + feed.redHome
          : null,
      cardsAway:
        feedStats?.yellowCardsAway != null
          ? feedStats.yellowCardsAway + feed.redAway
          : null,
      savesHome: feedStats?.savesHome ?? null,
      savesAway: feedStats?.savesAway ?? null,
      playerGoalCounts: buildPlayerGoalCounts(
        feed.homeScore,
        feed.awayScore,
        feed.events
      ),
      line: q.referenceValue,
    };
    const resolution = evaluateEspnMatchOutcome(
      q.rule,
      feed.homeScore,
      feed.awayScore,
      extra
    );
    if (resolution) {
      const htSuffix =
        (q.rule === "first_half_goal" ||
          q.rule === "second_half_goal" ||
          q.rule === "ht_home_win" ||
          q.rule === "ht_away_win" ||
          q.rule === "ht_draw") &&
        feed.htHomeScore != null &&
        feed.htAwayScore != null
          ? ` (mi-temps ${feed.htHomeScore}–${feed.htAwayScore})`
          : "";
      const statsSuffix = settleStatsSuffix(q.rule, extra);
      const firstGoalSuffix =
        (q.rule === "first_goal_home" || q.rule === "first_goal_away") &&
        firstGoalScorer &&
        firstGoalScorer !== "none"
          ? ` · premier but : ${firstGoalScorer === "home" ? feed.homeTeam : feed.awayTeam}`
          : "";
      return {
        kind: "settled",
        resolution,
        evidence: `${feed.homeTeam} ${feed.homeScore}–${feed.awayScore} ${feed.awayTeam}${htSuffix}${statsSuffix}${firstGoalSuffix} (ESPN)`,
      };
    }
    // Données temporelles toujours manquantes : attente, puis annulation
    // remboursée après le délai de grâce (jamais de règlement deviné).
  }
  if (feed?.status === "postponed" && graceExceeded) {
    return { kind: "void", evidence: "Match reporté sans reprogrammation" };
  }
  return graceExceeded
    ? { kind: "void", evidence: "Match introuvable ou non terminé" }
    : { kind: "pending" };
}

/**
 * Règle toutes les questions réelles échues en lots économiques :
 * 1 requête matchs par identifiant externe, 1 requête par fenêtre de ligues,
 * et au plus 1 appel externe par question (Binance ou résumé ESPN en repli).
 */
async function settleRealQuestions(
  realDue: PredictionQuestionRow[],
  nowMs: number
): Promise<void> {
  const matchSelect = {
    externalId: matches.externalId,
    externalLeague: matches.externalLeague,
    homeTeam: matches.homeTeam,
    awayTeam: matches.awayTeam,
    homeScore: matches.homeScore,
    awayScore: matches.awayScore,
    htHomeScore: matches.htHomeScore,
    htAwayScore: matches.htAwayScore,
    realStats: matches.realStats,
    redHome: matches.redHome,
    redAway: matches.redAway,
    events: matches.events,
    status: matches.status,
    feedStatusNote: matches.feedStatusNote,
    startsAt: matches.startsAt,
  };

  const matchRefs = [
    ...new Set(
      realDue
        .filter((q) => q.source === "espn_match")
        .map((q) => q.sourceRef)
        .filter((r): r is string => Boolean(r))
    ),
  ];
  const matchByRef = new Map<string, RealMatchLite>();
  if (matchRefs.length > 0) {
    const rows = await db
      .select(matchSelect)
      .from(matches)
      .where(inArray(matches.externalId, matchRefs));
    for (const r of rows) {
      if (r.externalId) matchByRef.set(r.externalId, r);
    }
  }

  let leagueMatches: RealMatchLite[] = [];
  const leagueQs = realDue.filter((q) => q.source === "espn_league_goals");
  if (leagueQs.length > 0) {
    const slugs = [
      ...new Set(leagueQs.flatMap((q) => (q.options ?? []).map((o) => o.key))),
    ];
    if (slugs.length > 0) {
      const minStart = new Date(
        Math.min(...leagueQs.map((q) => q.createdAt.getTime()))
      );
      const maxEnd = new Date(
        Math.max(...leagueQs.map((q) => q.resolvesAt.getTime()))
      );
      leagueMatches = await db
        .select(matchSelect)
        .from(matches)
        .where(
          and(
            inArray(matches.externalLeague, slugs),
            sql`${matches.startsAt} >= ${minStart.toISOString()}::timestamptz::timestamp`,
            sql`${matches.startsAt} <= ${maxEnd.toISOString()}::timestamptz::timestamp`
          )
        );
    }
  }

  for (const q of realDue) {
    let res: RealResolution;
    try {
      res = await resolveRealQuestion(q, { matchByRef, leagueMatches, nowMs });
    } catch {
      // Source en erreur transitoire : on retentera au tick suivant.
      res = { kind: "pending" };
    }
    if (res.kind === "settled") {
      await settleQuestion(q.id, res.resolution, res.evidence);
    } else if (res.kind === "void") {
      await voidQuestion(q.id, res.evidence);
    }
    // pending : rien à faire — la question reste due et sera retentée.
  }
}

/**
 * Résout les questions échues (resolvesAt dépassé) :
 * - sources réelles (ESPN/Binance) : issue observée sur la source ;
 * - questions manuelles/legacy (`source = "draw"`) : tirage serveur historique.
 */
const TITLE_FORMAT_MARKER = "predictions_title_format_v2";
let titleFormatDone = false;

const OLD_OVER25_TITLE_RE = /^Plus de 2,5 buts dans (.+) \u2013 (.+) \?$/;
const OLD_BTC_TITLE_RE = /^Le Bitcoin clôturera-t-il en hausse sur la fenêtre du .+ \?$/;
const NEW_BTC_TITLE = "Le prix du Bitcoin va-t-il augmenter aujourd'hui ?";

/**
 * Retitrage UNIQUE des questions réelles déjà ouvertes avec l'ancien format :
 * - sport : « Plus de 2,5 buts dans A – B ? » → « A vs B : plus de 2,5 buts ? »
 * - crypto : « Le Bitcoin clôturera-t-il… » → « Le prix du Bitcoin va-t-il… ? »
 * Parsing en JS (aucun regexp SQL) : déterministe quelle que soit la
 * configuration du driver. Marquée en base ; idempotente (motifs stricts).
 */
export async function ensurePredictionTitleFormatV2(): Promise<void> {
  if (titleFormatDone) return;
  try {
    const existing = await db
      .select({ settingKey: adminSettings.settingKey })
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, TITLE_FORMAT_MARKER))
      .limit(1);
    if (existing.length > 0) {
      titleFormatDone = true;
      return;
    }

    const openReal = await db
      .select({
        id: predictionQuestions.id,
        question: predictionQuestions.question,
        source: predictionQuestions.source,
      })
      .from(predictionQuestions)
      .where(
        and(
          eq(predictionQuestions.status, "open"),
          inArray(predictionQuestions.source, ["espn_match", "binance_price"])
        )
      );

    let retitled = 0;
    for (const row of openReal) {
      let next: string | null = null;
      if (row.source === "espn_match") {
        const m = OLD_OVER25_TITLE_RE.exec(row.question);
        if (m) next = `${m[1]} vs ${m[2]} : plus de 2,5 buts ?`;
      } else if (row.source === "binance_price" && OLD_BTC_TITLE_RE.test(row.question)) {
        next = NEW_BTC_TITLE;
      }
      if (next && next !== row.question) {
        await db
          .update(predictionQuestions)
          .set({ question: next })
          .where(eq(predictionQuestions.id, row.id));
        retitled++;
      }
    }

    await db
      .insert(adminSettings)
      .values({
        settingKey: TITLE_FORMAT_MARKER,
        value: { ready: true },
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    titleFormatDone = true;
    if (retitled > 0) invalidatePredictionsCatalogCache(true);
  } catch {
    // Retenté au prochain passage (base pas encore alignée, etc.)
  }
}

const ODDS_REPRICE_MARKER = "predictions_odds_v1";
let oddsRepriceDone = false;

const TEAM_NAMES_FR_MARKER = "predictions_team_names_fr_v1";
let teamNamesFrDone = false;

/**
 * Retitrage UNIQUE des questions sport ouvertes avec les noms bruts
 * du flux ESPN (« Internazionale », « Barcelona »…) : les titres sont
 * reconstruits depuis les équipes du match en base (repli : parsing
 * du titre actuel) via `buildMatchPredictionTitle`, qui applique les
 * noms français d'affichage. Les questions résolues gardent leur
 * intitulé historique. Marquée en base ; idempotente.
 */
export async function ensurePredictionTeamNamesFrV1(): Promise<void> {
  if (teamNamesFrDone) return;
  try {
    const existing = await db
      .select({ settingKey: adminSettings.settingKey })
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, TEAM_NAMES_FR_MARKER))
      .limit(1);
    if (existing.length > 0) {
      teamNamesFrDone = true;
      return;
    }

    const open = await db
      .select({
        id: predictionQuestions.id,
        question: predictionQuestions.question,
        rule: predictionQuestions.rule,
        sourceRef: predictionQuestions.sourceRef,
        referenceValue: predictionQuestions.referenceValue,
      })
      .from(predictionQuestions)
      .where(
        and(
          eq(predictionQuestions.status, "open"),
          eq(predictionQuestions.source, "espn_match")
        )
      );

    const refs = [
      ...new Set(
        open
          .map((q) => q.sourceRef)
          .filter((r): r is string => Boolean(r))
      ),
    ];
    const matchByRef = new Map<
      string,
      { homeTeam: string; awayTeam: string }
    >();
    if (refs.length > 0) {
      const rows = await db
        .select({
          externalId: matches.externalId,
          homeTeam: matches.homeTeam,
          awayTeam: matches.awayTeam,
        })
        .from(matches)
        .where(inArray(matches.externalId, refs));
      for (const r of rows) {
        if (r.externalId) matchByRef.set(r.externalId, r);
      }
    }

    let retitled = 0;
    for (const q of open) {
      const rule = isValidMatchRule(q.rule) ? q.rule : "over25";
      const m = q.sourceRef ? matchByRef.get(q.sourceRef) : undefined;
      const teams =
        m ?? parseTwoTeamPredictionTitle(q.question, rule);
      if (!teams) continue;
      const next = buildMatchPredictionTitle(
        rule,
        teams.homeTeam,
        teams.awayTeam,
        { line: q.referenceValue }
      );
      if (next !== q.question) {
        await db
          .update(predictionQuestions)
          .set({ question: next })
          .where(eq(predictionQuestions.id, q.id));
        retitled++;
      }
    }

    await db
      .insert(adminSettings)
      .values({
        settingKey: TEAM_NAMES_FR_MARKER,
        value: { ready: true },
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    teamNamesFrDone = true;
    if (retitled > 0) invalidatePredictionsCatalogCache(true);
  } catch {
    // Retenté au prochain passage (base pas encore alignée, etc.)
  }
}

function parseTwoTeamPredictionTitle(
  title: string,
  rule: string
): { homeTeam: string; awayTeam: string } | null {
  const vs = /^(.+) vs (.+) : /.exec(title);
  if (vs) return { homeTeam: vs[1], awayTeam: vs[2] };
  const beat = /^(.+) va-t-il battre (.+) \?$/.exec(title);
  if (beat) {
    return rule === "away_win"
      ? { homeTeam: beat[2], awayTeam: beat[1] }
      : { homeTeam: beat[1], awayTeam: beat[2] };
  }
  return null;
}

/**
 * Retarification UNIQUE des questions sport déjà ouvertes avec les
 * anciennes cotes fixes : même algorithme qu'à la création (marché
 * 1XBet direct, sinon modèle Poisson sur les cotes stockées du match,
 * sinon table resserrée). Les paris déjà placés gardent leur cote
 * verrouillée — seuls les paris futurs sont concernés. Marquée en
 * base ; idempotente (les ajustements admin postérieurs restent).
 */
export async function ensurePredictionOddsV3(): Promise<void> {
  if (oddsRepriceDone) return;
  try {
    const existing = await db
      .select({ settingKey: adminSettings.settingKey })
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, ODDS_REPRICE_MARKER))
      .limit(1);
    if (existing.length > 0) {
      oddsRepriceDone = true;
      return;
    }

    const open = await db
      .select({
        id: predictionQuestions.id,
        question: predictionQuestions.question,
        rule: predictionQuestions.rule,
        sourceRef: predictionQuestions.sourceRef,
        resolvesAt: predictionQuestions.resolvesAt,
        oddsYes: predictionQuestions.oddsYes,
        oddsNo: predictionQuestions.oddsNo,
      })
      .from(predictionQuestions)
      .where(
        and(
          eq(predictionQuestions.status, "open"),
          eq(predictionQuestions.source, "espn_match")
        )
      );

    const refs = [
      ...new Set(
        open
          .map((q) => q.sourceRef)
          .filter((r): r is string => Boolean(r))
      ),
    ];
    const matchByRef = new Map<
      string,
      {
        homeTeam: string;
        awayTeam: string;
        startsAt: Date;
        oddsHome: number;
        oddsDraw: number | null;
        oddsAway: number;
      }
    >();
    if (refs.length > 0) {
      const rows = await db
        .select({
          externalId: matches.externalId,
          homeTeam: matches.homeTeam,
          awayTeam: matches.awayTeam,
          startsAt: matches.startsAt,
          oddsHome: matches.oddsHome,
          oddsDraw: matches.oddsDraw,
          oddsAway: matches.oddsAway,
        })
        .from(matches)
        .where(inArray(matches.externalId, refs));
      for (const r of rows) {
        if (r.externalId) matchByRef.set(r.externalId, r);
      }
    }

    let changed = 0;
    for (const q of open) {
      const rule = isValidMatchRule(q.rule) ? q.rule : "over25";
      const m = q.sourceRef ? matchByRef.get(q.sourceRef) : undefined;
      let homeTeam = "";
      let awayTeam = "";
      // Créées automatiquement, les questions résolvent à coup d'envoi + 3,5 h.
      let startsAt = new Date(q.resolvesAt.getTime() - 3.5 * 3_600_000);
      let oddsHome: number | null = null;
      let oddsDraw: number | null = null;
      let oddsAway: number | null = null;
      if (m) {
        homeTeam = m.homeTeam;
        awayTeam = m.awayTeam;
        startsAt = m.startsAt;
        oddsHome = m.oddsHome;
        oddsDraw = m.oddsDraw;
        oddsAway = m.oddsAway;
      } else {
        const parsed = parseTwoTeamPredictionTitle(q.question, rule);
        if (parsed) {
          homeTeam = parsed.homeTeam;
          awayTeam = parsed.awayTeam;
        }
      }
      const odds = await computeEspnQuestionOdds(
        { rule, homeTeam, awayTeam, startsAt, oddsHome, oddsDraw, oddsAway },
        {}
      );
      if (odds.yes !== q.oddsYes || odds.no !== q.oddsNo) {
        await db
          .update(predictionQuestions)
          .set({
            oddsYes: odds.yes,
            oddsNo: odds.no,
            ...(odds.line != null ? { referenceValue: odds.line } : {}),
          })
          .where(
            and(
              eq(predictionQuestions.id, q.id),
              eq(predictionQuestions.status, "open")
            )
          );
        changed++;
      }
    }

    await db
      .insert(adminSettings)
      .values({
        settingKey: ODDS_REPRICE_MARKER,
        value: { ready: true },
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    oddsRepriceDone = true;
    if (changed > 0) invalidatePredictionsCatalogCache(true);
  } catch {
    // Retenté au prochain passage (base pas encore alignée, etc.)
  }
}

export async function settleResolvedQuestions() {
  await ensureLegacyDrawQuestionsCleared();
  await ensurePredictionTitleFormatV2();
  await ensurePredictionTeamNamesFrV1();
  await ensurePredictionOddsV3();
  if (!(await isAnyQuestionDueNow())) {
    return;
  }

  const due = await db
    .select()
    .from(predictionQuestions)
    .where(
      and(
        eq(predictionQuestions.status, "open"),
        sql`${predictionQuestions.resolvesAt} <= now()`
      )
    );

  if (due.length === 0) return;

  const drawDue = due.filter((q) => !q.source || !REAL_SOURCES.has(q.source));
  const realDue = due.filter((q) => q.source && REAL_SOURCES.has(q.source));

  if (drawDue.length > 0) {
    const dueIds = drawDue.map((q) => q.id);
    const dueSet = new Set(dueIds);
    const [allPending, pendingCombos, health] = await Promise.all([
      db
        .select({
          questionId: predictionBets.questionId,
          selection: predictionBets.selection,
          stake: predictionBets.stake,
          odds: predictionBets.odds,
        })
        .from(predictionBets)
        .where(
          and(
            inArray(predictionBets.questionId, dueIds),
            eq(predictionBets.status, "pending")
          )
        ),
      db
        .select({
          stake: comboBets.stake,
          baseOdds: comboBets.baseOdds,
          legs: comboBets.legs,
        })
        .from(comboBets)
        .where(eq(comboBets.status, "pending")),
      getGlobalHouseHealth(),
    ]);

    const byQ = new Map<number, Array<{ selection: string; stake: number; odds: number }>>();
    for (const b of allPending) {
      const list = byQ.get(b.questionId) ?? [];
      list.push(b);
      byQ.set(b.questionId, list);
    }
    for (const cb of pendingCombos) {
      for (const leg of cb.legs ?? []) {
        if (leg.kind !== "prediction" || !leg.questionId || leg.status !== "pending") continue;
        if (!dueSet.has(leg.questionId)) continue;
        const list = byQ.get(leg.questionId) ?? [];
        const effOdds = Math.min(20, leg.odds * Math.pow(Math.max(1, cb.baseOdds / Math.max(1.01, leg.odds)), 0.3));
        list.push({ selection: leg.selection, stake: cb.stake, odds: effOdds });
        byQ.set(leg.questionId, list);
      }
    }

    for (const q of drawDue) {
      const resolution = resolveQuestion(q, byQ.get(q.id) ?? [], health.tightness);
      await settleQuestion(q.id, resolution);
    }
  }

  if (realDue.length > 0) {
    await settleRealQuestions(realDue, Date.now());
  }
}

const MIN_OPEN_PREDICTIONS = 24;
const GEN_MAX_PER_RUN = 12;
const GEN_FIXTURE_HORIZON_MS = 48 * 3_600_000;
const DISCOVERY_THROTTLE_KEY = "prediction_discovery_last_at";
const DISCOVERY_THROTTLE_MS = 6 * 3_600_000;

const LEAGUE_GOALS_OPTIONS: Array<{ slug: string; label: string; odds: number }> = [
  { slug: "eng.1", label: "Premier League", odds: 2.65 },
  { slug: "ger.1", label: "Bundesliga", odds: 2.9 },
  { slug: "esp.1", label: "LaLiga", odds: 4.1 },
  { slug: "fra.1", label: "Ligue 1", odds: 4.8 },
];

const DISCOVERY_SLUG_ORDER = ["eng.1", "esp.1", "ger.1", "fra.1"] as const;

function nextUtcMidnightMs(fromMs: number): number {
  const d = new Date(fromMs);
  d.setUTCHours(24, 0, 0, 0);
  return d.getTime();
}

function fmtDayLabel(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

interface UpcomingFixtureLite {
  /** Source de la ligne match : jamais "virtual" (voir isRealEspnFixtureRef). */
  source: string;
  externalId: string;
  externalLeague: string | null;
  homeTeam: string;
  awayTeam: string;
  startsAt: Date;
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
}

/** Fixtures réelles déjà synchronisées/importées en base (0 appel externe). */
async function listUpcomingDbFixtures(nowMs: number): Promise<UpcomingFixtureLite[]> {
  const rows = await db
    .select({
      source: matches.source,
      externalId: matches.externalId,
      externalLeague: matches.externalLeague,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      startsAt: matches.startsAt,
      oddsHome: matches.oddsHome,
      oddsDraw: matches.oddsDraw,
      oddsAway: matches.oddsAway,
    })
    .from(matches)
    .where(
      and(
        sql`${matches.externalId} IS NOT NULL`,
        // Jamais les matchs du moteur virtuel/scriptés : seuls les
        // matchs réels suivis (source != "virtual") portent des questions.
        sql`${matches.source} <> 'virtual'`,
        eq(matches.status, "upcoming"),
        sql`${matches.startsAt} > ${new Date(nowMs).toISOString()}::timestamptz::timestamp`,
        sql`${matches.startsAt} <= ${new Date(nowMs + GEN_FIXTURE_HORIZON_MS).toISOString()}::timestamptz::timestamp`
      )
    )
    .orderBy(asc(matches.startsAt))
    .limit(80);
  return rows.filter((r): r is UpcomingFixtureLite =>
    isRealEspnFixtureRef(r)
  );
}

async function linkedOpenMatchRefs(): Promise<Set<string>> {
  const rows = await db
    .select({ ref: predictionQuestions.sourceRef })
    .from(predictionQuestions)
    .where(
      and(
        eq(predictionQuestions.source, "espn_match"),
        eq(predictionQuestions.status, "open"),
        sql`${predictionQuestions.sourceRef} IS NOT NULL`
      )
    );
  return new Set(rows.map((r) => r.ref).filter((r): r is string => Boolean(r)));
}

/** Intitulé clair et court d'une question liée à un match réel. */
/** Règles « match réel » importables (admin) et générées automatiquement. */
export const PREDICTION_MATCH_RULES = [
  "over25",
  "home_win",
  "away_win",
  "btts",
  "over35",
  "draw",
  "over45",
  "win2_home",
  "win2_away",
  "any_team_2",
  "home_clean_sheet",
  "away_clean_sheet",
  "first_half_goal",
  "second_half_goal",
  "first_goal_home",
  "first_goal_away",
  "result_btts_home",
  "result_btts_away",
  "result_btts_draw",
  "ht_home_win",
  "ht_away_win",
  "ht_draw",
  "corners_over",
  "cards_over",
  "any_player_brace",
  "any_player_hattrick",
  "any_two_scorers",
] as const;
export type PredictionMatchRule = (typeof PREDICTION_MATCH_RULES)[number];

/**
 * Règle acceptée : règle fixe du catalogue, ou règle nommée joueur/gardien
 * `<base>:<home|away>:<nom>` (parsée et bornée par `parsePlayerMarketRule`).
 */
export function isValidMatchRule(rule: unknown): rule is string {
  if (typeof rule !== "string" || !rule) return false;
  return (
    (PREDICTION_MATCH_RULES as readonly string[]).includes(rule) ||
    parsePlayerMarketRule(rule) != null
  );
}

/** Cotes fixes par défaut selon la règle (bookmaker à cote fixe). */
/**
 * Table fixe de SECOURS, utilisée uniquement quand les cotes 1X2 du match
 * sont inexploitables (tarification dynamique par défaut — voir
 * `prediction-odds.ts`). Valeurs resserrées : la maison ne sert plus de
 * cotes « généreuses » par défaut.
 */
const MATCH_RULE_ODDS: Record<string, { yes: number; no: number }> = {
  over25: { yes: 1.72, no: 1.81 },
  btts: { yes: 1.72, no: 1.81 },
  home_win: { yes: 1.77, no: 1.77 },
  away_win: { yes: 1.77, no: 1.77 },
  over35: { yes: 2.14, no: 1.53 },
  draw: { yes: 2.98, no: 1.3 },
  over45: { yes: 3.35, no: 1.23 },
  win2_home: { yes: 2.42, no: 1.44 },
  win2_away: { yes: 2.42, no: 1.44 },
  any_team_2: { yes: 1.21, no: 2.79 },
  home_clean_sheet: { yes: 2.14, no: 1.51 },
  away_clean_sheet: { yes: 2.14, no: 1.51 },
  first_half_goal: { yes: 1.44, no: 2.28 },
  second_half_goal: { yes: 1.32, no: 2.7 },
  first_goal_home: { yes: 1.86, no: 1.72 },
  first_goal_away: { yes: 1.86, no: 1.72 },
  corners_over: { yes: 1.65, no: 1.95 },
  cards_over: { yes: 1.5, no: 2.3 },
  result_btts_home: { yes: 1.95, no: 1.75 },
  result_btts_away: { yes: 2.05, no: 1.68 },
  result_btts_draw: { yes: 5.2, no: 1.24 },
  ht_home_win: { yes: 1.77, no: 1.77 },
  ht_away_win: { yes: 1.77, no: 1.77 },
  ht_draw: { yes: 2.88, no: 1.26 },
  any_player_brace: { yes: 4.2, no: 1.28 },
  any_player_hattrick: { yes: 9.5, no: 1.1 },
  any_two_scorers: { yes: 1.65, no: 1.9 },
  // Bases des marchés nommés (<base>:<côté>:<joueur>) — repli par préfixe.
  player_anytime: { yes: 2.1, no: 1.65 },
  player_brace: { yes: 5.2, no: 1.2 },
  player_hattrick: { yes: 15, no: 1.06 },
  gk_clean_sheet: { yes: 2.3, no: 1.55 },
  gk_saves_over: { yes: 1.8, no: 1.9 },
};

function frLine(line: number): string {
  return String(line).replace(".", ",");
}

export function buildMatchPredictionTitle(
  rule: string,
  homeTeam: string,
  awayTeam: string,
  opts?: { line?: number | null }
): string {
  const named = parsePlayerMarketRule(rule);
  if (named) {
    switch (named.base) {
      case "player_anytime":
        return `${named.name} va-t-il marquer au moins un but ?`;
      case "player_brace":
        return `${named.name} va-t-il marquer au moins 2 buts ?`;
      case "player_hattrick":
        return `${named.name} va-t-il inscrire un triplé ?`;
      case "gk_clean_sheet":
        return `${named.name} va-t-il garder ses cages inviolées ?`;
      case "gk_saves_over":
        return `${named.name} va-t-il faire plus de ${frLine(opts?.line ?? 3.5)} arrêts ?`;
    }
  }
  // Affichage uniquement : noms français (les noms internes ESPN
  // restent utilisés pour les correspondances bookmaker/statistiques).
  homeTeam = frenchTeamName(homeTeam);
  awayTeam = frenchTeamName(awayTeam);
  switch (rule) {
    case "home_win":
      return `${homeTeam} va-t-il battre ${awayTeam} ?`;
    case "away_win":
      return `${awayTeam} va-t-il battre ${homeTeam} ?`;
    case "btts":
      return `${homeTeam} vs ${awayTeam} : les deux équipes vont-elles marquer ?`;
    case "draw":
      return `${homeTeam} vs ${awayTeam} : le match va-t-il se terminer par un nul ?`;
    case "over35":
      return `${homeTeam} vs ${awayTeam} : plus de 3,5 buts ?`;
    case "win2_home":
      return `${homeTeam} va-t-il gagner par au moins 2 buts d'écart ?`;
    case "win2_away":
      return `${awayTeam} va-t-il gagner par au moins 2 buts d'écart ?`;
    case "any_team_2":
      return `${homeTeam} vs ${awayTeam} : une équipe va-t-elle marquer au moins 2 buts ?`;
    case "home_clean_sheet":
      return `${homeTeam} va-t-il garder ses cages inviolées ?`;
    case "away_clean_sheet":
      return `${awayTeam} va-t-il garder ses cages inviolées ?`;
    case "first_half_goal":
      return `${homeTeam} vs ${awayTeam} : un but en première mi-temps ?`;
    case "second_half_goal":
      return `${homeTeam} vs ${awayTeam} : un but en deuxième période ?`;
    case "first_goal_home":
      return `${homeTeam} va-t-il marquer le premier but ?`;
    case "first_goal_away":
      return `${awayTeam} va-t-il marquer le premier but ?`;
    case "over45":
      return `${homeTeam} vs ${awayTeam} : plus de 4,5 buts ?`;
    case "result_btts_home":
      return `${homeTeam} va-t-il gagner alors que les deux équipes auront marqué ?`;
    case "result_btts_away":
      return `${awayTeam} va-t-il gagner alors que les deux équipes auront marqué ?`;
    case "result_btts_draw":
      return `${homeTeam} vs ${awayTeam} : match nul avec des buts des deux côtés ?`;
    case "ht_home_win":
      return `${homeTeam} va-t-il mener à la mi-temps ?`;
    case "ht_away_win":
      return `${awayTeam} va-t-il mener à la mi-temps ?`;
    case "ht_draw":
      return `${homeTeam} vs ${awayTeam} : égalité à la mi-temps ?`;
    case "corners_over":
      return `${homeTeam} vs ${awayTeam} : plus de ${frLine(opts?.line ?? 9.5)} corners dans le match ?`;
    case "cards_over":
      return `${homeTeam} vs ${awayTeam} : plus de ${frLine(opts?.line ?? 3.5)} cartons (jaunes et rouges) ?`;
    case "any_player_brace":
      return `${homeTeam} vs ${awayTeam} : un joueur va-t-il marquer au moins 2 buts ?`;
    case "any_player_hattrick":
      return `${homeTeam} vs ${awayTeam} : un joueur va-t-il inscrire un triplé ?`;
    case "any_two_scorers":
      return `${homeTeam} vs ${awayTeam} : au moins deux joueurs différents vont-ils marquer ?`;
    default:
      return `${homeTeam} vs ${awayTeam} : plus de 2,5 buts ?`;
  }
}

/**
 * Cotes Oui/Non d'une question « match réel » : marché bookmaker direct
 * (1XBet) prioritaire, sinon modèle de Poisson sur les cotes 1X2 du
 * match, sinon table fixe de secours. Partagé par la création et par la
 * retarification des questions existantes.
 */
async function computeEspnQuestionOdds(
  input: {
    rule: string;
    homeTeam: string;
    awayTeam: string;
    startsAt: Date;
    oddsHome?: number | null;
    oddsDraw?: number | null;
    oddsAway?: number | null;
  },
  opts?: { fetchLines?: boolean }
): Promise<{ yes: number; no: number; line: number | null }> {
  const rule = input.rule;
  // Ligne par défaut des marchés totaux statistiques ; le bookmaker peut
  // imposer sa ligne centrale (voir ci-dessous), toujours reflétée dans
  // le titre et `referenceValue`.
  let line: number | null =
    rule === "corners_over"
      ? 9.5
      : rule === "cards_over" || rule.startsWith("gk_saves_over:")
        ? 3.5
        : null;
  const fallbackOdds =
    MATCH_RULE_ODDS[rule] ??
    MATCH_RULE_ODDS[rule.split(":")[0]] ?? { yes: 1.72, no: 1.81 };
  const pricing =
    input.oddsHome != null && input.oddsAway != null
      ? fitMatchPricing({
          oddsHome: input.oddsHome,
          oddsDraw: input.oddsDraw ?? null,
          oddsAway: input.oddsAway,
        })
      : null;
  let odds = priceRuleOdds(rule, pricing, fallbackOdds, line);
  // Marchés cotés directement par le bookmaker de référence (1XBet,
  // catalogue déjà rafraîchi par les synchronisations) : prioritaires
  // sur le modèle de Poisson quand ils existent pour cette règle.
  try {
    const quote = getPreMatchQuote(
      input.homeTeam,
      input.awayTeam,
      input.startsAt
    );
    if (quote) {
      let lines = getGameLines(quote.gameId);
      const needsLines =
        rule === "btts" ||
        rule === "first_half_goal" ||
        rule === "second_half_goal" ||
        rule === "corners_over" ||
        rule === "cards_over" ||
        rule === "result_btts_home" ||
        rule === "result_btts_away" ||
        rule === "result_btts_draw" ||
        rule === "ht_home_win" ||
        rule === "ht_away_win" ||
        rule === "ht_draw";
      // Lignes détaillées (BTTS, mi-temps…) : téléchargement uniquement
      // sur demande explicite (import admin interactif), jamais dans le
      // tick automatique — les lignes déjà en cache restent utilisées.
      if (!lines && needsLines && opts?.fetchLines) {
        await ensureGameLinesForMatch(
          input.homeTeam,
          input.awayTeam,
          2500,
          {
            status: "upcoming",
            homeScore: null,
            awayScore: null,
            startsAt: input.startsAt,
          }
        );
        lines = getGameLines(quote.gameId);
      }
      if (rule === "corners_over" || rule === "cards_over") {
        const kind = rule === "corners_over" ? "corners" : "cards";
        const sub = lines?.subGames.find((s) => s.kind === kind);
        const central = sub ? pickCentralTotalLine(sub.totals) : null;
        if (central) {
          line = central.line;
          odds =
            priceDirectOdds(rule, quote, lines, line) ??
            priceRuleOdds(rule, pricing, fallbackOdds, line);
        }
      } else {
        const direct = priceDirectOdds(rule, quote, lines);
        if (direct) odds = direct;
      }
    }
  } catch {
    // Bookmaker indisponible : prix du modèle / table de secours conservé.
  }
  return { ...odds, line };
}

/**
 * Crée la question « prédiction » liée à un match réel (génération automatique
 * ET import admin). Dédupliquée par (référence match, règle) parmi les
 * questions ouvertes, sauf si l'appelant a déjà dédupliqué (`skipDedup`).
 */
export async function createEspnMatchPredictionQuestion(
  input: {
    externalId: string;
    externalLeague: string | null;
    homeTeam: string;
    awayTeam: string;
    startsAt: Date;
    rule?: string;
    /** Cotes 1X2 du match (base ou découverte) : tarification dynamique. */
    oddsHome?: number | null;
    oddsDraw?: number | null;
    oddsAway?: number | null;
  },
  opts?: { skipDedup?: boolean; fetchLines?: boolean }
): Promise<{ created: boolean; id?: number }> {
  // Rien sur les matchs virtuels/scriptés : une question de match exige
  // une référence ESPN réelle (les virtuels n'en ont pas).
  if (!isRealEspnFixtureRef({ externalId: input.externalId })) {
    return { created: false };
  }
  const rule =
    input.rule && isValidMatchRule(input.rule) ? input.rule : "over25";
  const odds = await computeEspnQuestionOdds(
    {
      rule,
      homeTeam: input.homeTeam,
      awayTeam: input.awayTeam,
      startsAt: input.startsAt,
      oddsHome: input.oddsHome,
      oddsDraw: input.oddsDraw,
      oddsAway: input.oddsAway,
    },
    { fetchLines: opts?.fetchLines }
  );
  if (!opts?.skipDedup) {
    const [existing] = await db
      .select({ id: predictionQuestions.id })
      .from(predictionQuestions)
      .where(
        and(
          eq(predictionQuestions.source, "espn_match"),
          eq(predictionQuestions.sourceRef, input.externalId),
          eq(predictionQuestions.rule, rule),
          eq(predictionQuestions.status, "open")
        )
      )
      .limit(1);
    if (existing) return { created: false, id: existing.id };
  }
  const [row] = await db
    .insert(predictionQuestions)
    .values({
      question: buildMatchPredictionTitle(rule, input.homeTeam, input.awayTeam, {
        line: odds.line,
      }),
      category: "Sport",
      status: "open",
      seedValue: 0,
      oddsYes: odds.yes,
      oddsNo: odds.no,
      options: null,
      source: "espn_match",
      sourceRef: input.externalId,
      sourceLeague: input.externalLeague,
      rule,
      referenceValue: odds.line,
      volume: 0,
      yesCount: 0,
      noCount: 0,
      resolvesAt: new Date(input.startsAt.getTime() + 3.5 * 3_600_000),
    })
    .returning({ id: predictionQuestions.id });
  invalidateQuestionScheduleCache();
  invalidatePredictionsCatalogCache();
  return { created: true, id: row?.id };
}

/**
 * Rotation des types de questions en génération automatique : le vivier
 * ne doit pas être composé que de « plus de 2,5 buts ». Une question par
 * match (déduplication par référence en amont), la règle tourne d'une
 * création à l'autre. Pondérée « over25 » (la plus lisible).
 */
const GEN_RULE_CYCLE: string[] = [
  "over25",
  "btts",
  "first_goal_home",
  "corners_over",
  "home_win",
  "result_btts_home",
  "over45",
  "any_player_brace",
  "win2_home",
  "first_half_goal",
  "away_win",
  "ht_home_win",
  "over35",
  "any_two_scorers",
  "draw",
  "over25",
  "home_clean_sheet",
  "cards_over",
  "star_anytime_home",
  "second_half_goal",
  "first_goal_away",
  "star_brace_away",
  "star_gk_home",
  "star_gk_saves_away",
  "star_anytime_away",
];
let genRuleCursor = 0;

/**
 * Stars curatées des grands clubs des ligues suivies (buteur vedette et
 * gardien n°1), pour les marchés nommés de la génération automatique.
 * Correspondance par fragment de nom d'équipe normalisé ; une équipe
 * absente de la table retombe sur le marché générique équivalent.
 * L'admin peut créer n'importe quel marché nommé via l'import (nom libre).
 */
const STAR_SCORERS: Array<{ club: string; player: string }> = [
  { club: "real madrid", player: "Kylian Mbappé" },
  { club: "fc barcelone", player: "Lamine Yamal" },
  { club: "barcelone", player: "Lamine Yamal" },
  { club: "barca", player: "Lamine Yamal" },
  { club: "manchester city", player: "Erling Haaland" },
  { club: "liverpool", player: "Mohamed Salah" },
  { club: "arsenal", player: "Bukayo Saka" },
  { club: "chelsea", player: "Cole Palmer" },
  { club: "bayern", player: "Harry Kane" },
  { club: "dortmund", player: "Serhou Guirassy" },
  { club: "leverkusen", player: "Patrik Schick" },
  { club: "inter milan", player: "Lautaro Martínez" },
  { club: "inter", player: "Lautaro Martínez" },
  { club: "ac milan", player: "Rafael Leão" },
  { club: "milan", player: "Rafael Leão" },
  { club: "naples", player: "Romelu Lukaku" },
  { club: "atletico", player: "Julián Álvarez" },
  { club: "paris", player: "Ousmane Dembélé" },
  { club: "marseille", player: "Mason Greenwood" },
  { club: "lille", player: "Olivier Giroud" },
];

const STAR_GOALKEEPERS: Array<{ club: string; player: string }> = [
  { club: "real madrid", player: "Thibaut Courtois" },
  { club: "manchester city", player: "Gianluigi Donnarumma" },
  { club: "liverpool", player: "Alisson Becker" },
  { club: "arsenal", player: "David Raya" },
  { club: "bayern", player: "Manuel Neuer" },
  { club: "dortmund", player: "Gregor Kobel" },
  { club: "inter", player: "Yann Sommer" },
  { club: "ac milan", player: "Mike Maignan" },
  { club: "milan", player: "Mike Maignan" },
  { club: "naples", player: "Alex Meret" },
  { club: "paris", player: "Lucas Chevalier" },
  { club: "atletico", player: "Jan Oblak" },
];

function normalizeClubName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function pickStar(
  table: Array<{ club: string; player: string }>,
  team: string
): string | null {
  const t = normalizeClubName(team);
  const hit = table.find((e) => t.includes(e.club));
  return hit ? hit.player : null;
}

/** Marchés nommés du cycle : pseudo-règles résolues en joueur nommé ou repli générique. */
function resolveGeneratedRule(cycleRule: string, f: UpcomingFixtureLite): string {
  const scorerHome = pickStar(STAR_SCORERS, f.homeTeam);
  const scorerAway = pickStar(STAR_SCORERS, f.awayTeam);
  const gkHome = pickStar(STAR_GOALKEEPERS, f.homeTeam);
  const gkAway = pickStar(STAR_GOALKEEPERS, f.awayTeam);
  switch (cycleRule) {
    case "star_anytime_home":
      return scorerHome ? `player_anytime:home:${scorerHome}` : "any_two_scorers";
    case "star_brace_away":
      return scorerAway ? `player_brace:away:${scorerAway}` : "any_player_brace";
    case "star_anytime_away":
      return scorerAway ? `player_anytime:away:${scorerAway}` : "any_two_scorers";
    case "star_gk_home":
      return gkHome ? `gk_clean_sheet:home:${gkHome}` : "home_clean_sheet";
    case "star_gk_saves_away":
      return gkAway ? `gk_saves_over:away:${gkAway}` : "away_clean_sheet";
    default:
      return cycleRule;
  }
}

async function insertGeneratedQuestion(f: UpcomingFixtureLite): Promise<void> {
  const cycleRule = GEN_RULE_CYCLE[genRuleCursor % GEN_RULE_CYCLE.length];
  genRuleCursor++;
  const rule = resolveGeneratedRule(cycleRule, f);
  await createEspnMatchPredictionQuestion({ ...f, rule }, { skipDedup: true });
}

/**
 * Fenêtre crypto quotidienne : référence = prix Binance au moment de la
 * création, échéance = minuit UTC. 1 appel Binance par jour au maximum.
 */
async function ensureDailyBtcQuestion(nowMs: number): Promise<boolean> {
  const windowEndMs = nextUtcMidnightMs(nowMs);
  if (windowEndMs - nowMs < 15 * 60_000) return false;
  const [existing] = await db
    .select({ id: predictionQuestions.id })
    .from(predictionQuestions)
    .where(
      and(
        eq(predictionQuestions.source, "binance_price"),
        eq(predictionQuestions.sourceRef, "BTCUSDT"),
        eq(predictionQuestions.status, "open"),
        sql`${predictionQuestions.resolvesAt} = ${new Date(windowEndMs).toISOString()}::timestamptz::timestamp`
      )
    )
    .limit(1);
  if (existing) return false;
  const price = await fetchBinancePrice("BTCUSDT");
  if (price == null) return false;
  await db.insert(predictionQuestions).values({
    question: `Le prix du Bitcoin va-t-il augmenter aujourd'hui ?`,
    category: "Crypto",
    status: "open",
    seedValue: 0,
    oddsYes: 1.86,
    oddsNo: 1.96,
    options: null,
    source: "binance_price",
    sourceRef: "BTCUSDT",
    sourceLeague: null,
    rule: "price_up",
    referenceValue: price,
    volume: 0,
    yesCount: 0,
    noCount: 0,
    resolvesAt: new Date(windowEndMs),
  });
  return true;
}

/**
 * Question multi « ligue la plus prolifique » — créée uniquement quand la
 * base contient assez de fixtures réelles (≥ 3 ligues, ≥ 2 matchs chacune)
 * sur la fenêtre des 48 h, ce qui garantit une résolution en base sans
 * aucun appel externe supplémentaire.
 */
async function maybeCreateLeagueGoalsQuestion(
  fixtures: UpcomingFixtureLite[],
  nowMs: number
): Promise<boolean> {
  const countBySlug = new Map<string, number>();
  for (const f of fixtures) {
    if (f.externalLeague) {
      countBySlug.set(f.externalLeague, (countBySlug.get(f.externalLeague) ?? 0) + 1);
    }
  }
  const eligible = LEAGUE_GOALS_OPTIONS.filter(
    (o) => (countBySlug.get(o.slug) ?? 0) >= 2
  );
  if (eligible.length < 3) return false;
  const [existing] = await db
    .select({ id: predictionQuestions.id })
    .from(predictionQuestions)
    .where(
      and(
        eq(predictionQuestions.source, "espn_league_goals"),
        eq(predictionQuestions.status, "open"),
        sql`${predictionQuestions.resolvesAt} > ${new Date(nowMs).toISOString()}::timestamptz::timestamp`
      )
    )
    .limit(1);
  if (existing) return false;
  await db.insert(predictionQuestions).values({
    question: `Quelle ligue marquera le plus de buts dans les 2 prochains jours ?`,
    category: "Sport",
    status: "open",
    seedValue: 0,
    oddsYes: 2.0,
    oddsNo: 2.0,
    options: eligible.map((o) => ({ key: o.slug, label: o.label, odds: o.odds })),
    source: "espn_league_goals",
    sourceRef: null,
    sourceLeague: null,
    rule: "most_goals",
    referenceValue: null,
    volume: 0,
    yesCount: 0,
    noCount: 0,
    resolvesAt: new Date(nowMs + GEN_FIXTURE_HORIZON_MS),
  });
  return true;
}

/**
 * Garde-fou de quota : la découverte ESPN (repli quand la base n'a aucune
 * fixture) est tentée au plus une fois toutes les 6 h, horodatée en base
 * (les instances serverless sans mémoire partagée restent bornées).
 */
async function discoveryThrottleAllows(nowMs: number): Promise<boolean> {
  try {
    const [row] = await db
      .select({ value: adminSettings.value })
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, DISCOVERY_THROTTLE_KEY))
      .limit(1);
    const ts = Number((row?.value as { ts?: unknown } | undefined)?.ts ?? 0);
    return !Number.isFinite(ts) || ts <= 0 || nowMs - ts >= DISCOVERY_THROTTLE_MS;
  } catch {
    return false;
  }
}

async function markDiscoveryAttempt(nowMs: number): Promise<void> {
  try {
    await db
      .insert(adminSettings)
      .values({
        settingKey: DISCOVERY_THROTTLE_KEY,
        value: { ts: nowMs },
        updatedAt: new Date(nowMs),
      })
      .onConflictDoUpdate({
        target: adminSettings.settingKey,
        set: { value: { ts: nowMs }, updatedAt: new Date(nowMs) },
      });
  } catch {
    /* throttle best-effort : un échec d'écriture ne doit pas bloquer la génération */
  }
}

/**
 * Repli de génération : découverte des fixtures ESPN des 4 ligues majeures
 * sur 2 jours. N'est appelé que si la base n'a aucune fixture à venir —
 * les questions créées sont ensuite résolues via le résumé ESPN direct.
 */
async function createSportQuestionsFromDiscovery(
  needed: number,
  nowMs: number
): Promise<number> {
  if (needed <= 0) return 0;
  if (!(await discoveryThrottleAllows(nowMs))) return 0;
  await markDiscoveryAttempt(nowMs);
  const linked = await linkedOpenMatchRefs();
  const horizon = nowMs + GEN_FIXTURE_HORIZON_MS;
  const perSlug = await Promise.all(
    DISCOVERY_SLUG_ORDER.map(async (slug) => {
      try {
        return await discoverUpcomingRealMatches(slug, 2);
      } catch {
        return null;
      }
    })
  );
  let created = 0;
  for (const res of perSlug) {
    if (!res || !res.reachable) continue;
    for (const f of res.fixtures) {
      if (created >= needed) break;
      if (f.status !== "upcoming" || linked.has(f.externalId)) continue;
      const startsAt = new Date(f.startsAt);
      const t = startsAt.getTime();
      if (!(t > nowMs && t <= horizon)) continue;
      linked.add(f.externalId);
      await insertGeneratedQuestion({
        // Découverte ESPN : matchs réels par construction.
        source: "manual",
        externalId: f.externalId,
        externalLeague: f.externalLeague,
        homeTeam: f.homeTeam,
        awayTeam: f.awayTeam,
        startsAt,
        oddsHome: f.oddsHome,
        oddsDraw: f.oddsDraw,
        oddsAway: f.oddsAway,
      });
      created++;
    }
    if (created >= needed) break;
  }
  return created;
}

/**
 * Maintient un vivier de questions RÉELLES ouvertes même si personne ne
 * visite le site : fenêtre BTC quotidienne + fixtures ESPN à venir
 * (base d'abord, découverte throttlée ensuite). Aucune question fictive
 * n'est plus générée ; les questions manuelles admin gardent le tirage.
 */
export async function ensureOpenPredictions(now = Date.now()): Promise<void> {
  await ensurePredictionTitleFormatV2();
  await ensurePredictionTeamNamesFrV1();
  await ensurePredictionOddsV3();
  const [{ openCount }] = await db
    .select({ openCount: sql<number>`count(*)::int` })
    .from(predictionQuestions)
    .where(
      and(
        eq(predictionQuestions.status, "open"),
        sql`${predictionQuestions.resolvesAt} > now()`
      )
    );

  if (openCount >= MIN_OPEN_PREDICTIONS) return;

  const needed = Math.min(GEN_MAX_PER_RUN, MIN_OPEN_PREDICTIONS - openCount);
  let created = 0;

  try {
    if (await ensureDailyBtcQuestion(now)) created++;
  } catch {
    /* Binance injoignable : retenté au prochain passage */
  }

  let dbFixtures: UpcomingFixtureLite[] = [];
  if (created < needed) {
    dbFixtures = await listUpcomingDbFixtures(now).catch(() => []);
    if (dbFixtures.length > 0) {
      const linked = await linkedOpenMatchRefs().catch(
        () => new Set<string>()
      );
      for (const f of dbFixtures) {
        if (created >= needed) break;
        if (linked.has(f.externalId)) continue;
        linked.add(f.externalId);
        await insertGeneratedQuestion(f);
        created++;
      }
      if (created < needed) {
        try {
          if (await maybeCreateLeagueGoalsQuestion(dbFixtures, now)) created++;
        } catch {
          /* génération multi best-effort */
        }
      }
    }
  }

  if (created < needed && dbFixtures.length === 0) {
    try {
      created += await createSportQuestionsFromDiscovery(needed - created, now);
    } catch {
      /* découverte best-effort, throttlée en base */
    }
  }

  if (created > 0) {
    invalidateQuestionScheduleCache();
    invalidatePredictionsCatalogCache();
  }
}
