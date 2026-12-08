import type { ComboBoostConfig } from "@/lib/combo-math";
import { MAX_COMBO_PAYOUT, computeComboQuote } from "@/lib/combo-math";
import {
  buildRealMatchMarkets,
  realMatchSettle,
  type CustomMarketGroup,
  type MarketGroup,
  type RealMatchInput,
} from "@/lib/markets";
import { resolveEarlyLiveMatchBet } from "@/lib/settle";
import { sanitizeMatchEvents } from "@/lib/match-events";
import { settlementPayout } from "@/lib/settlement-payout";
import type { ComboLeg, MatchRow } from "@/db/schema";

/**
 * Modification par l'admin de la sélection d'un pari joueur (matchs réels
 * uniquement). Principes garantis par ce module :
 * - la cote du ticket ne bouge JAMAIS (seul le choix change) ;
 * - le catalogue présenté est celui d'AVANT MATCH (tous les marchés et leurs
 *   cotes pré-match), même pour un match déjà terminé ;
 * - le pari est re-réglié selon la nouvelle sélection et le solde est ajusté
 *   de la différence exacte.
 */

export interface SelectionOutcome {
  won: boolean;
  voided: boolean;
}

function roundPivot(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

/** Entrée figée « avant match » : sert à reconstruire le tableau pré-match exact. */
export function preMatchRealInput(m: MatchRow): RealMatchInput {
  return {
    id: m.id,
    sport: m.sport,
    homeTeam: m.homeTeam,
    awayTeam: m.awayTeam,
    status: "upcoming",
    startsAt: m.startsAt,
    minute: null,
    homeScore: null,
    awayScore: null,
    htHomeScore: null,
    htAwayScore: null,
    redHome: null,
    redAway: null,
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    suspended: false,
    lastGoalAt: null,
    externalId: m.externalId,
    autoSync: m.autoSync,
    events: null,
    realStats: null,
    markets: (m.markets ?? null) as CustomMarketGroup[] | null,
  };
}

/** Tous les marchés du match avec leurs cotes d'avant match (catalogue admin). */
export function preMatchSelectionCatalogue(m: MatchRow): MarketGroup[] {
  const startMs = m.startsAt instanceof Date ? m.startsAt.getTime() : new Date(m.startsAt).getTime();
  return buildRealMatchMarkets(preMatchRealInput(m), startMs - 60_000);
}

/** Recherche `(marché, sélection)` dans le catalogue pré-match. */
export function lookupSelection(
  groups: MarketGroup[],
  market: string,
  selection: string,
): { odds: number; label: string } | null {
  const g = groups.find((x) => x.key === market);
  if (!g) return null;
  if (g.rows) {
    for (const r of g.rows) {
      const hit = r.outcomes.find((o) => o.key === selection);
      if (hit) return { odds: hit.odds, label: hit.label };
    }
  }
  const hit = g.outcomes.find((o) => o.key === selection);
  return hit ? { odds: hit.odds, label: hit.label } : null;
}

/**
 * Résultat actuel d'une sélection sur un match réel :
 * `null` = pas encore tranché (à venir, ou en cours non irréversible).
 */
export function resolveRealBetOutcome(
  match: MatchRow,
  market: string,
  selection: string,
  nowMs = Date.now(),
): SelectionOutcome | null {
  if (match.feedStatusNote === "VOIDED") return { won: false, voided: true };
  if (match.status === "finished") {
    const home = match.homeScore ?? 0;
    const away = match.awayScore ?? 0;
    const cleanEvents = sanitizeMatchEvents(match.events, home, away);
    return realMatchSettle(
      market,
      selection,
      home,
      away,
      cleanEvents,
      match.id,
      match.htHomeScore ?? null,
      match.htAwayScore ?? null,
      match.realStats ?? null,
    );
  }
  if (match.status === "live") {
    return resolveEarlyLiveMatchBet({ market, selection }, match, "auto", nowMs);
  }
  return null;
}

/** Payout déjà crédité à l'enregistrement d'un pari simple, selon son statut. */
export function creditedPayoutForSimpleBet(
  bet: {
    stake: number;
    odds: number;
    potentialWin: number;
    payoutMultiplier?: number | null;
    stakeReturned?: number | null;
    status: string;
  },
): number {
  if (bet.status === "won") return settlementPayout(bet, true, false);
  if (bet.status === "void") return settlementPayout(bet, false, true);
  return 0; // pending | lost | cashed
}

/** Payout déjà crédité sur un combiné, selon son statut (`won`/`void` = valeur stockée). */
export function creditedPayoutForCombo(cb: { stake: number; potentialWin: number; status: string }): number {
  if (cb.status === "won" || cb.status === "void") return cb.potentialWin;
  return 0; // pending | lost | cashed
}

/** Gain potentiel d'origine du ticket combiné, reconstruit depuis `totalOdds`. */
export function originalComboPotentialWin(cb: { stake: number; totalOdds: number }): number {
  const uncapped = roundPivot(Math.max(0, cb.stake) * Math.max(1, cb.totalOdds));
  return roundPivot(Math.min(MAX_COMBO_PAYOUT, uncapped));
}

export interface ComboRollup {
  status: "pending" | "won" | "lost" | "void";
  potentialWin: number;
  payout: number;
  settledAt: Date | null;
}

/**
 * Re-classe un combiné après édition de sélection, strictement selon les
 * règles de `settlePendingCombos` (perdue dès qu'une sélection l'est, gain sur
 * les sélections gagnantes avec le Bonus Combiné, remboursement si 100 % annulé).
 * `resolvedAtMs` = horodatage de résolution des sélections (fin de match).
 */
export function rollupComboAfterEdit(
  cb: { stake: number; totalOdds: number; placedAt: Date | null },
  nextLegs: ComboLeg[],
  boost: ComboBoostConfig,
  resolvedAtMs: number | null,
  nowMs = Date.now(),
): ComboRollup {
  const restoredPotential = originalComboPotentialWin(cb);
  const minSettledMs = cb.placedAt ? cb.placedAt.getTime() + 1_000 : 0;
  const stamp = new Date(Math.min(nowMs, Math.max(minSettledMs, resolvedAtMs ?? nowMs)));

  const hasLost = nextLegs.some((l) => l.status === "lost");
  const allSettled = nextLegs.length > 0 && nextLegs.every((l) => l.status !== "pending");

  if (hasLost) {
    return { status: "lost", potentialWin: restoredPotential, payout: 0, settledAt: stamp };
  }
  if (allSettled) {
    const wonOdds = nextLegs.filter((l) => l.status === "won").map((l) => l.odds);
    const allVoid = wonOdds.length === 0;
    const quote = allVoid ? null : computeComboQuote(wonOdds, cb.stake, restoredPotential, boost);
    const payout =
      quote == null
        ? roundPivot(cb.stake)
        : roundPivot(Math.min(restoredPotential, quote.potentialWin));
    return {
      status: allVoid ? "void" : "won",
      potentialWin: payout,
      payout,
      settledAt: stamp,
    };
  }
  // Sélection(s) encore en cours : le ticket retourne en attente de règlement.
  return { status: "pending", potentialWin: restoredPotential, payout: 0, settledAt: null };
}
