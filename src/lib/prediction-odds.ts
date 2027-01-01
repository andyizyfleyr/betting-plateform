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

/** P(X > line) pour X ~ Poisson(lambda) — totaux statistiques (corners, cartons). */
function sumGrid(
  grid: number[][],
  cond: (h: number, a: number) => boolean
): number {
  let s = 0;
  for (let i = 0; i <= GRID_MAX; i++) {
    for (let j = 0; j <= GRID_MAX; j++) {
      if (cond(i, j)) s += grid[i][j];
    }
  }
  return s;
}

function poissonGreaterThan(lambda: number, line: number): number {
  const k = Math.floor(line);
  let term = Math.exp(-lambda);
  let cdf = term;
  for (let i = 1; i <= k; i++) {
    term *= lambda / i;
    cdf += term;
  }
  return 1 - cdf;
}

/**
 * Probabilité « Oui » d'un marché depuis la grille de Poisson ajustée.
 * `line` n'est requis que pour les totaux statistiques (corners_over,
 * cards_over) ; les marchés joueurs utilisent des heuristiques dérivées
 * des buts attendus (pas de marché bookmaker direct pour ces règles).
 */
export function ruleYesProbability(
  rule: string,
  pricing: MatchPricing,
  line?: number | null
): number {
  // Marchés joueurs/gardien nommés : `<base>:<home|away>:<nom>`.
  if (rule.startsWith("player_") || rule.startsWith("gk_")) {
    const [base, side] = rule.split(":");
    const lambdaSide =
      side === "away" ? pricing.lambdaAway : pricing.lambdaHome;
    if (base === "gk_clean_sheet") {
      return sumGrid(pricing.grid, (h, a) =>
        side === "away" ? h === 0 : a === 0
      );
    }
    if (base === "gk_saves_over") {
      // Arrêts d'un gardien par match ≈ 3,1 en moyenne (ligues majeures).
      return poissonGreaterThan(3.1, line ?? 3.5);
    }
    // Buteur vedette : ~38 % des buts attendus de son équipe (Poisson joueur).
    const mu = lambdaSide * 0.38;
    const e = Math.exp(-mu);
    if (base === "player_anytime") return 1 - e;
    if (base === "player_brace") return 1 - e * (1 + mu);
    if (base === "player_hattrick") return 1 - e * (1 + mu + (mu * mu) / 2);
    return 0.5;
  }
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
    case "result_btts_home":
      return sumWhere((h, a) => h > a && h >= 1 && a >= 1);
    case "result_btts_away":
      return sumWhere((h, a) => a > h && h >= 1 && a >= 1);
    case "result_btts_draw":
      return sumWhere((h, a) => h === a && h >= 1);
    case "ht_home_win":
    case "ht_away_win":
    case "ht_draw": {
      // Grille des scores de mi-temps (éclaircissage ~44 % des λ).
      const hg = buildGrid(0.44 * pricing.lambdaHome, 0.44 * pricing.lambdaAway);
      let s = 0;
      for (let i = 0; i <= GRID_MAX; i++) {
        for (let j = 0; j <= GRID_MAX; j++) {
          const ok =
            rule === "ht_home_win"
              ? i > j
              : rule === "ht_away_win"
                ? j > i
                : i === j;
          if (ok) s += hg[i][j];
        }
      }
      return s;
    }
    case "corners_over":
      // Total corners moyen des ligues majeures ≈ 10,2.
      return poissonGreaterThan(10.2, line ?? 9.5);
    case "cards_over":
      // Jaunes + rouges confondus ≈ 4,3 par match en moyenne.
      return poissonGreaterThan(4.3, line ?? 3.5);
    case "any_player_brace":
      return clamp(0.085 * mu, 0.1, 0.38);
    case "any_player_hattrick":
      return clamp(0.012 * mu ** 1.5, 0.02, 0.12);
    case "any_two_scorers":
      return clamp(0.17 * mu, 0.2, 0.75);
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

function priceFromProbability(
  pRaw: number,
  margin: number
): { yes: number; no: number } | null {
  if (!Number.isFinite(pRaw) || pRaw <= 0 || pRaw >= 1) return null;
  const p = clamp(pRaw, P_MIN, P_MAX);
  const yes = clamp(1 / (p * (1 + margin)), ODDS_MIN, ODDS_MAX);
  const no = clamp(1 / ((1 - p) * (1 + margin)), ODDS_MIN, ODDS_MAX);
  return { yes: round2(yes), no: round2(no) };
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
  fallback: { yes: number; no: number },
  line?: number | null
): { yes: number; no: number } {
  if (!pricing) return fallback;
  return (
    priceFromProbability(
      ruleYesProbability(rule, pricing, line),
      HOUSE_MARGIN
    ) ?? fallback
  );
}

/* ============================================================================
 * Tarification directe bookmaker (1XBet)
 *
 * Le site cote déjà ses matchs depuis les endpoints 1XBet : le catalogue
 * contient, par rencontre, le 1X2, l'échelle complète des totaux, les
 * handicaps et les totaux par équipe, plus (via les « game lines ») le
 * marché « les deux équipes marquent » et les sous-jeux de mi-temps.
 * Quand le marché visé est coté chez le bookmaker, on prend SA
 * probabilité implicite (normalisée) plutôt qu'une reconstruction de
 * modèle — c'est le prix efficace du marché. Marge maison réduite à
 * 5 % par face (le bookmaker a déjà fait le travail d'estimation) ;
 * les règles sans marché direct retombent sur le modèle ci-dessus.
 * ========================================================================== */

export interface BookmakerLineLike {
  line: number;
  over: number;
  under: number;
}

/** Forme minimale d'une citation 1XBet (`ProviderQuote`). */
export interface BookmakerQuoteLike {
  oddsHome: number;
  oddsDraw: number;
  oddsAway: number;
  totals: BookmakerLineLike[];
  teamTotals: { home: BookmakerLineLike[]; away: BookmakerLineLike[] };
  handicaps: { line: number; home: number; away: number }[];
  blocked?: boolean;
  blockedLines?: Array<{ groupId: number; line: number }>;
}

/** Forme minimale des lignes détaillées d'un match (`GameLinesQuote`). */
export interface BookmakerLinesLike {
  btts: { yes: number; no: number } | null;
  resultBtts?: {
    home: { yes: number; no: number } | null;
    draw: { yes: number; no: number } | null;
    away: { yes: number; no: number } | null;
  } | null;
  subGames: {
    kind: string;
    totals: BookmakerLineLike[];
    result?: { home: number; draw: number; away: number } | null;
  }[];
}

const DIRECT_MARGIN = 0.05;
// Groupes 1XBet : 17 = total du match, 2 = handicaps, 15/62 = totaux d'équipe.
const GROUP_TOTALS = 17;
const GROUP_HANDICAPS = 2;
const GROUP_TEAM_TOTALS = [15, 62] as const;

function validBookOdds(v: number): boolean {
  return Number.isFinite(v) && v > 1.01;
}

/** Probabilité normalisée de l'issue « oui » dans un marché à deux issues. */
function twoWayYesProbability(
  yesOdds: number,
  noOdds: number
): number | null {
  if (!validBookOdds(yesOdds) || !validBookOdds(noOdds)) return null;
  const iY = 1 / yesOdds;
  const iN = 1 / noOdds;
  return iY / (iY + iN);
}

function findBookLine<T extends { line: number }>(
  lines: T[] | undefined | null,
  target: number
): T | null {
  if (!lines) return null;
  return lines.find((l) => Math.abs(l.line - target) < 1e-9) ?? null;
}

function isBookLineBlocked(
  quote: BookmakerQuoteLike,
  groupIds: readonly number[],
  line: number
): boolean {
  return (quote.blockedLines ?? []).some(
    (b) => groupIds.includes(b.groupId) && Math.abs(b.line - line) < 1e-9
  );
}

/**
 * Ligne « centrale » d'une échelle de totaux bookmaker : celle dont les
 * cotes plus/moins sont les plus équilibrées (le book y place sa ligne
 * de référence). `null` si l'échelle est vide ou inexploitable.
 */
export function pickCentralTotalLine(
  totals: BookmakerLineLike[] | undefined | null
): BookmakerLineLike | null {
  if (!totals?.length) return null;
  let best: BookmakerLineLike | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const t of totals) {
    if (!validBookOdds(t.over) || !validBookOdds(t.under)) continue;
    const gap = Math.abs(t.over - t.under);
    if (gap < bestGap) {
      bestGap = gap;
      best = t;
    }
  }
  return best;
}

/**
 * Probabilité implicite normalisée du marché bookmaker pour la règle,
 * ou `null` si le bookmaker ne cote pas ce marché pour ce match
 * (absent, suspendu ou marché bloqué).
 */
export function bookmakerYesProbability(
  rule: string,
  quote: BookmakerQuoteLike | null,
  lines: BookmakerLinesLike | null,
  line?: number | null
): number | null {
  if (!quote || quote.blocked) return null;
  switch (rule) {
    case "home_win":
    case "away_win":
    case "draw": {
      const { oddsHome, oddsDraw, oddsAway } = quote;
      if (
        !validBookOdds(oddsHome) ||
        !validBookOdds(oddsDraw) ||
        !validBookOdds(oddsAway)
      ) {
        return null;
      }
      const iH = 1 / oddsHome;
      const iD = 1 / oddsDraw;
      const iA = 1 / oddsAway;
      const tot = iH + iD + iA;
      return rule === "home_win"
        ? iH / tot
        : rule === "away_win"
          ? iA / tot
          : iD / tot;
    }
    case "over25":
    case "over35":
    case "over45": {
      const target = rule === "over25" ? 2.5 : rule === "over35" ? 3.5 : 4.5;
      if (isBookLineBlocked(quote, [GROUP_TOTALS], target)) return null;
      const l = findBookLine(quote.totals, target);
      return l ? twoWayYesProbability(l.over, l.under) : null;
    }
    case "win2_home": {
      // Handicap domicile −1,5 couvert = victoire par au moins 2 buts.
      if (isBookLineBlocked(quote, [GROUP_HANDICAPS], -1.5)) return null;
      const l = findBookLine(quote.handicaps, -1.5);
      return l ? twoWayYesProbability(l.home, l.away) : null;
    }
    case "win2_away": {
      // Handicap domicile +1,5 non couvert = victoire extérieure par 2+ buts.
      if (isBookLineBlocked(quote, [GROUP_HANDICAPS], 1.5)) return null;
      const l = findBookLine(quote.handicaps, 1.5);
      return l ? twoWayYesProbability(l.away, l.home) : null;
    }
    case "home_clean_sheet": {
      // L'extérieur ne marque pas : total extérieur, ligne 0,5, issue « moins ».
      if (isBookLineBlocked(quote, GROUP_TEAM_TOTALS, 0.5)) return null;
      const l = findBookLine(quote.teamTotals?.away, 0.5);
      return l ? twoWayYesProbability(l.under, l.over) : null;
    }
    case "away_clean_sheet": {
      if (isBookLineBlocked(quote, GROUP_TEAM_TOTALS, 0.5)) return null;
      const l = findBookLine(quote.teamTotals?.home, 0.5);
      return l ? twoWayYesProbability(l.under, l.over) : null;
    }
    case "btts": {
      if (!lines?.btts) return null;
      return twoWayYesProbability(lines.btts.yes, lines.btts.no);
    }
    case "first_half_goal":
    case "second_half_goal": {
      const kind = rule === "first_half_goal" ? "h1" : "h2";
      const sub = lines?.subGames?.find((s) => s.kind === kind);
      if (!sub) return null;
      const l = findBookLine(sub.totals, 0.5);
      return l ? twoWayYesProbability(l.over, l.under) : null;
    }
    case "corners_over":
    case "cards_over": {
      const kind = rule === "corners_over" ? "corners" : "cards";
      const sub = lines?.subGames?.find((s) => s.kind === kind);
      if (!sub || line == null) return null;
      const l = findBookLine(sub.totals, line);
      return l ? twoWayYesProbability(l.over, l.under) : null;
    }
    case "result_btts_home":
    case "result_btts_away":
    case "result_btts_draw": {
      const pair =
        rule === "result_btts_home"
          ? lines?.resultBtts?.home
          : rule === "result_btts_away"
            ? lines?.resultBtts?.away
            : lines?.resultBtts?.draw;
      if (!pair) return null;
      return twoWayYesProbability(pair.yes, pair.no);
    }
    case "ht_home_win":
    case "ht_away_win":
    case "ht_draw": {
      // 1X2 de la première période (sous-jeu h1), normalisé.
      const sub = lines?.subGames?.find((s) => s.kind === "h1");
      const result = sub?.result;
      if (!result) return null;
      const { home, draw, away } = result;
      if (
        !validBookOdds(home) ||
        !validBookOdds(draw) ||
        !validBookOdds(away)
      ) {
        return null;
      }
      const iH = 1 / home;
      const iD = 1 / draw;
      const iA = 1 / away;
      const tot = iH + iD + iA;
      return rule === "ht_home_win"
        ? iH / tot
        : rule === "ht_away_win"
          ? iA / tot
          : iD / tot;
    }
    default:
      // any_team_2, first_goal_*, marchés joueurs : pas de marché direct
      // — modèle Poisson / heuristiques.
      return null;
  }
}

/**
 * Cote Oui/Non tirée directement du marché bookmaker (probabilité
 * normalisée + marge de 5 %), ou `null` quand le bookmaker ne cote pas
 * le marché (l'appelant garde alors le prix du modèle).
 */
export function priceDirectOdds(
  rule: string,
  quote: BookmakerQuoteLike | null,
  lines: BookmakerLinesLike | null,
  line?: number | null
): { yes: number; no: number } | null {
  const p = bookmakerYesProbability(rule, quote, lines, line);
  if (p == null) return null;
  return priceFromProbability(p, DIRECT_MARGIN);
}
