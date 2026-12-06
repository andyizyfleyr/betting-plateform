/**
 * Marchés et cotes des matchs virtuels — moteur de pricing **propre aux virtuels**.
 *
 * Différences assumées avec le direct réel :
 * - aucune cote « calibrée » par l'IA ni par le carnet de paris : prix calculé en
 *   direct par un modèle Poisson borné sur le **temps réel restant** (0 → 5 min) ;
 * - grille réduite à 5 marchés (1x2, double chance, total, les deux marquent,
 *   nombre exact de buts) : pas de mi-temps, pas de cartons, pas de statistiques ;
 * - marge fixe appliquée puis cotes bornées dans la fenêtre d'affichage 1,02 – 34.
 */

import { teamStrength } from "@/db/fixtures";
import type { MarketGroup, MarketOutcome } from "./markets";
import { VIRTUAL_MATCH_SECONDS } from "./virtual-match";

/** Buts attendus sur un match virtuel complet (moyenne football réaliste). */
const BASE_TOTAL_GOALS = 2.55;
const TOTAL_LINES = [0.5, 1.5, 2.5, 3.5] as const;
const MAX_GOALS = 9;
const MARGIN_MAIN = 0.06;
const MARGIN_SECONDARY = 0.08;
const ODDS_MIN = 1.02;
const ODDS_MAX = 34;

export interface VirtualMarketInput {
  home: string;
  away: string;
  homeScore: number;
  awayScore: number;
  /** Secondes réelles écoulées depuis le coup d'envoi (0 → 300). */
  elapsedSeconds: number;
  homeForm?: number;
  awayForm?: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function priceOdds(prob: number, margin: number): number {
  const p = Math.min(0.998, Math.max(0.002, prob));
  return round2(Math.min(ODDS_MAX, Math.max(ODDS_MIN, 1 / (p * (1 + margin)))));
}

function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/** Loi de Poisson tronquée : `[P(0) … P(MAX_GOALS)]`, la masse restante est reportée sur le dernier. */
function poissonDistribution(lambda: number): number[] {
  const l = Math.max(0.0001, lambda);
  const out: number[] = [];
  let sum = 0;
  for (let k = 0; k <= MAX_GOALS; k++) {
    const p = (Math.exp(-l) * Math.pow(l, k)) / factorial(k);
    out.push(p);
    sum += p;
  }
  if (sum < 1) out[MAX_GOALS] += 1 - sum;
  return out;
}

interface ScoreMatrix {
  /** `matrix[buts dom. supplémentaires][buts ext. supplémentaires]` */
  cells: number[][];
  lambdaHome: number;
  lambdaAway: number;
}

function scoreMatrix(lambdaHome: number, lambdaAway: number): ScoreMatrix {
  const ph = poissonDistribution(lambdaHome);
  const pa = poissonDistribution(lambdaAway);
  const cells: number[][] = [];
  for (let i = 0; i <= MAX_GOALS; i++) {
    const row: number[] = [];
    for (let j = 0; j <= MAX_GOALS; j++) row.push(ph[i] * pa[j]);
    cells.push(row);
  }
  return { cells, lambdaHome, lambdaAway };
}

function remainingShare(elapsedSeconds: number): number {
  const r =
    1 -
    Math.max(0, Math.min(VIRTUAL_MATCH_SECONDS, elapsedSeconds)) /
      VIRTUAL_MATCH_SECONDS;
  return Math.max(0, Math.min(1, r));
}

function goalRates(input: VirtualMarketInput): { home: number; away: number } {
  const remaining = remainingShare(input.elapsedSeconds);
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

interface VirtualProbabilities {
  home: number;
  draw: number;
  away: number;
  totalOver: Record<string, number>;
  bttsYes: number;
  exact: number[];
}

function computeProbabilities(input: VirtualMarketInput): VirtualProbabilities {
  const rates = goalRates(input);
  const { cells } = scoreMatrix(rates.home, rates.away);
  let home = 0;
  let draw = 0;
  let away = 0;
  let bttsYes = 0;
  const totalOver: Record<string, number> = {};
  for (const line of TOTAL_LINES) totalOver[String(line)] = 0;
  const exact = new Array(6).fill(0);

  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = cells[i][j];
      if (p <= 0) continue;
      const finalHome = input.homeScore + i;
      const finalAway = input.awayScore + j;
      if (finalHome > finalAway) home += p;
      else if (finalHome === finalAway) draw += p;
      else away += p;
      if (finalHome > 0 && finalAway > 0) bttsYes += p;
      const total = finalHome + finalAway;
      for (const line of TOTAL_LINES) {
        if (total > line) totalOver[String(line)] += p;
      }
      exact[Math.min(5, total)] += p;
    }
  }

  const sum = home + draw + away || 1;
  return {
    home: home / sum,
    draw: draw / sum,
    away: away / sum,
    totalOver,
    bttsYes,
    exact,
  };
}

function resultGroup(
  input: VirtualMarketInput,
  probs: VirtualProbabilities,
): MarketGroup {
  const outcomes: MarketOutcome[] = [
    {
      key: "home",
      label: `V1 ${input.home}`,
      short: "V1",
      odds: priceOdds(probs.home, MARGIN_MAIN),
    },
    {
      key: "draw",
      label: "X",
      short: "X",
      odds: priceOdds(probs.draw, MARGIN_MAIN),
    },
    {
      key: "away",
      label: `V2 ${input.away}`,
      short: "V2",
      odds: priceOdds(probs.away, MARGIN_MAIN),
    },
  ];
  return {
    key: "result",
    label: "1x2",
    short: "1x2",
    category: "main",
    outcomes,
  };
}

function doubleChanceGroup(
  input: VirtualMarketInput,
  probs: VirtualProbabilities,
): MarketGroup {
  const outcomes: MarketOutcome[] = [
    {
      key: "1X",
      label: "1X",
      short: "1X",
      odds: priceOdds(probs.home + probs.draw, MARGIN_SECONDARY),
    },
    {
      key: "12",
      label: "12",
      short: "12",
      odds: priceOdds(probs.home + probs.away, MARGIN_SECONDARY),
    },
    {
      key: "X2",
      label: "2X",
      short: "2X",
      odds: priceOdds(probs.draw + probs.away, MARGIN_SECONDARY),
    },
  ];
  return {
    key: "double_chance",
    label: "Double chance",
    short: "1X · 12 · 2X",
    category: "main",
    outcomes,
  };
}

function totalGroup(probs: VirtualProbabilities): MarketGroup {
  const outcomes: MarketOutcome[] = [];
  const rows: Array<{ label: string; outcomes: MarketOutcome[] }> = [];
  for (const line of TOTAL_LINES) {
    const over = probs.totalOver[String(line)];
    const lineLabel = String(line);
    const overOutcome: MarketOutcome = {
      key: `ou_${lineLabel.replace(".", "_")}_over`,
      label: `Total : Plus de ${lineLabel}`,
      short: `TP ${lineLabel}`,
      odds: priceOdds(over, MARGIN_SECONDARY),
    };
    const underOutcome: MarketOutcome = {
      key: `ou_${lineLabel.replace(".", "_")}_under`,
      label: `Total : Moins de ${lineLabel}`,
      short: `TM ${lineLabel}`,
      odds: priceOdds(1 - over, MARGIN_SECONDARY),
    };
    outcomes.push(overOutcome, underOutcome);
    rows.push({ label: lineLabel, outcomes: [overOutcome, underOutcome] });
  }
  return {
    key: "total_ou",
    label: "Total",
    short: "Total",
    category: "main",
    outcomes,
    rows,
  };
}

function bttsGroup(probs: VirtualProbabilities): MarketGroup {
  return {
    key: "btts",
    label: "Les deux équipes vont marquer",
    short: "Les 2 marquent",
    category: "main",
    outcomes: [
      {
        key: "oui",
        label: "Les deux équipes vont marquer : Oui",
        short: "Oui",
        odds: priceOdds(probs.bttsYes, MARGIN_SECONDARY),
      },
      {
        key: "non",
        label: "Les deux équipes vont marquer : Non",
        short: "Non",
        odds: priceOdds(1 - probs.bttsYes, MARGIN_SECONDARY),
      },
    ],
  };
}

function exactGroup(probs: VirtualProbabilities): MarketGroup {
  const labels = ["0", "1", "2", "3", "4", "5+"];
  return {
    key: "total_exact",
    label: "Nombre exact de buts",
    short: "Nombre exact",
    category: "goals",
    outcomes: labels.map((key, idx) => ({
      key,
      label: `Nombre exact de buts : ${key === "5+" ? "5 ou plus" : key}`,
      short: key === "5+" ? "5 ou +" : key,
      odds: priceOdds(probs.exact[idx], MARGIN_SECONDARY),
    })),
  };
}

/**
 * Grille complète d'un match virtuel à l'instant courant.
 *
 * `elapsedSeconds = 0` et `0-0` donnent la grille d'ouverture (avant-match, archive).
 */
export function buildVirtualMarkets(input: VirtualMarketInput): MarketGroup[] {
  const clean: VirtualMarketInput = {
    ...input,
    homeScore: Math.max(0, Math.floor(input.homeScore)),
    awayScore: Math.max(0, Math.floor(input.awayScore)),
    elapsedSeconds: Math.max(
      0,
      Math.min(VIRTUAL_MATCH_SECONDS, input.elapsedSeconds),
    ),
  };
  const probs = computeProbabilities(clean);
  return [
    resultGroup(clean, probs),
    doubleChanceGroup(clean, probs),
    totalGroup(probs),
    bttsGroup(probs),
    exactGroup(probs),
  ];
}

/** Cotes du bandeau 1x2 (mêmes valeurs que la grille `result`). */
export function virtualHeadline1x2(input: VirtualMarketInput): {
  oddsHome: number;
  oddsDraw: number;
  oddsAway: number;
} {
  const clean: VirtualMarketInput = {
    ...input,
    homeScore: Math.max(0, Math.floor(input.homeScore)),
    awayScore: Math.max(0, Math.floor(input.awayScore)),
    elapsedSeconds: Math.max(
      0,
      Math.min(VIRTUAL_MATCH_SECONDS, input.elapsedSeconds),
    ),
  };
  const probs = computeProbabilities(clean);
  return {
    oddsHome: priceOdds(probs.home, MARGIN_MAIN),
    oddsDraw: priceOdds(probs.draw, MARGIN_MAIN),
    oddsAway: priceOdds(probs.away, MARGIN_MAIN),
  };
}
