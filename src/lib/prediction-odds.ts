/**
 * Tarification des questions « match réel » (pur, aucun accès BDD/réseau).
 *
 * Principe : on ne cote plus « au hasard ». Les cotes 1X2 du match
 * (bookmaker si disponible, sinon modèle Elo/forme du flux) donnent les
 * probabilités implicites ; on ajuste un couple de Poisson (λ domicile,
 * λ extérieur) qui reproduit au mieux ces probabilités, puis on tarife
 * chaque marché depuis la grille de scores de Poisson. Marge maison de
 * 10 % par face (somme implicite ≈ 110 %) et bornes de sécurité : un
 * parieur avisé doit battre le modèle ET la marge pour être en
 * espérance positive.
 */

export interface MatchPricingInput {
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
}

export interface MatchPricing {
  lambdaHome: number;
  lambdaAway: number;
  pHome: number;
  pDraw: number;
  pAway: number;
  /** Grille conjointe P(score domicile i, score extérieur j), i,j ∈ [0..12]. */
  grid: number[][];
}

const GRID_MAX = 12;
const HOUSE_MARGIN = 0.1;
const P_MIN = 0.04;
const P_MAX = 0.93;
const ODDS_MIN = 1.12;
const ODDS_MAX = 7.5;

function poissonRow(lambda: number): number[] {
  const row = [Math.exp(-lambda)];
  for (let k = 1; k <= GRID_MAX; k++) row.push((row[k - 1] * lambda) / k);
  return row;
}

function buildGrid(lambdaHome: number, lambdaAway: number): number[][] {
  const rh = poissonRow(lambdaHome);
  const ra = poissonRow(lambdaAway);
  const grid: number[][] = [];
  let sum = 0;
  for (let i = 0; i <= GRID_MAX; i++) {
    const r: number[] = [];
    for (let j = 0; j <= GRID_MAX; j++) {
      const v = rh[i] * ra[j];
      r.push(v);
      sum += v;
    }
    grid.push(r);
  }
  if (sum > 0) {
    for (let i = 0; i <= GRID_MAX; i++) {
      for (let j = 0; j <= GRID_MAX; j++) grid[i][j] /= sum;
    }
  }
  return grid;
}

function gridResultProbs(grid: number[][]): {
  pHome: number;
  pDraw: number;
  pAway: number;
} {
  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  for (let i = 0; i <= GRID_MAX; i++) {
    for (let j = 0; j <= GRID_MAX; j++) {
      if (i > j) pHome += grid[i][j];
      else if (i === j) pDraw += grid[i][j];
      else pAway += grid[i][j];
    }
  }
  return { pHome, pDraw, pAway };
}

/**
 * Ajuste (λ domicile, λ extérieur) au mieux des probabilités 1X2
 * implicites (normalisées : la marge source est retirée). Recherche
 * grossière puis raffinement — quelques milliers d'opérations, appelée
 * uniquement à la création d'une question. `null` si les cotes sont
 * inexploitables (repli table fixe côté appelant).
 */
export function fitMatchPricing(
  input: MatchPricingInput
): MatchPricing | null {
  const { oddsHome, oddsDraw, oddsAway } = input;
  if (
    !(oddsHome > 1.01) ||
    !(oddsAway > 1.01) ||
    oddsDraw == null ||
    !(oddsDraw > 1.01) ||
    !Number.isFinite(oddsHome + oddsDraw + oddsAway)
  ) {
    return null;
  }
  const iH = 1 / oddsHome;
  const iD = 1 / oddsDraw;
  const iA = 1 / oddsAway;
  const tot = iH + iD + iA;
  const tH = iH / tot;
  const tD = iD / tot;
  const tA = iA / tot;

  let bestErr = Number.POSITIVE_INFINITY;
  let bestMu = 2.7;
  let bestShare = 0.5;
  const consider = (mu: number, share: number) => {
    const g = buildGrid(mu * share, mu * (1 - share));
    const p = gridResultProbs(g);
    const err =
      (p.pHome - tH) ** 2 + (p.pDraw - tD) ** 2 + (p.pAway - tA) ** 2;
    if (err < bestErr) {
      bestErr = err;
      bestMu = mu;
      bestShare = share;
    }
  };
  for (let mu = 1.7; mu <= 4.31; mu += 0.1) {
    for (let s = 0.22; s <= 0.781; s += 0.02) consider(mu, s);
  }
  const coarseMu = bestMu;
  const coarseShare = bestShare;
  for (let mu = coarseMu - 0.09; mu <= coarseMu + 0.091; mu += 0.02) {
    for (let s = coarseShare - 0.018; s <= coarseShare + 0.019; s += 0.004) {
      consider(mu, s);
    }
  }

  const lambdaHome = bestMu * bestShare;
  const lambdaAway = bestMu * (1 - bestShare);
  const grid = buildGrid(lambdaHome, lambdaAway);
  const p = gridResultProbs(grid);
  return {
    lambdaHome,
    lambdaAway,
    pHome: p.pHome,
    pDraw: p.pDraw,
    pAway: p.pAway,
    grid,
  };
}

/** Probabilité « Oui » d'un marché depuis la grille de Poisson ajustée. */
export function ruleYesProbability(
  rule: string,
  pricing: MatchPricing
): number {
  const g = pricing.grid;
  const sumWhere = (cond: (h: number, a: number) => boolean): number => {
    let s = 0;
    for (let i = 0; i <= GRID_MAX; i++) {
      for (let j = 0; j <= GRID_MAX; j++) {
        if (cond(i, j)) s += g[i][j];
      }
    }
    return s;
  };
  const mu = pricing.lambdaHome + pricing.lambdaAway;
  switch (rule) {
    case "home_win":
      return sumWhere((h, a) => h > a);
    case "away_win":
      return sumWhere((h, a) => h < a);
    case "draw":
      return sumWhere((h, a) => h === a);
    case "win2_home":
      return sumWhere((h, a) => h - a >= 2);
    case "win2_away":
      return sumWhere((h, a) => a - h >= 2);
    case "btts":
      return sumWhere((h, a) => h >= 1 && a >= 1);
    case "over35":
      return sumWhere((h, a) => h + a >= 4);
    case "over45":
      return sumWhere((h, a) => h + a >= 5);
    case "any_team_2":
      return sumWhere((h, a) => h >= 2 || a >= 2);
    case "home_clean_sheet":
      return sumWhere((_h, a) => a === 0);
    case "away_clean_sheet":
      return sumWhere((h, _a) => h === 0);
    case "first_half_goal":
      // ~44 % des buts tombent en première période (éclaircissage Poisson).
      return 1 - Math.exp(-0.44 * mu);
    case "second_half_goal":
      return 1 - Math.exp(-0.56 * mu);
    case "first_goal_home":
      return (pricing.lambdaHome / mu) * (1 - Math.exp(-mu));
    case "first_goal_away":
      return (pricing.lambdaAway / mu) * (1 - Math.exp(-mu));
    default:
      // over25
      return sumWhere((h, a) => h + a >= 3);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Cote Oui/Non pour un marché : probabilité du modèle, marge maison de
 * 10 % par face, probabilité resserrée et cotes bornées. Sans modèle
 * (`pricing` null ou probabilité invalide), repli sur la table fixe de
 * secours fournie par l'appelant.
 */
export function priceRuleOdds(
  rule: string,
  pricing: MatchPricing | null,
  fallback: { yes: number; no: number }
): { yes: number; no: number } {
  if (!pricing) return fallback;
  const raw = ruleYesProbability(rule, pricing);
  if (!Number.isFinite(raw) || raw <= 0 || raw >= 1) return fallback;
  const p = clamp(raw, P_MIN, P_MAX);
  const yes = clamp(1 / (p * (1 + HOUSE_MARGIN)), ODDS_MIN, ODDS_MAX);
  const no = clamp(1 / ((1 - p) * (1 + HOUSE_MARGIN)), ODDS_MIN, ODDS_MAX);
  return { yes: round2(yes), no: round2(no) };
}
