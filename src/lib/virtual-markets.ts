/**
 * Marchés et cotes des matchs virtuels.
 *
 * Moteur de pricing propre aux virtuels (grille de Poisson sur le **temps réel restant**),
 * mais **catalogue de marchés identique aux matchs réels** : mêmes clés, mêmes libellés,
 * mêmes issues, mêmes bornes de cotes (`buildScoreModelMarkets` réutilise `MARKETS`).
 *
 * Différences assumées : le virtuel n'a ni mi-temps ni temps additionnel, donc les marchés
 * qui dépendent d'une première période réelle (`ht_result`, `ht_total_ou`, `ht_ft`,
 * `highest_scoring_half`, `first_team_to_score`) ne sont pas exposés — et les marchés
 * « book uniquement » (`BOOK_ONLY_MARKETS`) non plus : sans bookmaker, il n'existe aucune
 * cote à reprendre, et le modèle ne sait pas priser corners/cartons/tirs/fautes/hors-jeu.
 */

import { teamStrength } from "@/db/fixtures";
import type { LiveScoreModel } from "@/db/fixtures";
import {
  STAT_BOOK_MARKETS,
  buildScoreModelMarkets,
  buildScoreModelResultMarket,
  marketsCatalogFingerprint,
  type MarketGroup,
} from "./markets";
import { VIRTUAL_MATCH_SECONDS } from "./virtual-match";

/** Buts attendus sur un match virtuel complet (moyenne football réaliste). */
const BASE_TOTAL_GOALS = 2.55;
/** Buts supplémentaires modélisés au-delà du score courant. */
const MAX_ADDITIONAL_GOALS = 8;
/** Marge des virtuels : facteur de surcote fixe 1,20 sur tous les marchés. */
export const VIRTUAL_OVERROUND = 1.2;
/**
 * Palier de cotation virtuel : les cotes ne sont réévaluées que toutes les N secondes
 * (comportement bookmaker — fini la dérive seconde par seconde observée : 1.73 → 1.74 →
 * 1.75 à chaque appel). Les buts restent immédiats : le score n'est PAS quantisé, donc un
 * changement de score recalcule les cotes dans le palier courant.
 */
const VIRTUAL_PRICING_STEP_S = 10;

function quantizeElapsedForPricing(
  elapsedSeconds: number,
  durationSeconds: number,
): number {
  const clamped = Math.max(0, Math.min(durationSeconds, elapsedSeconds));
  return Math.floor(clamped / VIRTUAL_PRICING_STEP_S) * VIRTUAL_PRICING_STEP_S;
}

/** Marchés non exposés : ils exigent une première période réelle. */
const VIRTUAL_EXCLUDED_MARKETS = [
  "ht_result",
  "ht_total_ou",
  "ht_ft",
  "highest_scoring_half",
  "first_team_to_score",
] as const;

export interface VirtualMarketInput {
  home: string;
  away: string;
  homeScore: number;
  awayScore: number;
  /** Secondes réelles écoulées depuis le coup d'envoi (0 → 300). */
  elapsedSeconds: number;
  homeForm?: number;
  awayForm?: number;
  /** Durée réelle du match virtuel (60 s pour les lignes historiques, 300 s pour les nouvelles). */
  durationSeconds?: number;
}

function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/** Loi de Poisson tronquée : `[P(0) … P(MAX_ADDITIONAL_GOALS)]`, masse restante sur le dernier. */
function poissonDistribution(lambda: number): number[] {
  const l = Math.max(0.0001, lambda);
  const out: number[] = [];
  let sum = 0;
  for (let k = 0; k <= MAX_ADDITIONAL_GOALS; k++) {
    const p = (Math.exp(-l) * Math.pow(l, k)) / factorial(k);
    out.push(p);
    sum += p;
  }
  if (sum < 1) out[MAX_ADDITIONAL_GOALS] += 1 - sum;
  return out;
}

function durationOf(input: VirtualMarketInput): number {
  return Math.max(1, Math.floor(input.durationSeconds ?? VIRTUAL_MATCH_SECONDS));
}

function remainingShare(elapsedSeconds: number, durationSeconds: number): number {
  const r =
    1 -
    Math.max(0, Math.min(durationSeconds, elapsedSeconds)) /
      durationSeconds;
  return Math.max(0, Math.min(1, r));
}

function goalRates(input: VirtualMarketInput): { home: number; away: number } {
  const remaining = remainingShare(input.elapsedSeconds, durationOf(input));
  const form = Math.max(
    0.8,
    Math.min(1.2, ((input.homeForm ?? 1) + (input.awayForm ?? 1)) / 2),
  );
  const total = BASE_TOTAL_GOALS * form * remaining;
  const diff = teamStrength(input.home) - teamStrength(input.away);
  // Avantage du terrain intégré au partage des buts (logistique stable).
  const homeShare = 1 / (1 + Math.pow(10, -(diff + 3) / 20));
  return { home: total * homeShare, away: total * (1 - homeShare) };
}

/** Minute « football » équivalente du chrono virtuel (durée complète ≙ 90 min). */
function equivalentMinute(elapsedSeconds: number, durationSeconds: number): number {
  const share = Math.max(
    0,
    Math.min(1, elapsedSeconds / durationSeconds),
  );
  return Math.round(share * 90);
}

/**
 * Modèle de score joint d'un match virtuel : grille des scores finaux possibles
 * (`grid[domicile][extérieur]`, somme = 1) conditionnée par le score courant.
 */
function virtualScoreModel(input: VirtualMarketInput): LiveScoreModel {
  const rates = goalRates(input);
  const homeScore = Math.max(0, Math.floor(input.homeScore));
  const awayScore = Math.max(0, Math.floor(input.awayScore));
  const ph = poissonDistribution(rates.home);
  const pa = poissonDistribution(rates.away);

  const sizeHome = homeScore + MAX_ADDITIONAL_GOALS + 1;
  const sizeAway = awayScore + MAX_ADDITIONAL_GOALS + 1;
  const grid: number[][] = [];
  let total = 0;

  for (let i = 0; i < sizeHome; i++) {
    const row: number[] = [];
    for (let j = 0; j < sizeAway; j++) {
      if (i < homeScore || j < awayScore) {
        row.push(0);
        continue;
      }
      const p = ph[i - homeScore] * pa[j - awayScore];
      row.push(p);
      total += p;
    }
    grid.push(row);
  }

  if (total > 0 && Math.abs(total - 1) > 1e-9) {
    for (let i = 0; i < grid.length; i++) {
      for (let j = 0; j < grid[i].length; j++) grid[i][j] /= total;
    }
  }

  return {
    grid,
    margin: VIRTUAL_OVERROUND,
    lamH: rates.home,
    lamA: rates.away,
  };
}

function sanitizeInput(input: VirtualMarketInput): VirtualMarketInput {
  return {
    ...input,
    homeScore: Math.max(0, Math.floor(input.homeScore)),
    awayScore: Math.max(0, Math.floor(input.awayScore)),
    // Palier de cotation : fige le temps entre deux réévaluations (le clock/affichage
    // du match n'utilise PAS cette valeur — il reste au seconde).
    elapsedSeconds: quantizeElapsedForPricing(
      input.elapsedSeconds,
      durationOf(input),
    ),
  };
}

/**
 * Grille complète d'un match virtuel à l'instant courant — **même catalogue que le réel**.
 *
 * `elapsedSeconds = 0` et `0-0` donnent la grille d'ouverture (avant-match, archive).
 */
export function buildVirtualMarkets(input: VirtualMarketInput): MarketGroup[] {
  const clean = sanitizeInput(input);
  const model = virtualScoreModel(clean);
  const isLive = clean.elapsedSeconds > 0;

  return buildScoreModelMarkets({
    homeTeam: clean.home,
    awayTeam: clean.away,
    homeScore: clean.homeScore,
    awayScore: clean.awayScore,
    minute: equivalentMinute(clean.elapsedSeconds, durationOf(clean)),
    isLive,
    model,
    splitModel: null,
    // 20 % uniforme : la marge par marché (ratio de la table) est neutralisée.
    fixedOverround: VIRTUAL_OVERROUND,
    // Seules les familles statistiques sont retirées : les autres marchés « servis par le
    // book » sur un match réel (les deux équipes marquent…) ont un modèle valable en virtuel.
    excludeMarkets: [...VIRTUAL_EXCLUDED_MARKETS, ...STAT_BOOK_MARKETS],
  });
}

/** Version « result seul » pour le flux slim et les cartes match. */
export function buildVirtualResultMarket(input: VirtualMarketInput): {
  result: MarketGroup | null;
  marketCount: number;
} {
  const clean = sanitizeInput(input);
  const model = virtualScoreModel(clean);
  const isLive = clean.elapsedSeconds > 0;
  const duration = durationOf(clean);
  const params = {
    homeTeam: clean.home,
    awayTeam: clean.away,
    homeScore: clean.homeScore,
    awayScore: clean.awayScore,
    minute: equivalentMinute(clean.elapsedSeconds, duration),
    isLive,
    model,
    splitModel: null,
    fixedOverround: VIRTUAL_OVERROUND,
    excludeMarkets: [...VIRTUAL_EXCLUDED_MARKETS, ...STAT_BOOK_MARKETS],
  };
  const cacheKey = isLive
    ? [
        clean.home,
        clean.away,
        clean.homeScore,
        clean.awayScore,
        clean.elapsedSeconds,
        clean.homeForm ?? 1,
        clean.awayForm ?? 1,
        duration,
        marketsCatalogFingerprint(),
      ].join("|")
    : undefined;
  return buildScoreModelResultMarket(params, cacheKey);
}

/** Cotes du bandeau 1x2 (identiques à la grille `result`). */
export function virtualHeadline1x2(input: VirtualMarketInput): {
  oddsHome: number;
  oddsDraw: number;
  oddsAway: number;
} {
  const res = buildVirtualResultMarket(input).result;
  const odds = (key: string, fallback: number) =>
    res?.outcomes.find((o) => o.key === key)?.odds ?? fallback;
  return {
    oddsHome: odds("home", 2),
    oddsDraw: odds("draw", 3.2),
    oddsAway: odds("away", 3.5),
  };
}
