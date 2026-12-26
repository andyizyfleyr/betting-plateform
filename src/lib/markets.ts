import {
  binaryOutcomeOdds,
  extractMatchTimelineStats,
  hasVerifiedGoalTimeline,
  liveHalfSplitModel,
  liveResultProbs,
  liveScoreModel,
  partitionOutcomeOdds,
  realMatchHalfSplitModel,
  goalTimeCDF,
  realMatchScoreModel,
  synthesizeEventsFromHtScore,
  verifiedGoalSequence,
  type LiveHalfSplitModel,
  type LiveScoreModel,
  type MatchTimelineEvent,
  type MatchTimelineStats,
  type RealMatchLiveStatsInput,
} from "@/db/fixtures";
import { getCachedMarketCalibratorMultiplier } from "./ml-weights";
import {
  gameLinesStatus,
  getGameLines,
  getGameMarkets,
  type GameLinesQuote,
  type SubGameKind,
  type TwoWayOdds,
  getLiveQuote,
  getPreMatchQuote,
  getProviderLiveProbs,
  isOddsProviderEnabled,
  type ProviderQuote,
  providerCoverage,
} from "./odds-1xbet";
import { normalizeRealLiveMinuteLabel } from "./live-clock";
import { marginOverround, type BetLike } from "./risk";
import {
  getAdminSettingSync,
  normalizeMarketsCatalog,
  RETIRED_MARKETS,
  type MarketMarginSettings,
} from "@/lib/admin-settings";

export type MarketCategory =
  | "main"
  | "halftime"
  | "secondhalf"
  | "goals"
  | "teams"
  | "scores";

export interface MarketOutcome {
  key: string;
  label: string;
  short: string;
  odds: number;
}

export interface MarketRow {
  label: string;
  outcomes: MarketOutcome[];
}

export interface MarketGroup {
  key: string;
  label: string;
  short: string;
  category?: MarketCategory;
  outcomes: MarketOutcome[];
  rows?: MarketRow[];
}

export type MarketKey = string;

export interface MarketModelOpts {
  homeForm?: number;
  awayForm?: number;
  redHome?: number;
  redAway?: number;
  events?: MatchTimelineEvent[] | null;
  regime?: string | null;
  league?: string | null;
  matchId?: number;
  skipMlCalibrator?: boolean;
  /** Overround FIXE remplaçant la marge par marché (virtuels : 25 % sur tous les marchés). */
  fixedOverround?: number;
}

interface OutcomeSpec {
  key: string;
  label: string;
  short: string;
}

/** Libellé explicite : « Non » nie l'ensemble de la combinaison. */
function clarifyCombinationOutcome<T extends OutcomeSpec>(market: string, outcome: T): T {
  const combined = market === "result_btts" || market === "dc_btts" ||
    market === "result_total_lines" || market === "btts_total_lines" ||
    market === "ht_btts_total" || market === "h2_btts_total";
  if (!combined || !/_(?:no|non)$/.test(outcome.key) || typeof outcome.label !== "string" || outcome.label.startsWith("Non : la combinaison")) return outcome;
  const phrase = outcome.label.replace(/\s*:\s*Non$/i, "");
  const short = typeof outcome.short === "string" ? outcome.short : phrase;
  return { ...outcome, label: `Non : la combinaison « ${phrase} » ne se réalise pas`, short: `Non : ${short.replace(/\s*(?:et\s+)?Non$/i, "")}` };
}

interface MarketRowSpec {
  label: string;
  keys: string[];
}

interface MarketDef {
  key: string;
  label: string;
  short: string;
  category: MarketCategory;
  /** true si les issues du marché entier forment une partition exclusive (somme des probs = 1). */
  partition: boolean;
  /** true si les issues forment une partition conditionnelle (ex. DNB remboursé sur nul). */
  conditionalPartition?: boolean;
  /** Minute live à partir de laquelle ce marché est fermé aux nouvelles mises (ex. 41' pour la 1re MT). */
  liveCloseMinute?: number;
  outcomes: (home: string, away: string) => OutcomeSpec[];
  rows?: (home: string, away: string) => MarketRowSpec[];
  /** Les issues d'une même ligne se recoupent et doivent être cotées individuellement. */
  independentRowOutcomes?: boolean;
  /** Évaluation exacte d'une issue sur score final + chronologie (mi-temps & 1er but). */
  win: (
    outcome: string,
    home: number,
    away: number,
    tl: MatchTimelineStats,
  ) => boolean;
  /** Indique si le ticket est remboursé (void/push) sur ce résultat final (ex. DNB sur match nul). */
  isVoid?: (
    outcome: string,
    home: number,
    away: number,
    tl: MatchTimelineStats,
  ) => boolean;
  /** Probabilité directe issue du sous-modèle Mi-Temps / 1er but lorsqu'elle ne dépend pas que du score final. */
  splitProb?: (outcome: string, split: LiveHalfSplitModel) => number;
}

/** Grille complète des scores publiés par le bookmaker (0..5 dans chaque camp + « autre »). */
const SCORE_EXACT_KEYS: Array<[number, number]> = (() => {
  const grid: Array<[number, number]> = [];
  for (let h = 0; h <= 5; h++) for (let a = 0; a <= 5; a++) grid.push([h, a]);
  // Ordre de lecture du bookmaker : total de buts croissant, puis équipe 1 décroissante.
  grid.sort((x, y) => x[0] + x[1] - (y[0] + y[1]) || y[0] - x[0]);
  return grid;
})();

/** Groupes de scores exacts du book (marché « Score exact - Pari groupe »). */
const SCORE_GROUPS: Record<string, string[]> = {
  sg_a: ["0_0", "1_0", "0_1"],
  sg_b: ["0_1", "0_2", "0_3"],
  sg_c: ["0_4", "0_5", "0_6"],
  sg_d: ["1_0", "2_0", "3_0"],
  sg_e: ["1_2", "1_3", "1_4"],
  sg_f: ["2_1", "3_1", "4_1"],
  sg_g: ["2_3", "2_4", "3_4"],
  sg_h: ["3_2", "4_2", "4_3"],
  sg_i: ["4_0", "5_0", "6_0"],
};

const SCORE_EXACT_LISTED = new Set(
  SCORE_EXACT_KEYS.map(([h, a]) => `${h}_${a}`),
);

/** Échelle des totaux de buts (identique au bookmaker : 0.5 → 5.5). */
const TOTAL_LINES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4.5, 5.5];
/** Totaux par équipe (0.5 → 2.5, comme 1xBet). */
const TEAM_TOTAL_LINES = [0.5, 1, 1.5, 2, 2.5];
/** Lignes « Résultat + Total » publiées par le book (1.5 → 5.5, comme les groupes 2663/2665). */
const RESULT_TOTAL_LINES = [1.5, 2.5, 3.5, 4.5, 5.5];
/** Combinaisons résultat utilisées par le book pour ce marché (groupes 1 et 2). */
const RESULT_TOTAL_COMBOS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "v1", label: "V1" },
  { key: "1x", label: "1X" },
  { key: "v2", label: "V2" },
  { key: "2x", label: "2X" },
];

/** Totaux de la 1re mi-temps. */
const HT_TOTAL_LINES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5];
/** Handicaps asiatiques (la ligne 0 est déjà couverte par « Handicap 0 »). */
const ASIAN_LINES = [-1.5, -1, 1, 1.5];
/**
 * Échelles de lignes réellement servies par le book (payload gameEvents du match 773342392).
 * Elles sont volontairement larges : seules les lignes effectivement cotées sont publiées,
 * les autres sont filtrées à la génération.
 */
const H2_TOTAL_LINES = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4.5];
const H2_HANDICAP_LINES = [-1.5, -1, 1, 1.5];
const CORNERS_TOTAL_LINES = [
  5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5,
];
const CORNERS_HANDICAP_LINES = [-2.5, -2, -1.5, -1, -0.5, 0.5, 1, 1.5, 2, 2.5];
const CARDS_TOTAL_LINES = [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5];
const CARDS_HANDICAP_LINES = [-1.5, -0.5, 0.5, 1.5];
const SHOTS_ON_TARGET_LINES = [
  5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5,
  14, 14.5,
];
const SHOTS_ON_TARGET_HANDICAP_LINES = [-5.5, -4.5, -3.5, -2.5, -1.5, 1.5, 2.5];
const SHOTS_TOTAL_LINES = [
  25.5, 26, 26.5, 27, 27.5, 28, 28.5, 29, 29.5, 30, 30.5, 31, 31.5,
];
const SHOTS_TOTAL_HANDICAP_LINES = [
  -8.5, -7.5, -6.5, -5.5, -4.5, -3.5, -2.5, -1.5, 1.5, 2.5,
];
const FOULS_TOTAL_LINES = [
  16.5, 17, 17.5, 18, 18.5, 19, 19.5, 20, 20.5, 21, 21.5, 22, 22.5, 23, 23.5,
  24, 24.5,
];
const FOULS_HANDICAP_LINES = [-3.5, -2.5, -1.5, 1.5, 2.5, 3.5];
const OFFSIDES_TOTAL_LINES = [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5];
const OFFSIDES_HANDICAP_LINES = [-2.5, -1.5, 1.5, 2.5];

/** 1.5 → « 1_5 », 1 → « 1 » : jeton utilisé dans les clés d'issues. */
function lineToken(line: number): string {
  return String(line).replace(".", "_");
}

/** -1.5 → « m1_5 », 1 → « p1 ». */
function asianToken(line: number): string {
  const prefix = line < 0 ? "m" : "p";
  return `${prefix}${lineToken(Math.abs(line))}`;
}

/** Ligne d'un handicap asiatique lue depuis sa clé d'issue. */
function asianLineOf(key: string): number | null {
  const m = /^ha_([mp])(\d+)(?:_(\d+))?_(?:home|away)$/.exec(key);
  if (!m) return null;
  const abs = m[3] ? Number(`${m[2]}.${m[3]}`) : Number(m[2]);
  return m[1] === "m" ? -abs : abs;
}

/** Ligne entière déjà atteinte : le bookmaker rembourse (push) le pari. */
function isExactLine(total: number, line: number | null): boolean {
  return line != null && Number.isInteger(line) && total === line;
}

/** Ligne d'un total de 2ème mi-temps (« h2_ou_1_5_over »). */
function h2TotalLineOf(key: string): number | null {
  const m = /^h2_ou_(\d+)(?:_(\d+))?_(?:over|under)$/.exec(key);
  if (!m) return null;
  return m[2] ? Number(`${m[1]}.${m[2]}`) : Number(m[1]);
}

/** Ligne d'un total de corners (« co_9_5_over »). */
function cornersTotalLineOf(key: string): number | null {
  const m = /^co_(\d+)(?:_(\d+))?_(?:over|under)$/.exec(key);
  if (!m) return null;
  return m[2] ? Number(`${m[1]}.${m[2]}`) : Number(m[1]);
}

/** Ligne des totals « cartons » (« cd_3_5_over ») et « tirs cadrés » (« sot_8_5_over »). */
function prefixedTotalLineOf(
  key: string,
  prefix: "cd" | "sot" | "st" | "fl",
): number | null {
  const m = new RegExp(`^${prefix}_(\\d+)(?:_(\\d+))?_(?:over|under)$`).exec(
    key,
  );
  if (!m) return null;
  return m[2] ? Number(`${m[1]}.${m[2]}`) : Number(m[1]);
}

/** Décompose une clé d'issue de statistiques : préfixe, ligne signée, côté. */
function splitStatKey(
  key: string,
): {
  prefix: string;
  line: number;
  side: "over" | "under" | "home" | "away";
} | null {
  const m = /^([a-z]+)_(m|p)?(\d+)(?:_(\d+))?_(over|under|home|away)$/.exec(
    key,
  );
  if (!m) return null;
  const intPart = Number(m[3]);
  const fracPart = m[4] ? Number(`0.${m[4]}`) : 0;
  const abs = intPart + fracPart;
  return {
    prefix: m[1],
    line: m[2] === "m" ? -abs : abs,
    side: m[5] as "over" | "under" | "home" | "away",
  };
}

/** Ligne d'un total lue depuis sa clé d'issue. */
function totalLineOf(key: string): number | null {
  const m = /^(?:ht_)?(?:ou|h|a)_(\d+)(?:_(\d+))?_(?:over|under)$/.exec(key);
  if (!m) return null;
  return m[2] ? Number(`${m[1]}.${m[2]}`) : Number(m[1]);
}

const MARKET_MAX_ODDS: Record<string, number> = {
  result: 34,
  dnb: 60,
  double_chance: 25,
  handicap_euro: 90,
  result_total: 100,
  result_btts: 100,
  result_total_lines: 60,
  total_three_way: 40,
  team_total_exact: 60,
  btts_total_lines: 60,
  team_goal_band: 60,
  score_group: 80,
  draw_with_goals: 40,
  ht_total_at_least: 40,
  h2_total_at_least: 40,
  ht_home_total: 60,
  ht_away_total: 60,
  ht_team_odd_even: 60,
  ht_both_teams_over: 60,
  ht_score_group: 60,
  h2_home_total: 60,
  h2_away_total: 60,
  h2_team_odd_even: 60,
  h2_both_teams_over: 60,
  h2_score_group: 60,
  home_first_goal_interval: 60,
  away_first_goal_interval: 60,
  home_last_goal_interval: 60,
  away_last_goal_interval: 60,
  nth_goal_interval: 60,
  goals_by_interval_exact: 60,
  result_total_exact: 60,
  btts_total_exact: 60,
  handicap_total: 60,
  ht_team_exact_goals: 60,
  ht_clean_sheet: 60,
  ht_btts_total: 60,
  ht_team_win_to_nil: 60,
  h2_team_exact_goals: 60,
  h2_clean_sheet: 60,
  h2_btts_total: 60,
  h2_team_win_to_nil: 60,
  goals_in_both_halves: 50,
  same_result_halves: 50,
  same_total_halves: 50,
  btts_both_halves: 50,
  team_wins_both_halves: 50,
  team_wins_a_half: 50,
  halves_total_combo: 50,
  odd_even_total_combo: 50,
  total_at_least: 50,
  btts_and_win: 50,
  team_scores_at_least: 50,
  dc_total: 50,
  result_odd_even: 50,
  team_total_odd_even: 50,
  both_teams_over_line: 50,
  ht_result_total: 50,
  h2_result_total: 50,
  ht_dc_total: 50,
  h2_dc_total: 50,
  goal_diff: 60,
  win_margin: 40,
  team_over_line: 40,
  team_scores_both_halves: 40,
  first_goal_interval: 60,
  last_goal_interval: 60,
  goal_in_interval: 60,
  team_goal_in_interval: 60,
  nth_goal_team: 60,
  score_after_goals: 60,
  ht_double_chance: 60,
  ht_btts: 60,
  ht_exact_goals: 60,
  ht_odd_even: 60,
  ht_handicap: 60,
  ht_team_total: 60,
  ht_score_exact: 60,
  h2_double_chance: 60,
  h2_btts: 60,
  h2_exact_goals: 60,
  h2_odd_even: 60,
  h2_handicap: 60,
  h2_team_total: 60,
  h2_score_exact: 60,
  winning_margin: 95,
  goal_range: 65,
  ht_result: 70,
  ht_total_ou: 50,
  ht_ft: 110,
  first_team_to_score: 60,
  highest_scoring_half: 50,
  total_exact: 90,
  score_exact: 120,
};

const DEFAULT_MAX_ODDS = 80;

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** Marge effective d'un marché = marge de base (avant-match ou live) × ratio de liquidité du marché. */
function effectiveMargin(
  market: string,
  baseMargin = marginOverround("result"),
  margins?: MarketMarginSettings,
): number {
  const m =
    margins ??
    (getAdminSettingSync("market_margins") as unknown as MarketMarginSettings);
  const ref = marginOverround("result", m);
  return (
    Math.round(baseMargin * (marginOverround(market, m) / ref) * 10000) / 10000
  );
}

/** Marché actif selon le catalogue admin (désactivé → exclu des cotes générées). */
function isMarketActive(key: string): boolean {
  if (RETIRED_MARKETS.includes(key)) return false;
  const catalog = normalizeMarketsCatalog(
    getAdminSettingSync("markets_catalog"),
  );
  return catalog.activeMarkets.includes(key);
}

/**
 * Snapshot unique du catalogue actif : évite de renormaliser les réglages admin
 * 116 fois par match (le coût dominant était devenu comparable au pricing lui-même).
 */
function activeMarketKeySet(): Set<string> {
  const catalog = normalizeMarketsCatalog(
    getAdminSettingSync("markets_catalog"),
  );
  const active = new Set<string>();
  for (const key of catalog.activeMarkets) {
    if (!RETIRED_MARKETS.includes(key)) active.add(key);
  }
  return active;
}

/** Empreinte du catalogue actif (pour les caches de comptage live). */
export function marketsCatalogFingerprint(): string {
  return [...activeMarketKeySet()].join(",");
}

/**
 * Cotes fixes non mutualisées enrichies par l'auto-calibrateur bayésien ML :
 * si un segment `(marché, tranche de cote)` dérive statistiquement au fil de
 * l'historique réglé, le multiplicateur appris ajuste automatiquement la marge.
 */
function exposureAdjustedOdds(
  market: string,
  _outcome: string,
  modelOdds: number,
  _bets?: BetLike[],
  skipMlCalibrator = false,
): number {
  void _outcome;
  void _bets;
  if (skipMlCalibrator) return modelOdds;
  const calMult = getCachedMarketCalibratorMultiplier(market, modelOdds);
  if (calMult === 1.0) return modelOdds;
  return round2(Math.max(1.01, modelOdds / calMult));
}

function htSymbol(htH: number, htA: number): "1" | "X" | "2" {
  return htH > htA ? "1" : htH === htA ? "X" : "2";
}

const w = {
  result: (o: string, h: number, a: number) =>
    o === "home" ? h > a : o === "away" ? a > h : h === a,
  dnb: (o: string, h: number, a: number) =>
    o === "home" ? h > a : o === "away" ? a > h : false,
  doubleChance: (o: string, h: number, a: number) =>
    o === "1X" ? h >= a : o === "X2" ? h <= a : h !== a,
  handicapEuro: (o: string, h: number, a: number) => {
    const m = /^he_(m|p)(\d+)_(home|draw|away)$/.exec(o);
    if (!m) return false;
    const sign = m[1] === "m" ? -1 : 1;
    const hcap = sign * Number(m[2]);
    const adjDiff = h + hcap - a;
    if (m[3] === "home") return adjDiff > 0;
    if (m[3] === "draw") return adjDiff === 0;
    return adjDiff < 0;
  },
  totalOU: (o: string, h: number, a: number) => {
    const line = totalLineOf(o);
    if (line == null) return false;
    // Ligne entière (1, 2, 3…) : remboursement sur le total exact (isVoid du marché).
    return o.endsWith("_over") ? h + a > line : h + a < line;
  },
  /** Handicap asiatique : la ligne est appliquée à l'équipe 1 (issue `home`) ou 2 (`away`). */
  asianHandicap: (o: string, h: number, a: number) => {
    const line = asianLineOf(o);
    if (line == null) return false;
    const diff = h + line - a;
    if (diff === 0) return false; // remboursé : aucune issue gagnante
    return o.endsWith("_home") ? diff > 0 : diff < 0;
  },
  btts: (o: string, h: number, a: number) => (h > 0 && a > 0) === (o === "oui"),
  /**
   * Combinaison « résultat + les deux équipes marquent ». Le book cote chaque combinaison en
   * deux issues **exclusives** (« … – Oui » et « … – Non ») : `_no` gagne dès que la
   * combinaison ne se réalise pas, et non seulement quand l'équipe gagne sans encaisser.
   */
  resultBtts: (o: string, h: number, a: number) => {
    const both = h > 0 && a > 0;
    const hit = o.startsWith("home")
      ? h > a
      : o.startsWith("away")
        ? a > h
        : h === a;
    return o.endsWith("_yes") ? hit && both : !(hit && both);
  },
  /**
   * « Résultat + Total » multi-lignes, tel que le book le cote : chaque combinaison
   * (V1 · 1X · V2 · 2X) × ligne × sens (Plus/Moins) est une issue binaire Oui/Non, le Non
   * étant la négation exacte de l'Oui. Aucune ligne entière : jamais de remboursement.
   */
  resultTotalLine: (o: string, h: number, a: number) => {
    const m = /^rt_(v1|1x|v2|2x)_(\d+)_(\d+)_(tp|tm)_(oui|non)$/.exec(o);
    if (!m) return false;
    const line = Number(`${m[2]}.${m[3]}`);
    const combo = m[1];
    const hit =
      combo === "v1"
        ? h > a
        : combo === "1x"
          ? h >= a
          : combo === "v2"
            ? a > h
            : a >= h;
    const side = m[4] === "tp" ? h + a > line : h + a < line;
    return m[5] === "oui" ? hit && side : !(hit && side);
  },
  /** Total 3 issues : Plus / Exact / Moins sur une ligne entière (book « Total 3 Issues »). */
  totalThreeWay: (o: string, h: number, a: number) => {
    const m = /^t3_(\d+)_(p|e|m)$/.exec(o);
    if (!m) return false;
    const line = Number(m[1]);
    const tot = h + a;
    return m[2] === "p" ? tot > line : m[2] === "e" ? tot === line : tot < line;
  },
  /** Nombre exact de buts d'une équipe (0 · 1 · 2 · 3 · 4+). */
  teamGoalsExact: (o: string, h: number, a: number) => {
    const m = /^tt_(h|a)_(\d+|4p)$/.exec(o);
    if (!m) return false;
    const goals = m[1] === "h" ? h : a;
    return m[2] === "4p" ? goals >= 4 : goals === Number(m[2]);
  },
  /** Les deux marquent **et** total au-dessus/en-dessous d'une ligne, en Oui/Non exclusifs. */
  bttsPlusTotal: (o: string, h: number, a: number) => {
    const m = /^bt_(\d+)_(\d+)_(p|m)_(oui|non)$/.exec(o);
    if (!m) return false;
    const line = Number(`${m[1]}.${m[2]}`);
    const both = h > 0 && a > 0;
    const side = m[3] === "p" ? h + a > line : h + a < line;
    return m[4] === "oui" ? both && side : !(both && side);
  },
  /** Bande de buts d'une équipe : 0-1 · 2-3 · 4+, en Oui/Non exclusifs. */
  teamGoalBand: (o: string, h: number, a: number) => {
    const m = /^tgb_(h|a)_(0_1|2_3|4p)_(oui|non)$/.exec(o);
    if (!m) return false;
    const goals = m[1] === "h" ? h : a;
    const hit =
      m[2] === "0_1"
        ? goals <= 1
        : m[2] === "2_3"
          ? goals >= 2 && goals <= 3
          : goals >= 4;
    return m[3] === "oui" ? hit : !hit;
  },
  /** Au moins un but dans chaque mi-temps. */
  goalsInBothHalves: (
    o: string,
    h: number,
    a: number,
    tl: MatchTimelineStats,
  ) => {
    const ht = tl.htHome + tl.htAway;
    const h2 = h + a - ht;
    const hit = ht > 0 && h2 > 0;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Même résultat (1/N/2) dans les deux mi-temps. */
  sameResultHalves: (
    o: string,
    h: number,
    a: number,
    tl: MatchTimelineStats,
  ) => {
    const res = (x: number, y: number) => (x > y ? 1 : x === y ? 0 : -1);
    const hit = res(tl.htHome, tl.htAway) === res(h - tl.htHome, a - tl.htAway);
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Même nombre de buts dans les deux mi-temps. */
  sameTotalHalves: (
    o: string,
    h: number,
    a: number,
    tl: MatchTimelineStats,
  ) => {
    const ht = tl.htHome + tl.htAway;
    const hit = ht === h + a - ht;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Les deux équipes marquent dans chacune des deux mi-temps. */
  bttsBothHalves: (o: string, h: number, a: number, tl: MatchTimelineStats) => {
    const hit =
      tl.htHome > 0 && tl.htAway > 0 && h - tl.htHome > 0 && a - tl.htAway > 0;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Une équipe gagne les deux mi-temps. */
  teamWinsBothHalves: (
    o: string,
    h: number,
    a: number,
    tl: MatchTimelineStats,
  ) => {
    const side = o.startsWith("twbh_h") ? "h" : "a";
    const htWin = side === "h" ? tl.htHome > tl.htAway : tl.htAway > tl.htHome;
    const h2Win =
      side === "h"
        ? h - tl.htHome > a - tl.htAway
        : a - tl.htAway > h - tl.htHome;
    const hit = htWin && h2Win;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Une équipe gagne au moins une mi-temps. */
  teamWinsAHalf: (o: string, h: number, a: number, tl: MatchTimelineStats) => {
    const side = o.startsWith("twah_h") ? "h" : "a";
    const htWin = side === "h" ? tl.htHome > tl.htAway : tl.htAway > tl.htHome;
    const h2Win =
      side === "h"
        ? h - tl.htHome > a - tl.htAway
        : a - tl.htAway > h - tl.htHome;
    const hit = htWin || h2Win;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Total pair/impair combiné à Plus/Moins 2,5. */
  oddEvenTotalCombo: (o: string, h: number, a: number) => {
    const m = /^oet_(pair|impair)_(tp|tm)$/.exec(o);
    if (!m) return false;
    const par = (h + a) % 2 === 0 ? "pair" : "impair";
    const side = m[2] === "tp" ? h + a > 2.5 : h + a < 2.5;
    return m[1] === par && side;
  },
  /** Au moins N buts dans le match. */
  totalAtLeast: (o: string, h: number, a: number) => {
    const m = /^tal_(\d)_plus$/.exec(o);
    return m ? h + a >= Number(m[1]) : false;
  },
  /** Les deux marquent et une équipe donnée gagne. */
  bttsAndWin: (o: string, h: number, a: number) => {
    if (!(h > 0 && a > 0)) return false;
    return o === "bw_home" ? h > a : o === "bw_away" ? a > h : h === a;
  },
  /** Nombre de buts de chaque mi-temps (0 · 1 · 2+). */
  halvesCombo: (o: string, h: number, a: number, tl: MatchTimelineStats) => {
    const m = /^htc_(\d)_(\d)$/.exec(o);
    if (!m) return false;
    const bucket = (n: number) => (n >= 2 ? 2 : n);
    const ht = tl.htHome + tl.htAway;
    return bucket(ht) === Number(m[1]) && bucket(h + a - ht) === Number(m[2]);
  },
  /** Une équipe marque 2 buts ou plus. */
  teamScoresAtLeast: (o: string, h: number, a: number) => {
    const m = /^ts(\d)_([ha])_(oui|non)$/.exec(o);
    if (!m) return false;
    const goals = m[2] === "h" ? h : a;
    const hit = goals >= Number(m[1]);
    return m[3] === "oui" ? hit : !hit;
  },
  /** Double chance + total (au-dessus) sur une ligne. */
  dcTotal: (o: string, h: number, a: number) => {
    const m = /^dct_(\d+)_(\d+)_(1x|12|x2)$/.exec(o);
    if (!m) return false;
    const line = Number(`${m[1]}.${m[2]}`);
    const dc = m[3];
    const dcHit = dc === "1x" ? h >= a : dc === "12" ? h !== a : a >= h;
    return dcHit && h + a > line;
  },
  /** Résultat (1/N/2) + parité du total de buts. */
  resultOddEven: (o: string, h: number, a: number) => {
    const m = /^roe_(home|draw|away)_(pair|impair)$/.exec(o);
    if (!m) return false;
    const res = h > a ? "home" : h === a ? "draw" : "away";
    const par = (h + a) % 2 === 0 ? "pair" : "impair";
    return m[1] === res && m[2] === par;
  },
  /** Parité du total de buts d'une équipe. */
  teamOddEven: (o: string, h: number, a: number) => {
    const m = /^ttoe_([ha])_(pair|impair)$/.exec(o);
    if (!m) return false;
    const goals = m[1] === "h" ? h : a;
    return m[2] === "pair" ? goals % 2 === 0 : goals % 2 === 1;
  },
  /** Les deux équipes dépassent la même ligne de buts. */
  bothTeamsOver: (o: string, h: number, a: number) => {
    const m = /^btol_(\d+)_(\d+)_(oui|non)$/.exec(o);
    if (!m) return false;
    const line = Number(`${m[1]}.${m[2]}`);
    const hit = h > line && a > line;
    return m[3] === "oui" ? hit : !hit;
  },
  /** Écart de buts exact (0 · ±1 · ±2 · ±3 et plus). */
  goalDiff: (o: string, h: number, a: number) => {
    const d = h - a;
    switch (o) {
      case "gd_0":
        return d === 0;
      case "gd_p1":
        return d === 1;
      case "gd_p2":
        return d === 2;
      case "gd_p3p":
        return d >= 3;
      case "gd_m1":
        return d === -1;
      case "gd_m2":
        return d === -2;
      case "gd_m3p":
        return d <= -3;
      default:
        return false;
    }
  },
  /** Marge de victoire (nul · V1 par 1 · V1 par 2+ · V2 par 1 · V2 par 2+). */
  winMargin: (o: string, h: number, a: number) => {
    const d = h - a;
    if (o === "wm_draw") return d === 0;
    if (o === "wm_h1") return d === 1;
    if (o === "wm_h2p") return d >= 2;
    if (o === "wm_a1") return d === -1;
    return d <= -2;
  },
  /** Une équipe dépasse une ligne de buts, en Oui/Non exclusifs. */
  teamOverLine: (o: string, h: number, a: number) => {
    const m = /^bto_([ha])_(\d+)_(\d+)_(oui|non)$/.exec(o);
    if (!m) return false;
    const line = Number(`${m[2]}.${m[3]}`);
    const goals = m[1] === "h" ? h : a;
    const hit = goals > line;
    return m[4] === "oui" ? hit : !hit;
  },
  /** Une équipe marque dans les deux mi-temps. */
  teamScoresBothHalves: (
    o: string,
    h: number,
    a: number,
    tl: MatchTimelineStats,
  ) => {
    const hh = o.startsWith("tsbh_h") ? tl.htHome : tl.htAway;
    const second = o.startsWith("tsbh_h") ? h - tl.htHome : a - tl.htAway;
    const hit = hh > 0 && second > 0;
    return o.endsWith("_oui") ? hit : !hit;
  },
  /** Groupes de scores exacts publiés par le book (0-0 ou 1-0 ou 0-1, etc.). */
  scoreGroup: (o: string, h: number, a: number) => {
    const set = SCORE_GROUPS[o];
    if (!set) return false;
    return set.includes(`${h}_${a}`);
  },
  /** Match nul avec buts (1-1, 2-2, 3-3…). */
  drawWithGoals: (o: string, h: number, a: number) =>
    o === "oui" ? h === a && h > 0 : !(h === a && h > 0),
  /** Double chance + les deux équipes marquent (même convention Oui = négation de Non). */
  dcBtts: (o: string, h: number, a: number) => {
    const both = h > 0 && a > 0;
    const dc = o.slice(0, 2);
    const hit = dc === "1X" ? h >= a : dc === "12" ? h !== a : a >= h;
    return o.endsWith("_yes") ? hit && both : !(hit && both);
  },
  winningMargin: (o: string, h: number, a: number) => {
    const diff = h - a;
    switch (o) {
      case "h_1":
        return diff === 1;
      case "h_2":
        return diff === 2;
      case "h_3p":
        return diff >= 3;
      case "draw":
        return diff === 0;
      case "a_1":
        return diff === -1;
      case "a_2":
        return diff === -2;
      case "a_3p":
        return diff <= -3;
      default:
        return false;
    }
  },
  goalRange: (o: string, h: number, a: number) => {
    const tot = h + a;
    if (o === "0_1") return tot <= 1;
    if (o === "2_3") return tot >= 2 && tot <= 3;
    if (o === "4_5") return tot >= 4 && tot <= 5;
    if (o === "6p") return tot >= 6;
    return false;
  },
  htResult: (o: string, _h: number, _a: number, tl: MatchTimelineStats) =>
    o === "home"
      ? tl.htHome > tl.htAway
      : o === "away"
        ? tl.htAway > tl.htHome
        : tl.htHome === tl.htAway,
  htTotalOU: (o: string, _h: number, _a: number, tl: MatchTimelineStats) => {
    const line = totalLineOf(o);
    if (line == null) return false;
    const tot = tl.htHome + tl.htAway;
    return o.endsWith("_over") ? tot > line : tot < line;
  },
  htFt: (o: string, h: number, a: number, tl: MatchTimelineStats) => {
    const expected = `${htSymbol(tl.htHome, tl.htAway)}_${htSymbol(h, a)}`;
    return o === expected;
  },
  firstScorer: (o: string, _h: number, _a: number, tl: MatchTimelineStats) =>
    o === tl.firstScorer,
  highestHalf: (o: string, _h: number, _a: number, tl: MatchTimelineStats) => {
    const g1 = tl.htHome + tl.htAway;
    const g2 = tl.h2Home + tl.h2Away;
    if (o === "h1") return g1 > g2;
    if (o === "equal") return g1 === g2;
    if (o === "h2") return g2 > g1;
    return false;
  },
  oddEven: (o: string, h: number, a: number) =>
    ((h + a) % 2 === 0) === (o === "pair"),
  totalExact: (o: string, h: number, a: number) =>
    o === "5+" ? h + a >= 5 : h + a === Number(o),
  scoreExact: (o: string, h: number, a: number) => {
    if (o === "other") return !SCORE_EXACT_LISTED.has(`${h}_${a}`);
    return o === `${h}_${a}`;
  },
  toNil: (side: "home" | "away") => (o: string, h: number, a: number) => {
    const won = side === "home" ? h > a && a === 0 : a > h && h === 0;
    return won === (o === "oui");
  },
  teamTotal: (side: "h" | "a") => (o: string, h: number, a: number) => {
    if (!o.startsWith(`${side}_`)) return false;
    const line = totalLineOf(o);
    if (line == null) return false;
    const goals = side === "h" ? h : a;
    return o.endsWith("_over") ? goals > line : goals < line;
  },
  cleanSheet: (side: "home" | "away") => (o: string, h: number, a: number) => {
    const cs = side === "home" ? a === 0 : h === 0;
    return cs === (o === "oui");
  },
  resultOver25: (o: string, h: number, a: number) => {
    if (o === "under") return h + a <= 2;
    const over = h + a >= 3;
    if (o === "home_over") return over && h > a;
    if (o === "draw_over") return over && h === a;
    return over && a > h;
  },
};

const MARKETS: MarketDef[] = [
  {
    key: "result",
    label: "1x2",
    short: "1x2",
    category: "main",
    partition: true,
    outcomes: (h, a) => [
      { key: "home", label: `V1 ${h}`, short: "V1" },
      { key: "draw", label: "X", short: "X" },
      { key: "away", label: `V2 ${a}`, short: "V2" },
    ],
    win: (o, h, a) => w.result(o, h, a),
  },
  {
    key: "double_chance",
    label: "Double chance",
    short: "1X · 12 · 2X",
    category: "main",
    partition: false,
    outcomes: (h, a) => [
      { key: "1X", label: `1X`, short: "1X" },
      { key: "12", label: `12`, short: "12" },
      { key: "X2", label: `2X`, short: "2X" },
    ],
    win: (o, h, a) => w.doubleChance(o, h, a),
  },
  {
    key: "dnb",
    label: "Handicap 0",
    short: "Handicap 0",
    category: "main",
    partition: true,
    conditionalPartition: true,
    liveCloseMinute: 75,
    outcomes: (h, a) => [
      { key: "home", label: `Handicap 1 0 — ${h}`, short: "Handicap 1 0" },
      { key: "away", label: `Handicap 2 0 — ${a}`, short: "Handicap 2 0" },
    ],
    win: (o, h, a) => w.dnb(o, h, a),
    isVoid: (_o, h, a) => h === a,
  },
  {
    key: "handicap_euro",
    label: "Handicap européen",
    short: "Handicap euro.",
    category: "main",
    partition: false,
    outcomes: (h, a) => [
      {
        key: "he_m1_home",
        label: `Handicap européen 0:1 V1 — ${h}`,
        short: "V1",
      },
      { key: "he_m1_draw", label: "Handicap européen 0:1 X", short: "X" },
      {
        key: "he_m1_away",
        label: `Handicap européen 0:1 V2 — ${a}`,
        short: "V2",
      },
      {
        key: "he_p1_home",
        label: `Handicap européen 1:0 V1 — ${h}`,
        short: "V1",
      },
      { key: "he_p1_draw", label: "Handicap européen 1:0 X", short: "X" },
      {
        key: "he_p1_away",
        label: `Handicap européen 1:0 V2 — ${a}`,
        short: "V2",
      },
      {
        key: "he_m2_home",
        label: `Handicap européen 0:2 V1 — ${h}`,
        short: "V1",
      },
      { key: "he_m2_draw", label: "Handicap européen 0:2 X", short: "X" },
      {
        key: "he_m2_away",
        label: `Handicap européen 0:2 V2 — ${a}`,
        short: "V2",
      },
      {
        key: "he_p2_home",
        label: `Handicap européen 2:0 V1 — ${h}`,
        short: "V1",
      },
      { key: "he_p2_draw", label: "Handicap européen 2:0 X", short: "X" },
      {
        key: "he_p2_away",
        label: `Handicap européen 2:0 V2 — ${a}`,
        short: "V2",
      },
    ],
    rows: () => [
      { label: " 0:1", keys: ["he_m1_home", "he_m1_draw", "he_m1_away"] },
      { label: " 1:0", keys: ["he_p1_home", "he_p1_draw", "he_p1_away"] },
      { label: " 0:2", keys: ["he_m2_home", "he_m2_draw", "he_m2_away"] },
      { label: " 2:0", keys: ["he_p2_home", "he_p2_draw", "he_p2_away"] },
    ],
    win: (o, h, a) => w.handicapEuro(o, h, a),
  },
  {
    key: "handicap_asian",
    label: "Handicap",
    short: "Handicap",
    category: "main",
    partition: false,
    outcomes: (h, a) =>
      ASIAN_LINES.flatMap((line) => {
        const token = asianToken(line);
        // La ligne s'applique à l'équipe 1 : la colonne « 2 » porte le handicap miroir,
        // comme chez le bookmaker (V1 −1.5 face à V2 +1.5).
        const homeSign = line > 0 ? `+${line}` : String(line);
        const awaySign = line > 0 ? `-${line}` : `+${Math.abs(line)}`;
        return [
          {
            key: `ha_${token}_home`,
            label: `Handicap ${homeSign} : V1 ${h}`,
            short: `V1 ${homeSign}`,
          },
          {
            key: `ha_${token}_away`,
            label: `Handicap ${awaySign} : V2 ${a}`,
            short: `V2 ${awaySign}`,
          },
        ];
      }),
    rows: () =>
      ASIAN_LINES.map((line) => {
        const token = asianToken(line);
        return {
          label: line > 0 ? `+${line}` : String(line),
          keys: [`ha_${token}_home`, `ha_${token}_away`],
        };
      }),
    win: (o, h, a) => w.asianHandicap(o, h, a),
    isVoid: (o, h, a) => {
      const line = asianLineOf(o);
      return line != null && h + line - a === 0;
    },
  },
  {
    key: "total_ou",
    label: "Total",
    short: "Total",
    category: "main",
    partition: false,
    outcomes: () =>
      TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `ou_${token}_over` as const,
            label: `Total : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `ou_${token}_under` as const,
            label: `Total : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`ou_${token}_over`, `ou_${token}_under`],
        };
      }),
    win: (o, h, a) => w.totalOU(o, h, a),
    isVoid: (o, h, a) => isExactLine(h + a, totalLineOf(o)),
  },
  {
    key: "btts",
    label: "Les deux équipes vont marquer",
    short: "Les 2 marquent",
    category: "main",
    partition: true,
    outcomes: () => [
      {
        key: "oui",
        label: "Les deux équipes vont marquer : Oui",
        short: "Oui",
      },
      {
        key: "non",
        label: "Les deux équipes vont marquer : Non",
        short: "Non",
      },
    ],
    win: (o, h, a) => w.btts(o, h, a),
  },
  {
    key: "result_total",
    label: "Résultat + Total 2.5",
    short: "1x2 + Total",
    category: "main",
    partition: true,
    outcomes: (h, a) => [
      { key: "home_over", label: `V1 ${h} et TP 2.5`, short: "V1 et TP 2.5" },
      { key: "draw_over", label: "X et TP 2.5", short: "X et TP 2.5" },
      { key: "away_over", label: `V2 ${a} et TP 2.5`, short: "V2 et TP 2.5" },
      { key: "under", label: "Total : Moins de 2.5", short: "TM 2.5" },
    ],
    win: (o, h, a) => w.resultOver25(o, h, a),
  },
  {
    key: "result_btts",
    label: "Résultat et les deux équipes vont marquer",
    short: "1x2 + Les 2 marquent",
    category: "main",
    // Chaque combinaison est cotée « Oui » / « Non » : les six issues ne sont pas exclusives.
    partition: false,
    outcomes: (h, a) => [
      {
        key: "home_yes",
        label: `V1 ${h} et les deux marquent : Oui`,
        short: "V1 et Oui",
      },
      {
        key: "home_no",
        label: `V1 ${h} et les deux marquent : Non`,
        short: "V1 et Non",
      },
      {
        key: "draw_yes",
        label: "X et les deux marquent : Oui",
        short: "X et Oui",
      },
      {
        key: "draw_no",
        label: "X et les deux marquent : Non",
        short: "X et Non",
      },
      {
        key: "away_yes",
        label: `V2 ${a} et les deux marquent : Oui`,
        short: "V2 et Oui",
      },
      {
        key: "away_no",
        label: `V2 ${a} et les deux marquent : Non`,
        short: "V2 et Non",
      },
    ],
    win: (o, h, a) => w.resultBtts(o, h, a),
  },
  {
    key: "dc_btts",
    label: "Double chance et les deux équipes vont marquer",
    short: "DC + Les 2 marquent",
    category: "main",
    // Les combinaisons ne sont pas exclusives : chaque ligne a son Oui et son Non.
    partition: false,
    outcomes: () => [
      {
        key: "1X_yes",
        label: "1X et les deux marquent : Oui",
        short: "1X et Oui",
      },
      {
        key: "1X_no",
        label: "1X et les deux marquent : Non",
        short: "1X et Non",
      },
      {
        key: "12_yes",
        label: "12 et les deux marquent : Oui",
        short: "12 et Oui",
      },
      {
        key: "12_no",
        label: "12 et les deux marquent : Non",
        short: "12 et Non",
      },
      {
        key: "X2_yes",
        label: "X2 et les deux marquent : Oui",
        short: "X2 et Oui",
      },
      {
        key: "X2_no",
        label: "X2 et les deux marquent : Non",
        short: "X2 et Non",
      },
    ],
    win: (o, h, a) => w.dcBtts(o, h, a),
  },
  ...halfPeriodMarkets(),
  ...goalTimingMarkets(),
  {
    key: "result_total_exact",
    label: "Résultat + Nombre exact de buts",
    short: "Résultat + Total exact",
    category: "scores",
    partition: false,
    outcomes: (home, away) =>
      [
        ["home", home],
        ["draw", "Match nul"],
        ["away", away],
      ].flatMap(([k, lab]) =>
        ["0", "1", "2", "3", "4p"].map((n) => ({
          key: `rte_${k}_${n}`,
          label: `${lab} et ${n === "4p" ? "4 buts ou plus" : `${n} but(s)`} dans le match`,
          short: `${lab} + ${n === "4p" ? "4+" : n}`,
        })),
      ),
    win: (o, h, a) => {
      const m = /^rte_(home|draw|away)_(\d|4p)$/.exec(o);
      if (!m) return false;
      const res = h > a ? "home" : h === a ? "draw" : "away";
      const tot = h + a;
      const totalOk = m[2] === "4p" ? tot >= 4 : tot === Number(m[2]);
      return m[1] === res && totalOk;
    },
  },
  {
    key: "btts_total_exact",
    label: "Les deux marquent + Nombre exact de buts",
    short: "2 marquent + Total exact",
    category: "main",
    partition: false,
    outcomes: () =>
      ["2", "3", "4", "5", "6p"].map((n) => ({
        key: `bte_${n}`,
        label: `Les deux marquent et ${n === "6p" ? "6 buts ou plus" : `${n} buts`}`,
        short: `2M + ${n === "6p" ? "6+" : n}`,
      })),
    win: (o, h, a) => {
      const m = /^bte_(\d|6p)$/.exec(o);
      if (!m) return false;
      if (!(h > 0 && a > 0)) return false;
      const tot = h + a;
      return m[1] === "6p" ? tot >= 6 : tot === Number(m[1]);
    },
  },
  {
    key: "handicap_total",
    label: "Handicap européen + Total 2,5",
    short: "Handicap + Total",
    category: "main",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "hct_h_m1_tp",
        label: `${home} (−1) et plus de 2,5 buts`,
        short: "V1 (−1) + TP 2,5",
      },
      {
        key: "hct_h_m1_tm",
        label: `${home} (−1) et moins de 2,5 buts`,
        short: "V1 (−1) + TM 2,5",
      },
      {
        key: "hct_a_m1_tp",
        label: `${away} (−1) et plus de 2,5 buts`,
        short: "V2 (−1) + TP 2,5",
      },
      {
        key: "hct_a_m1_tm",
        label: `${away} (−1) et moins de 2,5 buts`,
        short: "V2 (−1) + TM 2,5",
      },
    ],
    win: (o, h, a) => {
      const m = /^hct_([ha])_m1_(tp|tm)$/.exec(o);
      if (!m) return false;
      const hit = m[1] === "h" ? h - 1 > a : a - 1 > h;
      const side = m[2] === "tp" ? h + a > 2.5 : h + a < 2.5;
      return hit && side;
    },
  },
  {
    key: "goals_in_both_halves",
    label: "Au moins un but dans chaque mi-temps",
    short: "But dans les 2 MT",
    category: "halftime",
    partition: true,
    outcomes: () => [
      {
        key: "gib_oui",
        label: "Au moins un but dans chaque mi-temps : Oui",
        short: "Oui",
      },
      {
        key: "gib_non",
        label: "Au moins un but dans chaque mi-temps : Non",
        short: "Non",
      },
    ],
    win: (o, h, a, tl) => w.goalsInBothHalves(o, h, a, tl),
    splitProb: (o, s) => {
      const hit = (1 - gridNoGoal(s.htGrid)) * (1 - gridNoGoal(s.h2Grid));
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "same_result_halves",
    label: "Même résultat dans les deux mi-temps",
    short: "Même résultat 2 MT",
    category: "halftime",
    partition: true,
    outcomes: () => [
      {
        key: "srh_oui",
        label: "Même résultat (1/N/2) dans les deux mi-temps : Oui",
        short: "Oui",
      },
      {
        key: "srh_non",
        label: "Même résultat (1/N/2) dans les deux mi-temps : Non",
        short: "Non",
      },
    ],
    win: (o, h, a, tl) => w.sameResultHalves(o, h, a, tl),
    splitProb: (o, s) => {
      const resProb = (grid: number[][], kind: "h" | "d" | "a") =>
        gridSum(grid, (h, a) =>
          kind === "h" ? h > a : kind === "d" ? h === a : a > h,
        );
      const hit = (["h", "d", "a"] as const).reduce(
        (acc, k) => acc + resProb(s.htGrid, k) * resProb(s.h2Grid, k),
        0,
      );
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "same_total_halves",
    label: "Même nombre de buts dans les deux mi-temps",
    short: "Même total 2 MT",
    category: "halftime",
    partition: true,
    outcomes: () => [
      {
        key: "sth_oui",
        label: "Même nombre de buts dans les deux mi-temps : Oui",
        short: "Oui",
      },
      {
        key: "sth_non",
        label: "Même nombre de buts dans les deux mi-temps : Non",
        short: "Non",
      },
    ],
    win: (o, h, a, tl) => w.sameTotalHalves(o, h, a, tl),
    splitProb: (o, s) => {
      const maxK = 8;
      let hit = 0;
      for (let k = 0; k <= maxK; k++) {
        hit +=
          gridSum(s.htGrid, (h, a) => h + a === k) *
          gridSum(s.h2Grid, (h, a) => h + a === k);
      }
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "btts_both_halves",
    label: "Les deux marquent dans les deux mi-temps",
    short: "2 marquent / 2 MT",
    category: "halftime",
    partition: true,
    outcomes: () => [
      {
        key: "bbh_oui",
        label: "Les deux équipes marquent dans chaque mi-temps : Oui",
        short: "Oui",
      },
      {
        key: "bbh_non",
        label: "Les deux équipes marquent dans chaque mi-temps : Non",
        short: "Non",
      },
    ],
    win: (o, h, a, tl) => w.bttsBothHalves(o, h, a, tl),
    splitProb: (o, s) => {
      const hit = gridBtts(s.htGrid) * gridBtts(s.h2Grid);
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "team_wins_both_halves",
    label: "Une équipe gagne les deux mi-temps",
    short: "Gagne les 2 MT",
    category: "halftime",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "twbh_h_oui",
        label: `${home} gagne les deux mi-temps : Oui`,
        short: "V1 Oui",
      },
      {
        key: "twbh_h_non",
        label: `${home} gagne les deux mi-temps : Non`,
        short: "V1 Non",
      },
      {
        key: "twbh_a_oui",
        label: `${away} gagne les deux mi-temps : Oui`,
        short: "V2 Oui",
      },
      {
        key: "twbh_a_non",
        label: `${away} gagne les deux mi-temps : Non`,
        short: "V2 Non",
      },
    ],
    win: (o, h, a, tl) => w.teamWinsBothHalves(o, h, a, tl),
    splitProb: (o, s) => {
      const side = o.startsWith("twbh_h") ? "h" : "a";
      const hit = gridWinProb(s.htGrid, side) * gridWinProb(s.h2Grid, side);
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "team_wins_a_half",
    label: "Une équipe gagne au moins une mi-temps",
    short: "Gagne une MT",
    category: "halftime",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "twah_h_oui",
        label: `${home} gagne au moins une mi-temps : Oui`,
        short: "V1 Oui",
      },
      {
        key: "twah_h_non",
        label: `${home} gagne au moins une mi-temps : Non`,
        short: "V1 Non",
      },
      {
        key: "twah_a_oui",
        label: `${away} gagne au moins une mi-temps : Oui`,
        short: "V2 Oui",
      },
      {
        key: "twah_a_non",
        label: `${away} gagne au moins une mi-temps : Non`,
        short: "V2 Non",
      },
    ],
    win: (o, h, a, tl) => w.teamWinsAHalf(o, h, a, tl),
    splitProb: (o, s) => {
      const side = o.startsWith("twah_h") ? "h" : "a";
      const p1 = gridWinProb(s.htGrid, side);
      const p2 = gridWinProb(s.h2Grid, side);
      const hit = 1 - (1 - p1) * (1 - p2);
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "halves_total_combo",
    label: "Buts par mi-temps (0 · 1 · 2+)",
    short: "Buts par MT (combo)",
    category: "halftime",
    partition: false,
    outcomes: () => {
      const lab = (n: number) => (n === 2 ? "2+" : String(n));
      return [0, 1, 2].flatMap((i) =>
        [0, 1, 2].map((j) => ({
          key: `htc_${i}_${j}`,
          label: `1ère MT ${lab(i)} but(s) et 2ème MT ${lab(j)} but(s)`,
          short: `${lab(i)} / ${lab(j)}`,
        })),
      );
    },
    win: (o, h, a, tl) => w.halvesCombo(o, h, a, tl),
    splitProb: (o, s) => {
      const m = /^htc_(\d)_(\d)$/.exec(o);
      if (!m) return 0;
      const bucket = (grid: number[][], n: number) =>
        n === 2
          ? 1 - gridSum(grid, (h, a) => h + a <= 1)
          : gridSum(grid, (h, a) => h + a === n);
      return bucket(s.htGrid, Number(m[1])) * bucket(s.h2Grid, Number(m[2]));
    },
  },
  {
    key: "odd_even_total_combo",
    label: "Pair/Impair + Total 2,5",
    short: "Pair/Impair + Total",
    category: "goals",
    partition: false,
    outcomes: () => [
      {
        key: "oet_pair_tp",
        label: "Total pair et plus de 2,5 buts",
        short: "Pair + TP 2,5",
      },
      {
        key: "oet_pair_tm",
        label: "Total pair et moins de 2,5 buts",
        short: "Pair + TM 2,5",
      },
      {
        key: "oet_impair_tp",
        label: "Total impair et plus de 2,5 buts",
        short: "Impair + TP 2,5",
      },
      {
        key: "oet_impair_tm",
        label: "Total impair et moins de 2,5 buts",
        short: "Impair + TM 2,5",
      },
    ],
    win: (o, h, a) => w.oddEvenTotalCombo(o, h, a),
  },
  {
    key: "total_at_least",
    label: "Au moins N buts",
    short: "Au moins N buts",
    category: "goals",
    partition: false,
    outcomes: () =>
      [1, 2, 3, 4].map((n) => ({
        key: `tal_${n}_plus`,
        label: `Au moins ${n} but(s) dans le match`,
        short: `${n}+ buts`,
      })),
    win: (o, h, a) => w.totalAtLeast(o, h, a),
  },
  {
    key: "btts_and_win",
    label: "Les deux marquent et une équipe gagne",
    short: "2 marquent + vainqueur",
    category: "main",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "bw_home",
        label: `Les deux marquent et ${home} gagne`,
        short: `2M + ${home}`,
      },
      {
        key: "bw_draw",
        label: "Les deux marquent et match nul",
        short: "2M + Nul",
      },
      {
        key: "bw_away",
        label: `Les deux marquent et ${away} gagne`,
        short: `2M + ${away}`,
      },
    ],
    win: (o, h, a) => w.bttsAndWin(o, h, a),
  },
  {
    key: "team_scores_at_least",
    label: "Une équipe marque N buts ou plus",
    short: "Équipe N+ buts",
    category: "teams",
    partition: false,
    outcomes: (home, away) =>
      [2, 3].flatMap((n) =>
        (["h", "a"] as const).flatMap((side) => {
          const team = side === "h" ? home : away;
          return [
            {
              key: `ts${n}_${side}_oui`,
              label: `${team} marque ${n} buts ou plus : Oui`,
              short: `${side === "h" ? "V1" : "V2"} ${n}+ Oui`,
            },
            {
              key: `ts${n}_${side}_non`,
              label: `${team} marque ${n} buts ou plus : Non`,
              short: `${side === "h" ? "V1" : "V2"} ${n}+ Non`,
            },
          ];
        }),
      ),
    win: (o, h, a) => w.teamScoresAtLeast(o, h, a),
  },
  {
    key: "dc_total",
    label: "Double chance + Total",
    short: "DC + Total",
    category: "main",
    partition: false,
    independentRowOutcomes: true,
    outcomes: () =>
      [1.5, 2.5].flatMap((line) => {
        const tok = lineToken(line);
        return [
          ["1x", "1X"],
          ["12", "12"],
          ["x2", "X2"],
        ].map(([k, lab]) => ({
          key: `dct_${tok}_${k}`,
          label: `${lab} et plus de ${line} buts`,
          short: `${lab} + TP ${line}`,
        }));
      }),
    rows: () =>
      [1.5, 2.5].map((line) => {
        const tok = lineToken(line);
        return {
          label: String(line),
          keys: [`dct_${tok}_1x`, `dct_${tok}_12`, `dct_${tok}_x2`],
        };
      }),
    win: (o, h, a) => w.dcTotal(o, h, a),
  },
  {
    key: "result_odd_even",
    label: "Résultat + Pair/Impair",
    short: "Résultat + Pair/Impair",
    category: "main",
    partition: true,
    outcomes: (home, away) =>
      [
        ["home", home],
        ["draw", "Match nul"],
        ["away", away],
      ].flatMap(([k, lab]) => [
        {
          key: `roe_${k}_pair`,
          label: `${lab} et total pair`,
          short: `${lab} + Pair`,
        },
        {
          key: `roe_${k}_impair`,
          label: `${lab} et total impair`,
          short: `${lab} + Impair`,
        },
      ]),
    win: (o, h, a) => w.resultOddEven(o, h, a),
  },
  {
    key: "team_total_odd_even",
    label: "Pair / Impair par équipe",
    short: "Pair/Impair équipe",
    category: "teams",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "ttoe_h_pair",
        label: `${home} : nombre de buts pair`,
        short: "V1 Pair",
      },
      {
        key: "ttoe_h_impair",
        label: `${home} : nombre de buts impair`,
        short: "V1 Impair",
      },
      {
        key: "ttoe_a_pair",
        label: `${away} : nombre de buts pair`,
        short: "V2 Pair",
      },
      {
        key: "ttoe_a_impair",
        label: `${away} : nombre de buts impair`,
        short: "V2 Impair",
      },
    ],
    win: (o, h, a) => w.teamOddEven(o, h, a),
  },
  {
    key: "both_teams_over_line",
    label: "Les deux équipes dépassent la ligne",
    short: "2 équipes TP ligne",
    category: "teams",
    partition: false,
    outcomes: () =>
      [0.5, 1.5].flatMap((line) => {
        const tok = lineToken(line);
        return [
          {
            key: `btol_${tok}_oui`,
            label: `Les deux équipes marquent plus de ${line} but(s) : Oui`,
            short: `2 équipes TP ${line} Oui`,
          },
          {
            key: `btol_${tok}_non`,
            label: `Les deux équipes marquent plus de ${line} but(s) : Non`,
            short: `2 équipes TP ${line} Non`,
          },
        ];
      }),
    win: (o, h, a) => w.bothTeamsOver(o, h, a),
  },
  {
    key: "goal_diff",
    label: "Écart de buts",
    short: "Écart de buts",
    category: "scores",
    partition: false,
    outcomes: () => [
      { key: "gd_0", label: "Écart de buts : match nul (0)", short: "0" },
      { key: "gd_p1", label: "Écart de buts : Équipe 1 par 1", short: "V1 +1" },
      { key: "gd_p2", label: "Écart de buts : Équipe 1 par 2", short: "V1 +2" },
      {
        key: "gd_p3p",
        label: "Écart de buts : Équipe 1 par 3 ou plus",
        short: "V1 +3",
      },
      { key: "gd_m1", label: "Écart de buts : Équipe 2 par 1", short: "V2 +1" },
      { key: "gd_m2", label: "Écart de buts : Équipe 2 par 2", short: "V2 +2" },
      {
        key: "gd_m3p",
        label: "Écart de buts : Équipe 2 par 3 ou plus",
        short: "V2 +3",
      },
    ],
    win: (o, h, a) => w.goalDiff(o, h, a),
  },
  {
    key: "win_margin",
    label: "Marge de victoire",
    short: "Marge de victoire",
    category: "main",
    partition: true,
    outcomes: (home, away) => [
      { key: "wm_draw", label: "Marge de victoire : match nul", short: "Nul" },
      { key: "wm_h1", label: `${home} gagne par 1 but`, short: "V1 par 1" },
      {
        key: "wm_h2p",
        label: `${home} gagne par 2 buts ou plus`,
        short: "V1 par 2+",
      },
      { key: "wm_a1", label: `${away} gagne par 1 but`, short: "V2 par 1" },
      {
        key: "wm_a2p",
        label: `${away} gagne par 2 buts ou plus`,
        short: "V2 par 2+",
      },
    ],
    win: (o, h, a) => w.winMargin(o, h, a),
  },
  {
    key: "team_over_line",
    label: "Une équipe dépasse la ligne",
    short: "Total équipe (ligne)",
    category: "teams",
    partition: false,
    outcomes: (home, away) =>
      [0.5, 1.5].flatMap((line) => {
        const tok = lineToken(line);
        return (["h", "a"] as const).flatMap((side) => {
          const team = side === "h" ? home : away;
          return [
            {
              key: `bto_${side}_${tok}_oui`,
              label: `${team} : plus de ${line} but(s) — Oui`,
              short: `${side === "h" ? "V1" : "V2"} TP ${line} Oui`,
            },
            {
              key: `bto_${side}_${tok}_non`,
              label: `${team} : plus de ${line} but(s) — Non`,
              short: `${side === "h" ? "V1" : "V2"} TP ${line} Non`,
            },
          ];
        });
      }),
    win: (o, h, a) => w.teamOverLine(o, h, a),
  },
  {
    key: "team_scores_both_halves",
    label: "Une équipe marque dans les deux mi-temps",
    short: "Marque les 2 MT",
    category: "teams",
    partition: false,
    outcomes: (home, away) => [
      {
        key: "tsbh_h_oui",
        label: `${home} marque dans les deux mi-temps : Oui`,
        short: "V1 Oui",
      },
      {
        key: "tsbh_h_non",
        label: `${home} marque dans les deux mi-temps : Non`,
        short: "V1 Non",
      },
      {
        key: "tsbh_a_oui",
        label: `${away} marque dans les deux mi-temps : Oui`,
        short: "V2 Oui",
      },
      {
        key: "tsbh_a_non",
        label: `${away} marque dans les deux mi-temps : Non`,
        short: "V2 Non",
      },
    ],
    win: (o, h, a, tl) => w.teamScoresBothHalves(o, h, a, tl),
    // Les deux périodes sont indépendantes dans le modèle de demi : P(but MT) × P(but 2e MT).
    splitProb: (o, split) => {
      const side = o.startsWith("tsbh_h") ? 0 : 1;
      const atLeastOne = (grid: number[][]) => {
        let pZero = 0;
        for (let i = 0; i < grid.length; i++)
          for (let j = 0; j < grid[i].length; j++)
            if ((side === 0 ? i : j) === 0) pZero += grid[i][j];
        return Math.max(0, 1 - pZero);
      };
      const hit = atLeastOne(split.htGrid) * atLeastOne(split.h2Grid);
      return o.endsWith("_oui") ? hit : 1 - hit;
    },
  },
  {
    key: "total_three_way",
    label: "Total (Plus / Exact / Moins)",
    short: "Total 3 issues",
    category: "goals",
    partition: false,
    outcomes: () =>
      [1, 2, 3, 4].flatMap((line) => [
        {
          key: `t3_${line}_p`,
          label: `Total : Plus de ${line}`,
          short: `TP ${line}`,
        },
        {
          key: `t3_${line}_e`,
          label: `Total : Exactement ${line}`,
          short: `= ${line}`,
        },
        {
          key: `t3_${line}_m`,
          label: `Total : Moins de ${line}`,
          short: `TM ${line}`,
        },
      ]),
    win: (o, h, a) => w.totalThreeWay(o, h, a),
  },
  {
    key: "team_total_exact",
    label: "Nombre exact de buts par équipe",
    short: "Buts exacts par équipe",
    category: "teams",
    partition: false,
    outcomes: (h, a) => [
      ...["0", "1", "2", "3", "4p"].map((v) => ({
        key: `tt_h_${v}`,
        label: `Total 1 ${h} : ${v === "4p" ? "4 buts ou plus" : `${v} but(s)`}`,
        short: `V1 ${v === "4p" ? "4+" : v}`,
      })),
      ...["0", "1", "2", "3", "4p"].map((v) => ({
        key: `tt_a_${v}`,
        label: `Total 2 ${a} : ${v === "4p" ? "4 buts ou plus" : `${v} but(s)`}`,
        short: `V2 ${v === "4p" ? "4+" : v}`,
      })),
    ],
    win: (o, h, a) => w.teamGoalsExact(o, h, a),
  },
  {
    key: "btts_total_lines",
    label: "Les deux équipes marquent + Total",
    short: "Les 2 marquent + Total",
    category: "main",
    partition: false,
    outcomes: () =>
      [1.5, 2.5, 3.5, 4.5].flatMap((line) => {
        const token = lineToken(line);
        return (["p", "m"] as const).flatMap((dir) => [
          {
            key: `bt_${token}_${dir}_oui`,
            label: `Les deux marquent et ${dir === "p" ? "plus" : "moins"} de ${line} : Oui`,
            short: `2 marquent + ${dir === "p" ? "TP" : "TM"} ${line} Oui`,
          },
          {
            key: `bt_${token}_${dir}_non`,
            label: `Les deux marquent et ${dir === "p" ? "plus" : "moins"} de ${line} : Non`,
            short: `2 marquent + ${dir === "p" ? "TP" : "TM"} ${line} Non`,
          },
        ]);
      }),
    win: (o, h, a) => w.bttsPlusTotal(o, h, a),
  },
  {
    key: "team_goal_band",
    label: "Bande de buts par équipe",
    short: "Bandes de buts",
    category: "teams",
    partition: false,
    outcomes: (h, a) => {
      const bands: Array<[string, string]> = [
        ["0_1", "0 ou 1 but"],
        ["2_3", "2 ou 3 buts"],
        ["4p", "4 buts ou plus"],
      ];
      return [
        ...bands.flatMap(([key, label]) => [
          {
            key: `tgb_h_${key}_oui`,
            label: `Total 1 ${h} — ${label} : Oui`,
            short: `V1 ${label} Oui`,
          },
          {
            key: `tgb_h_${key}_non`,
            label: `Total 1 ${h} — ${label} : Non`,
            short: `V1 ${label} Non`,
          },
        ]),
        ...bands.flatMap(([key, label]) => [
          {
            key: `tgb_a_${key}_oui`,
            label: `Total 2 ${a} — ${label} : Oui`,
            short: `V2 ${label} Oui`,
          },
          {
            key: `tgb_a_${key}_non`,
            label: `Total 2 ${a} — ${label} : Non`,
            short: `V2 ${label} Non`,
          },
        ]),
      ];
    },
    win: (o, h, a) => w.teamGoalBand(o, h, a),
  },
  {
    key: "score_group",
    label: "Score exact — pari groupe",
    short: "Groupes de scores",
    category: "scores",
    partition: false,
    outcomes: () => [
      {
        key: "sg_a",
        label: "Score : 0-0 ou 1-0 ou 0-1",
        short: "0-0 · 1-0 · 0-1",
      },
      {
        key: "sg_b",
        label: "Score : 0-1 ou 0-2 ou 0-3",
        short: "0-1 · 0-2 · 0-3",
      },
      {
        key: "sg_c",
        label: "Score : 0-4 ou 0-5 ou 0-6",
        short: "0-4 · 0-5 · 0-6",
      },
      {
        key: "sg_d",
        label: "Score : 1-0 ou 2-0 ou 3-0",
        short: "1-0 · 2-0 · 3-0",
      },
      {
        key: "sg_e",
        label: "Score : 1-2 ou 1-3 ou 1-4",
        short: "1-2 · 1-3 · 1-4",
      },
      {
        key: "sg_f",
        label: "Score : 2-1 ou 3-1 ou 4-1",
        short: "2-1 · 3-1 · 4-1",
      },
      {
        key: "sg_g",
        label: "Score : 2-3 ou 2-4 ou 3-4",
        short: "2-3 · 2-4 · 3-4",
      },
      {
        key: "sg_h",
        label: "Score : 3-2 ou 4-2 ou 4-3",
        short: "3-2 · 4-2 · 4-3",
      },
      {
        key: "sg_i",
        label: "Score : 4-0 ou 5-0 ou 6-0",
        short: "4-0 · 5-0 · 6-0",
      },
    ],
    win: (o, h, a) => w.scoreGroup(o, h, a),
  },
  {
    key: "draw_with_goals",
    label: "Match nul avec buts",
    short: "Nul avec buts",
    category: "main",
    partition: true,
    outcomes: () => [
      { key: "oui", label: "Match nul avec buts : Oui", short: "Oui" },
      { key: "non", label: "Match nul avec buts : Non", short: "Non" },
    ],
    win: (o, h, a) => w.drawWithGoals(o, h, a),
  },
  {
    key: "result_total_lines",
    label: "Résultat + Total",
    short: "1x2 + Total",
    category: "main",
    // Paires Oui/Non exclusives : les issues ne forment pas une partition simple.
    partition: false,
    outcomes: () => {
      const out: OutcomeSpec[] = [];
      for (const combo of RESULT_TOTAL_COMBOS) {
        for (const line of RESULT_TOTAL_LINES) {
          const token = lineToken(line);
          for (const dir of ["tp", "tm"] as const) {
            for (const yes of ["oui", "non"] as const) {
              out.push({
                key: `rt_${combo.key}_${token}_${dir}_${yes}`,
                label: `${combo.label} et ${dir === "tp" ? "plus" : "moins"} de ${line} : ${yes === "oui" ? "Oui" : "Non"}`,
                short: `${combo.label} et ${dir === "tp" ? "TP" : "TM"} ${line} ${yes === "oui" ? "Oui" : "Non"}`,
              });
            }
          }
        }
      }
      return out;
    },
    win: (o, h, a) => w.resultTotalLine(o, h, a),
  },
  {
    key: "ht_result",
    label: "1x2. 1ère mi-temps",
    short: "1x2. 1ère MT",
    category: "halftime",
    partition: true,
    liveCloseMinute: 41,
    outcomes: (h, a) => [
      { key: "home", label: `1x2. 1ère mi-temps : V1 ${h}`, short: "V1" },
      { key: "draw", label: "1x2. 1ère mi-temps : X", short: "X" },
      { key: "away", label: `1x2. 1ère mi-temps : V2 ${a}`, short: "V2" },
    ],
    win: w.htResult,
    splitProb: (o, s) =>
      o === "home"
        ? s.htResult.home
        : o === "draw"
          ? s.htResult.draw
          : s.htResult.away,
  },
  {
    key: "ht_total_ou",
    label: "Total. 1ère mi-temps",
    short: "Total. 1ère MT",
    category: "halftime",
    partition: false,
    liveCloseMinute: 41,
    outcomes: () =>
      HT_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `ht_ou_${token}_over`,
            label: `Total. 1ère mi-temps : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `ht_ou_${token}_under`,
            label: `Total. 1ère mi-temps : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      HT_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`ht_ou_${token}_over`, `ht_ou_${token}_under`],
        };
      }),
    win: w.htTotalOU,
    isVoid: (o, _h, _a, tl) =>
      isExactLine(tl.htHome + tl.htAway, totalLineOf(o)),
    splitProb: (o, s) => {
      const line = totalLineOf(o);
      if (line == null) return 0;
      const pOver = s.htOver(line);
      if (!Number.isInteger(line)) {
        return o.endsWith("_over") ? pOver : Math.max(0, 1 - pOver);
      }
      // Ligne entière : remboursement sur le total exact, donc cotation conditionnelle
      // (même sémantique asiatique que le marché « Total »).
      const pPush = Math.max(
        0,
        Math.min(0.999, s.htOver(line - 0.5) - s.htOver(line + 0.5)),
      );
      const denom = Math.max(0.001, 1 - pPush);
      const raw = o.endsWith("_over") ? pOver : Math.max(0, 1 - pOver - pPush);
      return raw / denom;
    },
  },
  {
    key: "highest_scoring_half",
    label: "Mi-temps avec le plus de buts",
    short: "MT + de buts",
    category: "halftime",
    partition: true,
    outcomes: () => [
      {
        key: "h1",
        label: "Mi-temps avec le plus de buts : 1ère mi-temps",
        short: "1ère MT",
      },
      {
        key: "equal",
        label: "Mi-temps avec le plus de buts : Égalité",
        short: "Égalité",
      },
      {
        key: "h2",
        label: "Mi-temps avec le plus de buts : 2ème mi-temps",
        short: "2ème MT",
      },
    ],
    win: w.highestHalf,
    splitProb: (o, s) =>
      o === "h1"
        ? s.highestHalf.h1
        : o === "equal"
          ? s.highestHalf.equal
          : s.highestHalf.h2,
  },
  {
    key: "goal_range",
    label: "Nombre de buts",
    short: "Intervalle buts",
    category: "goals",
    partition: true,
    outcomes: () => [
      { key: "0_1", label: "Nombre de buts : 0-1", short: "0-1" },
      { key: "2_3", label: "Nombre de buts : 2-3", short: "2-3" },
      { key: "4_5", label: "Nombre de buts : 4-5", short: "4-5" },
      { key: "6p", label: "Nombre de buts : 6 ou plus", short: "6 ou plus" },
    ],
    win: (o, h, a) => w.goalRange(o, h, a),
  },
  {
    key: "total_exact",
    label: "Nombre exact de buts",
    short: "Nombre exact",
    category: "goals",
    partition: true,
    outcomes: () => [
      { key: "0", label: "Nombre exact de buts : 0", short: "0" },
      { key: "1", label: "Nombre exact de buts : 1", short: "1" },
      { key: "2", label: "Nombre exact de buts : 2", short: "2" },
      { key: "3", label: "Nombre exact de buts : 3", short: "3" },
      { key: "4", label: "Nombre exact de buts : 4", short: "4" },
      { key: "5+", label: "Nombre exact de buts : 5 ou plus", short: "5 ou +" },
    ],
    win: (o, h, a) => w.totalExact(o, h, a),
  },
  {
    key: "odd_even",
    label: "Total Pair / Impair",
    short: "Pair / Impair",
    category: "goals",
    partition: true,
    outcomes: () => [
      { key: "pair", label: "Total Pair / Impair : Pair", short: "Pair" },
      { key: "impair", label: "Total Pair / Impair : Impair", short: "Impair" },
    ],
    win: (o, h, a) => w.oddEven(o, h, a),
  },
  {
    key: "first_team_to_score",
    label: "1er but",
    short: "1er but",
    category: "teams",
    partition: true,
    outcomes: (h, a) => [
      { key: "home", label: `1er but : Équipe 1 ${h}`, short: "Éq. 1" },
      { key: "none", label: "1er but : Aucun but", short: "Aucun" },
      { key: "away", label: `1er but : Équipe 2 ${a}`, short: "Éq. 2" },
    ],
    win: w.firstScorer,
    splitProb: (o, s) =>
      o === "home"
        ? s.firstScorer.home
        : o === "none"
          ? s.firstScorer.none
          : s.firstScorer.away,
  },
  {
    key: "home_total",
    label: "Total 1",
    short: "Total 1",
    category: "teams",
    partition: false,
    outcomes: (h) =>
      TEAM_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `h_${token}_over`,
            label: `Total 1 ${h} : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `h_${token}_under`,
            label: `Total 1 ${h} : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      TEAM_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`h_${token}_over`, `h_${token}_under`],
        };
      }),
    win: (o, h, a) => w.teamTotal("h")(o, h, a),
    isVoid: (o, h) => isExactLine(h, totalLineOf(o)),
  },
  {
    key: "away_total",
    label: "Total 2",
    short: "Total 2",
    category: "teams",
    partition: false,
    outcomes: (_h, a) =>
      TEAM_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `a_${token}_over`,
            label: `Total 2 ${a} : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `a_${token}_under`,
            label: `Total 2 ${a} : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      TEAM_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`a_${token}_over`, `a_${token}_under`],
        };
      }),
    win: (o, h, a) => w.teamTotal("a")(o, h, a),
    isVoid: (o, _h, a) => isExactLine(a, totalLineOf(o)),
  },
  {
    key: "home_to_nil",
    label: "Équipe 1 va gagner sans encaisser de but",
    short: "Éq. 1 gagne à 0",
    category: "teams",
    partition: true,
    outcomes: (h) => [
      {
        key: "oui",
        label: `${h} gagne sans encaisser de but : Oui`,
        short: "Oui",
      },
      {
        key: "non",
        label: `${h} gagne sans encaisser de but : Non`,
        short: "Non",
      },
    ],
    win: (o, h, a) => w.toNil("home")(o, h, a),
  },
  {
    key: "away_to_nil",
    label: "Équipe 2 va gagner sans encaisser de but",
    short: "Éq. 2 gagne à 0",
    category: "teams",
    partition: true,
    outcomes: (_, a) => [
      {
        key: "oui",
        label: `${a} gagne sans encaisser de but : Oui`,
        short: "Oui",
      },
      {
        key: "non",
        label: `${a} gagne sans encaisser de but : Non`,
        short: "Non",
      },
    ],
    win: (o, h, a) => w.toNil("away")(o, h, a),
  },
  {
    key: "home_clean_sheet",
    label: "Équipe 1 n'encaissera pas de but",
    short: "Éq. 1 sans encaisser",
    category: "teams",
    partition: true,
    outcomes: (h) => [
      { key: "oui", label: `${h} n'encaissera pas de but : Oui`, short: "Oui" },
      { key: "non", label: `${h} n'encaissera pas de but : Non`, short: "Non" },
    ],
    win: (o, h, a) => w.cleanSheet("home")(o, h, a),
  },
  {
    key: "away_clean_sheet",
    label: "Équipe 2 n'encaissera pas de but",
    short: "Éq. 2 sans encaisser",
    category: "teams",
    partition: true,
    outcomes: (_, a) => [
      { key: "oui", label: `${a} n'encaissera pas de but : Oui`, short: "Oui" },
      { key: "non", label: `${a} n'encaissera pas de but : Non`, short: "Non" },
    ],
    win: (o, h, a) => w.cleanSheet("away")(o, h, a),
  },
  {
    key: "winning_margin",
    label: "Gagner avec une différence de buts",
    short: "Différence de buts",
    category: "scores",
    partition: true,
    outcomes: (h, a) => [
      { key: "h_1", label: `V1 ${h} gagne par 1 but`, short: "V1 par 1 but" },
      { key: "a_1", label: `V2 ${a} gagne par 1 but`, short: "V2 par 1 but" },
      { key: "h_2", label: `V1 ${h} gagne par 2 buts`, short: "V1 par 2 buts" },
      { key: "a_2", label: `V2 ${a} gagne par 2 buts`, short: "V2 par 2 buts" },
      {
        key: "h_3p",
        label: `V1 ${h} gagne par 3+ buts`,
        short: "V1 par 3+ buts",
      },
      {
        key: "a_3p",
        label: `V2 ${a} gagne par 3+ buts`,
        short: "V2 par 3+ buts",
      },
      { key: "draw", label: "X — Match nul", short: "X" },
    ],
    win: (o, h, a) => w.winningMargin(o, h, a),
  },
  {
    key: "ht_ft",
    label: "MT-Fin",
    short: "MT-Fin",
    category: "scores",
    partition: true,
    liveCloseMinute: 41,
    outcomes: (h, a) => [
      { key: "1_1", label: `MT-Fin : V1/V1`, short: "V1/V1" },
      { key: "X_1", label: `MT-Fin : X/V1`, short: "X/V1" },
      { key: "2_1", label: `MT-Fin : V2/V1`, short: "V2/V1" },
      { key: "1_X", label: `MT-Fin : V1/X`, short: "V1/X" },
      { key: "X_X", label: "MT-Fin : X/X", short: "X/X" },
      { key: "2_X", label: `MT-Fin : V2/X`, short: "V2/X" },
      { key: "1_2", label: `MT-Fin : V1/V2`, short: "V1/V2" },
      { key: "X_2", label: `MT-Fin : X/V2`, short: "X/V2" },
      { key: "2_2", label: `MT-Fin : V2/V2`, short: "V2/V2" },
    ],
    win: w.htFt,
    splitProb: (o, s) => s.htFt[o as keyof LiveHalfSplitModel["htFt"]] ?? 0,
  },
  {
    key: "score_exact",
    label: "Score exact",
    short: "Score exact",
    category: "scores",
    partition: false,
    outcomes: () => [
      ...SCORE_EXACT_KEYS.map(([home, away]) => ({
        key: `${home}_${away}`,
        label: `Score exact : ${home}-${away}`,
        short: `${home}-${away}`,
      })),
      { key: "other", label: "Score exact : autre", short: "Autre" },
    ],
    win: (o, h, a) => w.scoreExact(o, h, a),
  },
  /* ------------------------------------------------------------------ *
   * Familles « book uniquement » : elles ne sont proposées que si le    *
   * bookmaker les cote (aucune cote inventée). Le règlement se fait     *
   * dans `realMatchSettle` (statistiques réelles / mi-temps), et tout   *
   * autre chemin de règlement rembourse (isVoid) au lieu de trancher.   *
   * ------------------------------------------------------------------ */
  {
    key: "h2_result",
    label: "2ème mi-temps",
    short: "2ème MT",
    category: "secondhalf",
    partition: true,
    outcomes: (h, a) => [
      { key: "home", label: `2ème mi-temps : V1 ${h}`, short: "V1" },
      { key: "draw", label: "2ème mi-temps : X", short: "X" },
      { key: "away", label: `2ème mi-temps : V2 ${a}`, short: "V2" },
    ],
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "h2_total_ou",
    label: "Total 2ème mi-temps",
    short: "Total 2ème MT",
    category: "secondhalf",
    partition: false,
    outcomes: () =>
      H2_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `h2_ou_${token}_over`,
            label: `Total 2ème mi-temps : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `h2_ou_${token}_under`,
            label: `Total 2ème mi-temps : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      H2_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`h2_ou_${token}_over`, `h2_ou_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "corners_total_ou",
    label: "Total corners",
    short: "Total corners",
    category: "teams",
    partition: false,
    outcomes: () =>
      CORNERS_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `co_${token}_over`,
            label: `Total corners : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `co_${token}_under`,
            label: `Total corners : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      CORNERS_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`co_${token}_over`, `co_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "corners_handicap",
    label: "Handicap corners",
    short: "Handicap corners",
    category: "teams",
    partition: false,
    outcomes: () =>
      CORNERS_HANDICAP_LINES.flatMap((line) => {
        const token = asianToken(line);
        const homeSign = line > 0 ? `+${line}` : String(line);
        const awaySign = line > 0 ? `-${line}` : `+${Math.abs(line)}`;
        return [
          {
            key: `cha_${token}_home`,
            label: `Handicap corners ${homeSign} : V1`,
            short: `V1 ${homeSign}`,
          },
          {
            key: `cha_${token}_away`,
            label: `Handicap corners ${awaySign} : V2`,
            short: `V2 ${awaySign}`,
          },
        ];
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "cards_total_ou",
    label: "Total cartons jaunes",
    short: "Cartons jaunes",
    category: "teams",
    partition: false,
    outcomes: () =>
      CARDS_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `cd_${token}_over`,
            label: `Cartons jaunes : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `cd_${token}_under`,
            label: `Cartons jaunes : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      CARDS_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`cd_${token}_over`, `cd_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "shots_on_target_total_ou",
    label: "Total tirs cadrés",
    short: "Tirs cadrés",
    category: "teams",
    partition: false,
    outcomes: () =>
      SHOTS_ON_TARGET_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `sot_${token}_over`,
            label: `Tirs cadrés : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `sot_${token}_under`,
            label: `Tirs cadrés : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      SHOTS_ON_TARGET_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`sot_${token}_over`, `sot_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "fouls_total_ou",
    label: "Total fautes",
    short: "Fautes",
    category: "teams",
    partition: false,
    outcomes: () =>
      FOULS_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `fl_${token}_over`,
            label: `Fautes : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `fl_${token}_under`,
            label: `Fautes : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      FOULS_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`fl_${token}_over`, `fl_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "shots_total_ou",
    label: "Total tirs",
    short: "Tirs",
    category: "teams",
    partition: false,
    outcomes: () =>
      SHOTS_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `st_${token}_over`,
            label: `Tirs : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `st_${token}_under`,
            label: `Tirs : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      SHOTS_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`st_${token}_over`, `st_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "h2_handicap",
    label: "Handicap 2ème mi-temps",
    short: "Handicap 2ème MT",
    category: "secondhalf",
    partition: false,
    outcomes: () =>
      H2_HANDICAP_LINES.flatMap((line) => {
        const token = asianToken(line).replace(/^/, "h2h_");
        const homeSign = line > 0 ? `+${line}` : String(line);
        const awaySign = line > 0 ? `-${line}` : `+${Math.abs(line)}`;
        return [
          {
            key: `${token}_home`,
            label: `Handicap 2ème mi-temps ${homeSign} : V1`,
            short: `V1 ${homeSign}`,
          },
          {
            key: `${token}_away`,
            label: `Handicap 2ème mi-temps ${awaySign} : V2`,
            short: `V2 ${awaySign}`,
          },
        ];
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "cards_handicap",
    label: "Handicap cartons jaunes",
    short: "Handicap cartons",
    category: "teams",
    partition: false,
    outcomes: () =>
      CARDS_HANDICAP_LINES.flatMap((line) =>
        handicapPair(line, "cdh", "Handicap cartons jaunes"),
      ),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "shots_on_target_handicap",
    label: "Handicap tirs cadrés",
    short: "Handicap tirs cadrés",
    category: "teams",
    partition: false,
    outcomes: () =>
      SHOTS_ON_TARGET_HANDICAP_LINES.flatMap((line) =>
        handicapPair(line, "soth", "Handicap tirs cadrés"),
      ),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "shots_total_handicap",
    label: "Handicap tirs",
    short: "Handicap tirs",
    category: "teams",
    partition: false,
    outcomes: () =>
      SHOTS_TOTAL_HANDICAP_LINES.flatMap((line) =>
        handicapPair(line, "sth", "Handicap tirs"),
      ),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "fouls_handicap",
    label: "Handicap fautes",
    short: "Handicap fautes",
    category: "teams",
    partition: false,
    outcomes: () =>
      FOULS_HANDICAP_LINES.flatMap((line) =>
        handicapPair(line, "flh", "Handicap fautes"),
      ),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "offsides_total_ou",
    label: "Total hors-jeu",
    short: "Hors-jeu",
    category: "teams",
    partition: false,
    outcomes: () =>
      OFFSIDES_TOTAL_LINES.flatMap((line) => {
        const token = lineToken(line);
        return [
          {
            key: `of_${token}_over`,
            label: `Hors-jeu : Plus de ${line}`,
            short: `TP ${line}`,
          },
          {
            key: `of_${token}_under`,
            label: `Hors-jeu : Moins de ${line}`,
            short: `TM ${line}`,
          },
        ];
      }),
    rows: () =>
      OFFSIDES_TOTAL_LINES.map((line) => {
        const token = lineToken(line);
        return {
          label: String(line),
          keys: [`of_${token}_over`, `of_${token}_under`],
        };
      }),
    win: () => false,
    isVoid: () => true,
  },
  {
    key: "offsides_handicap",
    label: "Handicap hors-jeu",
    short: "Handicap hors-jeu",
    category: "teams",
    partition: false,
    outcomes: () =>
      OFFSIDES_HANDICAP_LINES.flatMap((line) =>
        handicapPair(line, "ofh", "Handicap hors-jeu"),
      ),
    win: () => false,
    isVoid: () => true,
  },
];

/** Paire d'issues « V1 / V2 » d'un handicap (ligne vue de l'équipe 1). */
function handicapPair(
  line: number,
  prefix: string,
  label: string,
): Array<{ key: string; label: string; short: string }> {
  const homeSign = line > 0 ? `+${line}` : String(line);
  const awaySign = line > 0 ? `-${line}` : `+${Math.abs(line)}`;
  const token = asianToken(line);
  return [
    {
      key: `${prefix}_${token}_home`,
      label: `${label} ${homeSign} : V1`,
      short: `V1 ${homeSign}`,
    },
    {
      key: `${prefix}_${token}_away`,
      label: `${label} ${awaySign} : V2`,
      short: `V2 ${awaySign}`,
    },
  ];
}

/** Clés des marchés servis uniquement quand le book les cote. */
/**
 * Marchés servis **uniquement** quand le bookmaker les cote (`buildBookOnlyMarkets`).
 * Jamais cotés par nos modèles : sur un match virtuel, aucune source de cote n'existe,
 * donc ils sont exclus (sinon cotes inventées au plancher de probabilité).
 */
export const STAT_BOOK_MARKETS = new Set([
  "h2_result",
  "h2_total_ou",
  "h2_handicap",
  "corners_total_ou",
  "corners_handicap",
  "cards_total_ou",
  "shots_on_target_total_ou",
  "shots_total_ou",
  "fouls_total_ou",
  "cards_handicap",
  "shots_on_target_handicap",
  "fouls_handicap",
  "offsides_total_ou",
  "offsides_handicap",
  "shots_total_handicap",
]);

/**
 * Marchés qui restent strictement dépendants du book : les statistiques (corners, cartons,
 * tirs, fautes, hors-jeu, 2ème mi-temps), que notre modèle house ne sait pas encore priser.
 * Tous les autres marchés (1x2, totaux, BTTS, combinés, mi-temps, score exact…) sont cotés
 * par le modèle house **et** écrasés par les cotes du book quand elles existent.
 */
export const BOOK_ONLY_MARKETS: ReadonlySet<string> = new Set([
  ...STAT_BOOK_MARKETS,
]);

const MARKET_BY_KEY = new Map(MARKETS.map((m) => [m.key, m]));

const DUMMY_TL: MatchTimelineStats = {
  htHome: 0,
  htAway: 0,
  h2Home: 0,
  h2Away: 0,
  firstScorer: "none",
};

export function isKnownMarket(key: string): boolean {
  return MARKET_BY_KEY.has(key);
}

export function isVoidableMarket(key: string): boolean {
  return Boolean(MARKET_BY_KEY.get(key)?.isVoid);
}

/** Somme exacte de la probabilité sur la grille finale [finalHome][finalAway] ou le modèle mi-temps. */
function rawProbOnModel(
  m: MarketDef,
  outcomeKey: string,
  model: LiveScoreModel,
  split?: LiveHalfSplitModel,
): number {
  if (m.splitProb) {
    return split ? m.splitProb(outcomeKey, split) : 0;
  }
  let prob = 0;
  for (let h = 0; h < model.grid.length; h++) {
    const row = model.grid[h];
    for (let a = 0; a < row.length; a++) {
      const cell = row[a];
      if (cell > 0 && m.win(outcomeKey, h, a, DUMMY_TL)) {
        prob += cell;
      }
    }
  }
  return prob;
}

/** Extrait la minute numérique depuis un libellé (« 37’ » → 37, « MT » → 45, « 90+2’ » → 90). */
export function minuteNumber(minute: string | null | undefined): number {
  if (!minute) return 0;
  const trimmed = minute.trim().toUpperCase();
  if (trimmed === "MT" || trimmed === "HT" || trimmed.includes("MI-TEMPS"))
    return 45;
  const plus = /^(\d+)\s*['’]?\s*\+\s*\d+/.exec(trimmed);
  if (plus) return Math.max(0, Math.min(90, parseInt(plus[1], 10)));
  const m = /^\d+/.exec(trimmed);
  const n = m ? parseInt(m[0], 10) : 0;
  return Math.max(0, Math.min(90, n));
}

/**
 * Indique si la 1ère mi-temps est officiellement terminée (sifflet de la pause ou 2e période en cours).
 * Distingue strictement le temps additionnel de 1ère période (`45+2’` → `false`) de la pause (`MT`)
 * et de la 2e période (`46’`..`90+4’` → `true`).
 */
export function isFirstHalfCompleted(
  minute: string | null | undefined,
  status?: string | null,
): boolean {
  if (status === "finished") return true;
  if (status && status !== "live") return false;
  if (!minute) return false;
  const trimmed = minute.trim().toUpperCase();
  if (
    trimmed === "MT" ||
    trimmed === "HT" ||
    trimmed.includes("MI-TEMPS") ||
    trimmed === "TERMINÉ" ||
    trimmed.startsWith("FIN")
  ) {
    return true;
  }
  const plus = /^(\d+)\s*['’]?\s*\+\s*\d+/.exec(trimmed);
  if (plus) {
    return parseInt(plus[1], 10) >= 46;
  }
  const m = /^(\d+)/.exec(trimmed);
  if (m) {
    return parseInt(m[1], 10) >= 46;
  }
  return false;
}

function maxReachableAdditionalGoals(minute: number, capMinute = 90): number {
  if (minute >= capMinute) return 0;
  const remaining = Math.max(1, capMinute - minute);
  return Math.min(12, Math.max(2, Math.ceil(remaining / 5) + 1));
}

/**
 * Retourne `true` si l'issue est déjà mathématiquement décidée (acquise ou devenue impossible)
 * ou fermée aux nouvelles mises live au vu du score actuel et du temps restant.
 */
export function marketOutcomeSettled(
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  minute: string | number | null | undefined,
  opts?: MarketModelOpts,
): boolean {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return false;
  if (!def.outcomes("Domicile", "Extérieur").some((o) => o.key === outcome))
    return false;

  const min = typeof minute === "number" ? minute : minuteNumber(minute);
  if (min >= 90) return true;
  if (def.liveCloseMinute != null && min >= def.liveCloseMinute) return true;

  if (market === "first_team_to_score") {
    return homeScore + awayScore > 0;
  }

  if (market === "ht_result" || market === "ht_total_ou") {
    if (min >= 45) return true;
    const max1Add = maxReachableAdditionalGoals(min, 45);
    let sawTrue = false;
    let sawFalse = false;
    for (let addH = 0; addH <= max1Add; addH++) {
      for (let addA = 0; addH + addA <= max1Add; addA++) {
        const tl: MatchTimelineStats = {
          htHome: homeScore + addH,
          htAway: awayScore + addA,
          h2Home: 0,
          h2Away: 0,
          firstScorer: "none",
        };
        if (def.win(outcome, homeScore + addH, awayScore + addA, tl))
          sawTrue = true;
        else sawFalse = true;
        if (sawTrue && sawFalse) return false;
      }
    }
    return true;
  }

  if (market === "ht_ft") {
    return min >= 45;
  }

  if (market === "highest_scoring_half") {
    if (min < 45) return false;
    const tlNow = extractMatchTimelineStats(
      homeScore,
      awayScore,
      opts?.events,
      opts?.matchId ?? 0,
    );
    const fixedG1 = tlNow.htHome + tlNow.htAway;
    const curG2 = Math.max(0, homeScore + awayScore - fixedG1);
    const max2Add = maxReachableAdditionalGoals(min, 90);
    let sawTrue = false;
    let sawFalse = false;
    for (let add2 = 0; add2 <= max2Add; add2++) {
      const g2 = curG2 + add2;
      const hit =
        outcome === "h1"
          ? fixedG1 > g2
          : outcome === "equal"
            ? fixedG1 === g2
            : g2 > fixedG1;
      if (hit) sawTrue = true;
      else sawFalse = true;
      if (sawTrue && sawFalse) return false;
    }
    return true;
  }

  // Les prédicats de mi-temps nécessitent une chronologie, pas DUMMY_TL (0-0).
  // La grille de période ferme déjà les issues décidées via leur probabilité.
  if (HT_DEPENDENT_MARKETS.has(market)) return false;

  const maxAdd = maxReachableAdditionalGoals(min);
  let sawTrue = false;
  let sawFalse = false;

  for (let addH = 0; addH <= maxAdd; addH++) {
    for (let addA = 0; addH + addA <= maxAdd; addA++) {
      if (def.win(outcome, homeScore + addH, awayScore + addA, DUMMY_TL))
        sawTrue = true;
      else sawFalse = true;
      if (sawTrue && sawFalse) return false;
    }
  }
  return true;
}

/**
 * Placement guard for live matches. Real 1X2, double chance and goal totals
 * cannot be decided using a guessed bound on future goals. Provider prices,
 * feed freshness and suspensions are validated separately.
 */
export function betOutcomeAlreadyDecided(
  source: string | null | undefined,
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  minute: string | number | null | undefined,
  opts?: MarketModelOpts,
): boolean {
  if (source !== "manual") {
    return marketOutcomeSettled(market, outcome, homeScore, awayScore, minute, opts);
  }
  if (market === "result" && ["home", "draw", "away"].includes(outcome)) return false;
  if (market === "double_chance" && ["1X", "12", "X2"].includes(outcome)) return false;
  if (market === "btts" && ["oui", "non"].includes(outcome)) return homeScore > 0 && awayScore > 0;
  if (market === "score_exact") {
    if (outcome === "other") return homeScore > 5 || awayScore > 5;
    const score = /^(\d+)_(\d+)$/.exec(outcome);
    return score ? homeScore > Number(score[1]) || awayScore > Number(score[2]) : true;
  }
  if (market === "ht_result" || market === "ht_total_ou") {
    // A numeric 45 does not distinguish stoppage time from half-time. Do not
    // open a half market without an identifiable period label.
    if (typeof minute !== "string" || !/^(?:\d|MT|HT|MI-TEMPS|FIN|TERMINÉ)/i.test(minute.trim())) return true;
    if (isFirstHalfCompleted(minute, "live")) return true;
    if (market === "ht_result") return false;
    const line = /^ht_ou_(\d+(?:_\d+)?)_(?:over|under)$/.exec(outcome);
    return line ? homeScore + awayScore > Number(line[1].replace("_", ".")) : true;
  }
  const total = /^(ou|h|a)_(\d+(?:_\d+)?)_(?:over|under)$/.exec(outcome);
  if (total && ((market === "total_ou" && total[1] === "ou") ||
      (market === "home_total" && total[1] === "h") ||
      (market === "away_total" && total[1] === "a"))) {
    const current = total[1] === "h" ? homeScore : total[1] === "a" ? awayScore : homeScore + awayScore;
    return current > Number(total[2].replace("_", "."));
  }
  return marketOutcomeSettled(market, outcome, homeScore, awayScore, minute, opts);
}

/**
 * Fabrique des marchés Mi-Temps / 2ème mi-temps : la probabilité est lue directement dans la
 * grille jointe de la période (`htGrid` / `h2Grid`) du modèle de demi, déjà cohérente avec
 * `ht_result`, `ht_total_ou` et `ht_ft`. Le règlement s'appuie sur la même grille via le score
 * du temps réglementaire et la chronologie vérifiée.
 */
type HalfSide = "ht" | "h2";

interface HalfSpec {
  key: string;
  label: string;
  short: string;
  side: HalfSide;
  category?: string;
  partition?: boolean;
  rows?: (home: string, away: string) => MarketRowSpec[];
  outcomes: (home: string, away: string) => OutcomeSpec[];
  pred: (outcome: string, halfHome: number, halfAway: number) => boolean;
  push?: (outcome: string, halfHome: number, halfAway: number) => boolean;
}

/** Somme d'une grille jointe sur un prédicat (score domicile / extérieur). */
function gridSum(
  grid: number[][],
  pred: (h: number, a: number) => boolean,
): number {
  let p = 0;
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i];
    for (let j = 0; j < row.length; j++) {
      const cell = row[j];
      if (cell > 0 && pred(i, j)) p += cell;
    }
  }
  return p;
}

function gridNoGoal(grid: number[][]): number {
  return gridSum(grid, (h, a) => h + a === 0);
}

function gridHomeWin(grid: number[][]): number {
  return gridSum(grid, (h, a) => h > a);
}

function gridAwayWin(grid: number[][]): number {
  return gridSum(grid, (h, a) => a > h);
}

function gridWinProb(grid: number[][], side: "h" | "a"): number {
  return side === "h" ? gridHomeWin(grid) : gridAwayWin(grid);
}

function gridBtts(grid: number[][]): number {
  return gridSum(grid, (h, a) => h > 0 && a > 0);
}

function halfMarketDef(spec: HalfSpec): MarketDef {
  const goalsOf = (h: number, a: number, tl: MatchTimelineStats) =>
    spec.side === "ht"
      ? [tl.htHome, tl.htAway]
      : [Math.max(0, h - tl.htHome), Math.max(0, a - tl.htAway)];
  return {
    key: spec.key,
    label: spec.label,
    short: spec.short,
    // `h2_*` =2e mi-temps : sans distinction, les7 familles de période atterrissaient
    // toutes dans l'onglet « 1ère mi-temps » et l'onglet « 2ème mi-temps » disparaissait
    // (filtri de présence) — le match affichait le mauvais onglet en direct.
    category: (spec.category ??
      (spec.side === "h2" ? "secondhalf" : "halftime")) as MarketDef["category"],
    partition: spec.partition ?? false,
    outcomes: spec.outcomes,
    rows: spec.rows,
    win: (o, h, a, tl) => {
      const [hh, aa] = goalsOf(h, a, tl);
      return spec.pred(o, hh, aa);
    },
    isVoid: spec.push
      ? (o, h, a, tl) => {
          const [hh, aa] = goalsOf(h, a, tl);
          return Boolean(spec.push!(o, hh, aa));
        }
      : undefined,
    splitProb: (o, split) => {
      const grid = spec.side === "ht" ? split.htGrid : split.h2Grid;
      let p = 0;
      for (let i = 0; i < grid.length; i++) {
        const row = grid[i];
        for (let j = 0; j < row.length; j++) {
          const cell = row[j];
          if (cell > 0 && spec.pred(o, i, j)) p += cell;
        }
      }
      return Math.min(1, Math.max(0, p));
    },
  };
}

/** Les 7 familles de période publiées pour la 1ère **et** la 2ème mi-temps. */
export function halfPeriodMarkets(): MarketDef[] {
  const out: MarketDef[] = [];
  const periods: Array<{ side: HalfSide; p: string; word: string }> = [
    { side: "ht", p: "ht", word: "1ère mi-temps" },
    { side: "h2", p: "h2", word: "2ème mi-temps" },
  ];
  const dcKeys: Array<[string, string]> = [
    ["1x", "1X"],
    ["12", "12"],
    ["x2", "X2"],
  ];
  for (const { side, p, word } of periods) {
    const rowId = (keys: string[]) => keys;

    // 1) Double chance
    out.push(
      halfMarketDef({
        key: `${p}_double_chance`,
        label: `Double chance. ${word}`,
        short: `DC. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        // 1X, 12 et X2 se recoupent : ce ne sont pas trois issues exclusives.
        partition: false,
        outcomes: () =>
          dcKeys.map(([k, lab]) => ({
            key: `${p}_dc_${k}`,
            label: `Double chance. ${word} : ${lab}`,
            short: lab,
          })),
        pred: (o, h, a) =>
          o.endsWith("_1x") ? h >= a : o.endsWith("_12") ? h !== a : a >= h,
      }),
    );

    // 2) Les deux équipes marquent
    out.push(
      halfMarketDef({
        key: `${p}_btts`,
        label: `Les deux équipes vont marquer. ${word}`,
        short: `2 marquent. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        partition: true,
        outcomes: () => [
          {
            key: `${p}_btts_oui`,
            label: `Les deux équipes vont marquer. ${word} : Oui`,
            short: "Oui",
          },
          {
            key: `${p}_btts_non`,
            label: `Les deux équipes vont marquer. ${word} : Non`,
            short: "Non",
          },
        ],
        pred: (o, h, a) =>
          o.endsWith("_oui") ? h > 0 && a > 0 : !(h > 0 && a > 0),
      }),
    );

    // 3) Nombre exact de buts dans la période
    const exactKeys = ["0", "1", "2", "3", "4", "5p"];
    out.push(
      halfMarketDef({
        key: `${p}_exact_goals`,
        label: `Nombre exact de buts. ${word}`,
        short: `Buts exacts. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: () =>
          exactKeys.map((k) => ({
            key: `${p}_eg_${k}`,
            label: `Nombre exact de buts. ${word} : ${k === "5p" ? "5 ou plus" : k}`,
            short: k === "5p" ? "5+" : k,
          })),
        pred: (o, h, a) => {
          const k = o.slice(`${p}_eg_`.length);
          return k === "5p" ? h + a >= 5 : h + a === Number(k);
        },
      }),
    );

    // 4) Pair / Impair
    out.push(
      halfMarketDef({
        key: `${p}_odd_even`,
        label: `Pair / Impair. ${word}`,
        short: `Pair/Impair. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        partition: true,
        outcomes: () => [
          {
            key: `${p}_oe_pair`,
            label: `Pair / Impair. ${word} : Pair`,
            short: "Pair",
          },
          {
            key: `${p}_oe_impair`,
            label: `Pair / Impair. ${word} : Impair`,
            short: "Impair",
          },
        ],
        pred: (o, h, a) =>
          o.endsWith("_pair") ? (h + a) % 2 === 0 : (h + a) % 2 === 1,
      }),
    );

    // 5) Handicap (lignes entières -1 / 0 / +1 : remboursé sur l'écart exact).
    // La 2ème mi-temps garde la famille historique servie par le book (`h2_handicap`).
    const hcpLines: Array<[string, number]> = [
      ["m1", -1],
      ["0", 0],
      ["p1", 1],
    ];
    if (side === "ht")
      out.push(
        halfMarketDef({
          key: `${p}_handicap`,
          label: `Handicap. ${word}`,
          short: `Handicap. ${p === "ht" ? "1ère" : "2ème"} MT`,
          side,
          category: "handicap",
          outcomes: () =>
            hcpLines.flatMap(([tok, line]) => [
              {
                key: `${p}_hcp_${tok}_home`,
                label: `Handicap (${line > 0 ? "+" : ""}${line}). ${word} : Équipe 1`,
                short: `1 (${line > 0 ? "+" : ""}${line})`,
              },
              {
                key: `${p}_hcp_${tok}_away`,
                label: `Handicap (${line < 0 ? "+" : ""}${-line || 0}). ${word} : Équipe 2`,
                short: `2 (${line < 0 ? "+" : ""}${-line || 0})`,
              },
            ]),
          rows: () =>
            hcpLines.map(([tok, line]) => ({
              label: `${line > 0 ? "+" : ""}${line}`,
              keys: rowId([`${p}_hcp_${tok}_home`, `${p}_hcp_${tok}_away`]),
            })),
          pred: (o, h, a) => {
            const tok = /^[a-z0-9]+_hcp_([a-z0-9]+)_/.exec(o)?.[1];
            const line = hcpLines.find(([t]) => t === tok)?.[1] ?? 0;
            const diff = h + line - a;
            return o.endsWith("_home") ? diff > 0 : diff < 0;
          },
          push: (o, h, a) => {
            const tok = /^[a-z0-9]+_hcp_([a-z0-9]+)_/.exec(o)?.[1];
            const line = hcpLines.find(([t]) => t === tok)?.[1] ?? 0;
            return h + line - a === 0;
          },
        }),
      );

    // 6) Total par équipe (0.5 / 1.5)
    const ttLines = [0.5, 1.5];
    out.push(
      halfMarketDef({
        key: `${p}_team_total`,
        label: `Total par équipe. ${word}`,
        short: `Total équipe. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "teams",
        outcomes: (home, away) =>
          ttLines.flatMap((line) => {
            const tok = lineToken(line);
            return [
              {
                key: `${p}_tt_h_${tok}_over`,
                label: `Total 1 ${home}. ${word} : Plus de ${line}`,
                short: `V1 TP ${line}`,
              },
              {
                key: `${p}_tt_h_${tok}_under`,
                label: `Total 1 ${home}. ${word} : Moins de ${line}`,
                short: `V1 TM ${line}`,
              },
              {
                key: `${p}_tt_a_${tok}_over`,
                label: `Total 2 ${away}. ${word} : Plus de ${line}`,
                short: `V2 TP ${line}`,
              },
              {
                key: `${p}_tt_a_${tok}_under`,
                label: `Total 2 ${away}. ${word} : Moins de ${line}`,
                short: `V2 TM ${line}`,
              },
            ];
          }),
        pred: (o, h, a) => {
          const m2 = new RegExp(
            `^${p}_tt_([ha])_(\\d+)_(\\d+)_(over|under)$`,
          ).exec(o);
          if (!m2) return false;
          const line = Number(`${m2[2]}.${m2[3]}`);
          const goals = m2[1] === "h" ? h : a;
          return m2[4] === "over" ? goals > line : goals < line;
        },
      }),
    );

    // 7) Score exact de la période
    const scoreKeys: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 0],
      [0, 2],
      [2, 1],
      [1, 2],
      [2, 2],
      [3, 0],
      [0, 3],
    ];
    out.push(
      halfMarketDef({
        key: `${p}_score_exact`,
        label: `Score exact. ${word}`,
        short: `Score exact. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "scores",
        outcomes: () => [
          ...scoreKeys.map(([hh, aa]) => ({
            key: `${p}_sc_${hh}_${aa}`,
            label: `Score exact. ${word} : ${hh}-${aa}`,
            short: `${hh}-${aa}`,
          })),
          {
            key: `${p}_sc_other`,
            label: `Score exact. ${word} : autre`,
            short: "Autre",
          },
        ],
        pred: (o, h, a) =>
          o.endsWith("_other")
            ? !scoreKeys.some(([hh, aa]) => hh === h && aa === a)
            : (() => {
                const m2 = new RegExp(`^${p}_sc_(\\d+)_(\\d+)$`).exec(o);
                return (
                  Boolean(m2) && h === Number(m2![1]) && a === Number(m2![2])
                );
              })(),
      }),
    );

    // 8) Résultat de la période + total (ligne 1.5)
    out.push(
      halfMarketDef({
        key: `${p}_result_total`,
        label: `Résultat + Total. ${word}`,
        short: `Résultat+Total. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: (home, away) =>
          [
            ["home", `V1 ${home}`],
            ["draw", "Nul"],
            ["away", `V2 ${away}`],
          ].flatMap(([k, lab]) =>
            (["over", "under"] as const).map((dir) => ({
              key: `${p}_rt_${k}_${dir}`,
              label: `${lab} et ${dir === "over" ? "plus" : "moins"} de 1.5 but(s). ${word}`,
              short: `${lab} + ${dir === "over" ? "TP" : "TM"} 1.5`,
            })),
          ),
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_rt_(home|draw|away)_(over|under)$`).exec(
            o,
          );
          if (!m2) return false;
          const res = h > a ? "home" : h === a ? "draw" : "away";
          const side2 = m2[2] === "over" ? h + a > 1.5 : h + a < 1.5;
          return m2[1] === res && side2;
        },
      }),
    );

    // 9) Double chance de la période + total (ligne 1.5)
    out.push(
      halfMarketDef({
        key: `${p}_dc_total`,
        label: `Double chance + Total. ${word}`,
        short: `DC+Total. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: () =>
          dcKeys.flatMap(([k, lab]) =>
            (["over", "under"] as const).map((dir) => ({
              key: `${p}_dct_${k}_${dir}`,
              label: `${lab} et ${dir === "over" ? "plus" : "moins"} de 1.5 but(s). ${word}`,
              short: `${lab} + ${dir === "over" ? "TP" : "TM"} 1.5`,
            })),
          ),
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_dct_(1x|12|x2)_(over|under)$`).exec(o);
          if (!m2) return false;
          const dcHit =
            m2[1] === "1x" ? h >= a : m2[1] === "12" ? h !== a : a >= h;
          const side2 = m2[2] === "over" ? h + a > 1.5 : h + a < 1.5;
          return dcHit && side2;
        },
      }),
    );

    // 10) Nombre exact de buts par équipe dans la période
    out.push(
      halfMarketDef({
        key: `${p}_team_exact_goals`,
        label: `Buts exacts par équipe. ${word}`,
        short: `Buts/équipe. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "teams",
        outcomes: (home, away) =>
          (["h", "a"] as const).flatMap((sd) => {
            const team = sd === "h" ? home : away;
            return ["0", "1", "2p"].map((n) => ({
              key: `${p}_teg_${sd}_${n}`,
              label: `${team} : ${n === "2p" ? "2 buts ou plus" : `${n} but(s)`} — ${word}`,
              short: `${sd === "h" ? "V1" : "V2"} ${n === "2p" ? "2+" : n}`,
            }));
          }),
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_teg_([ha])_(\\d|2p)$`).exec(o);
          if (!m2) return false;
          const goals = m2[1] === "h" ? h : a;
          return m2[2] === "2p" ? goals >= 2 : goals === Number(m2[2]);
        },
      }),
    );

    // 11) Une équipe n'encaisse pas de but dans la période
    out.push(
      halfMarketDef({
        key: `${p}_clean_sheet`,
        label: `Une équipe n'encaisse pas. ${word}`,
        short: `Cage inviolée. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "teams",
        outcomes: (home, away) => [
          { key: `${p}_cs_h_oui`, label: `${home} n'encaisse pas — ${word} : Oui`, short: "V1 Oui" },
          { key: `${p}_cs_h_non`, label: `${home} n'encaisse pas — ${word} : Non`, short: "V1 Non" },
          { key: `${p}_cs_a_oui`, label: `${away} n'encaisse pas — ${word} : Oui`, short: "V2 Oui" },
          { key: `${p}_cs_a_non`, label: `${away} n'encaisse pas — ${word} : Non`, short: "V2 Non" },
        ],
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_cs_([ha])_(oui|non)$`).exec(o);
          if (!m2) return false;
          const conceded = m2[1] === "h" ? a : h;
          const hit = conceded === 0;
          return m2[2] === "oui" ? hit : !hit;
        },
      }),
    );

    // 12) Les deux marquent + total 1,5 dans la période
    out.push(
      halfMarketDef({
        key: `${p}_btts_total`,
        label: `Les deux marquent + Total. ${word}`,
        short: `2M + Total. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: () =>
          (["over", "under"] as const).flatMap((dir) => [
            {
              key: `${p}_bt_${dir}_oui`,
              label: `Les deux marquent et ${dir === "over" ? "plus" : "moins"} de 1,5 but — ${word} : Oui`,
              short: `2M ${dir === "over" ? "TP" : "TM"} 1,5 Oui`,
            },
            {
              key: `${p}_bt_${dir}_non`,
              label: `Les deux marquent et ${dir === "over" ? "plus" : "moins"} de 1,5 but — ${word} : Non`,
              short: `2M ${dir === "over" ? "TP" : "TM"} 1,5 Non`,
            },
          ]),
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_bt_(over|under)_(oui|non)$`).exec(o);
          if (!m2) return false;
          const both = h > 0 && a > 0;
          const side2 = m2[1] === "over" ? h + a > 1.5 : h + a < 1.5;
          const hit = both && side2;
          return m2[2] === "oui" ? hit : !hit;
        },
      }),
    );

    // 13) Une équipe gagne la période sans encaisser
    out.push(
      halfMarketDef({
        key: `${p}_team_win_to_nil`,
        label: `Une équipe gagne sans encaisser. ${word}`,
        short: `Gagne à 0. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "teams",
        outcomes: (home, away) => [
          { key: `${p}_wtn_h_oui`, label: `${home} gagne sans encaisser — ${word} : Oui`, short: "V1 Oui" },
          { key: `${p}_wtn_h_non`, label: `${home} gagne sans encaisser — ${word} : Non`, short: "V1 Non" },
          { key: `${p}_wtn_a_oui`, label: `${away} gagne sans encaisser — ${word} : Oui`, short: "V2 Oui" },
          { key: `${p}_wtn_a_non`, label: `${away} gagne sans encaisser — ${word} : Non`, short: "V2 Non" },
        ],
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_wtn_([ha])_(oui|non)$`).exec(o);
          if (!m2) return false;
          const hit = m2[1] === "h" ? h > 0 && a === 0 : a > 0 && h === 0;
          return m2[2] === "oui" ? hit : !hit;
        },
      }),
    );


    // 14) Total d'une équipe dans la période (0,5 · 1,5)
    out.push(
      ...(["h", "a"] as const).map((sd) =>
        halfMarketDef({
          key: `${p}_${sd === "h" ? "home" : "away"}_total`,
          label: `Total ${sd === "h" ? "1" : "2"}. ${word}`,
          short: `Total ${sd === "h" ? "1" : "2"}. ${p === "ht" ? "1ère" : "2ème"} MT`,
          side,
          category: "teams",
          outcomes: (home, away) => {
            const team = sd === "h" ? home : away;
            return [0.5, 1.5].flatMap((line) => {
              const tok = lineToken(line);
              return [
                {
                  key: `${p}_${sd}t_${tok}_over`,
                  label: `${team} : plus de ${line} but(s) — ${word}`,
                  short: `TP ${line}`,
                },
                {
                  key: `${p}_${sd}t_${tok}_under`,
                  label: `${team} : moins de ${line} but(s) — ${word}`,
                  short: `TM ${line}`,
                },
              ];
            });
          },
          pred: (o, h, a) => {
            const m2 = new RegExp(`^${p}_([ha])t_(\\d+)_(\\d+)_(over|under)$`).exec(o);
            if (!m2) return false;
            const goals = m2[1] === "h" ? h : a;
            const line = Number(`${m2[2]}.${m2[3]}`);
            return m2[4] === "over" ? goals > line : goals < line;
          },
        }),
      ),
    );

    // 15) Parité du total de buts d'une équipe dans la période
    out.push(
      halfMarketDef({
        key: `${p}_team_odd_even`,
        label: `Pair / Impair par équipe. ${word}`,
        short: `Pair/Impair équipe. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "teams",
        outcomes: (home, away) => [
          { key: `${p}_toe_h_pair`, label: `${home} : buts pairs — ${word}`, short: "V1 Pair" },
          { key: `${p}_toe_h_impair`, label: `${home} : buts impairs — ${word}`, short: "V1 Impair" },
          { key: `${p}_toe_a_pair`, label: `${away} : buts pairs — ${word}`, short: "V2 Pair" },
          { key: `${p}_toe_a_impair`, label: `${away} : buts impairs — ${word}`, short: "V2 Impair" },
        ],
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_toe_([ha])_(pair|impair)$`).exec(o);
          if (!m2) return false;
          const goals = m2[1] === "h" ? h : a;
          return m2[2] === "pair" ? goals % 2 === 0 : goals % 2 === 1;
        },
      }),
    );

    // 16) Les deux équipes marquent dans la période (0,5 but)
    out.push(
      halfMarketDef({
        key: `${p}_both_teams_over`,
        label: `Les deux équipes marquent dans la période`,
        short: `2 équipes marquent. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: () => [
          { key: `${p}_bto_oui`, label: `Les deux équipes marquent — ${word} : Oui`, short: "Oui" },
          { key: `${p}_bto_non`, label: `Les deux équipes marquent — ${word} : Non`, short: "Non" },
        ],
        pred: (o, h, a) => {
          const hit = h > 0 && a > 0;
          return o.endsWith("_oui") ? hit : !hit;
        },
      }),
    );

    // 17) Groupes de scores exacts de la période
    out.push(
      halfMarketDef({
        key: `${p}_score_group`,
        label: `Score exact (groupes). ${word}`,
        short: `Groupes scores. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        category: "scores",
        outcomes: () => [
          { key: `${p}_sg_a`, label: `0-0, 1-0 ou 0-1 — ${word}`, short: "0-0 · 1-0 · 0-1" },
          { key: `${p}_sg_b`, label: `1-1, 2-0 ou 0-2 — ${word}`, short: "1-1 · 2-0 · 0-2" },
          { key: `${p}_sg_c`, label: `2-1, 1-2 ou 2-2 — ${word}`, short: "2-1 · 1-2 · 2-2" },
          { key: `${p}_sg_d`, label: `3 buts ou plus pour une équipe — ${word}`, short: "3+" },
        ],
        pred: (o, h, a) => {
          if (o.endsWith("_sg_a")) return h + a <= 1;
          if (o.endsWith("_sg_b")) return h + a === 2;
          if (o.endsWith("_sg_c")) return h + a === 3 || (h + a === 4 && h === 2 && a === 2);
          return h >= 3 || a >= 3;
        },
      }),
    );


    // 18) Au moins N buts dans la période
    out.push(
      halfMarketDef({
        key: `${p}_total_at_least`,
        label: `Au moins N buts. ${word}`,
        short: `Au moins N. ${p === "ht" ? "1ère" : "2ème"} MT`,
        side,
        outcomes: () =>
          [1, 2].map((n) => ({
            key: `${p}_tal_${n}_plus`,
            label: `Au moins ${n} but(s) — ${word}`,
            short: `${n}+`,
          })),
        pred: (o, h, a) => {
          const m2 = new RegExp(`^${p}_tal_(\\d)_plus$`).exec(o);
          return m2 ? h + a >= Number(m2[1]) : false;
        },
      }),
    );

  }
  return out;
}

/* ---------------------------------------------------------------------------------------------
 * Temps des buts — processus de Poisson non homogène calibré sur la CDF officielle du temps des
 * buts (`goalTimeCDF`, buckets historiques) et sur les taux de buts restants du modèle joint.
 * Aucun marché n'est publié en live (fermeture à la 1ère minute) : les bornes d'intervalle
 * n'auraient plus de sens sur un temps déjà écoulé.
 * ------------------------------------------------------------------------------------------- */

const GOAL_INTERVALS: Array<[string, number, number]> = [
  ["1_15", 0, 15],
  ["16_30", 15, 30],
  ["31_45", 30, 45],
  ["46_60", 45, 60],
  ["61_75", 60, 75],
  ["76_90", 75, 90],
];

function intervalTokenOf(minute: number): string | null {
  const m = Math.max(0, Math.round(minute));
  for (const [tok, , hi] of GOAL_INTERVALS) if (m <= hi) return tok;
  return "76_90";
}

function intervalBounds(token: string): [number, number] | null {
  const found = GOAL_INTERVALS.find(([t]) => t === token);
  return found ? [found[1], found[2]] : null;
}

function poissonCdf(lam: number, k: number): number {
  if (k < 0) return 0;
  let term = Math.exp(-lam);
  let sum = term;
  for (let i = 1; i <= k; i++) {
    term *= lam / i;
    sum += term;
  }
  return Math.min(1, sum);
}

function goalProcess(s: LiveHalfSplitModel) {
  const lam = Math.max(1e-6, s.lamH + s.lamA);
  const Lam = (t: number) => lam * goalTimeCDF(t);
  return {
    lam,
    q: s.lamH / lam,
    pIn: (a: number, b: number) => 1 - Math.exp(-(Lam(b) - Lam(a))),
    pNone: Math.exp(-lam),
    pAtLeast: (n: number) => 1 - poissonCdf(lam, n - 1),
  };
}

function goalTimingWin(
  market: string,
  outcome: string,
  seq: Array<{ minute: number; side: "home" | "away" }>,
): boolean {
  const revised = outcome.endsWith("__v2");
  if (revised) outcome = outcome.slice(0, -4);
  const first = seq[0] ?? null;
  const last = seq[seq.length - 1] ?? null;

  if (market === "first_goal_interval") {
    if (outcome === "fg_none") return seq.length === 0;
    return first != null && intervalTokenOf(first.minute) === outcome.slice(3);
  }
  if (market === "last_goal_interval") {
    if (outcome === "lg_none") return seq.length === 0;
    return last != null && intervalTokenOf(last.minute) === outcome.slice(3);
  }
  if (market === "goal_in_interval") {
    const m = /^gi_(\d+)_(\d+)_(oui|non)$/.exec(outcome);
    if (!m) return false;
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    const hit = seq.some((g) => revised
      ? g.minute >= lo && (g.minute <= hi || (hi === 90 && g.minute > 90))
      : g.minute > lo && g.minute <= hi);
    return m[3] === "oui" ? hit : !hit;
  }
  if (market === "team_goal_in_interval") {
    const m = /^ti_([ha])_(\d+)_(\d+)_(oui|non)$/.exec(outcome);
    if (!m) return false;
    const side = m[1] === "h" ? "home" : "away";
    const lo = Number(m[2]);
    const hi = Number(m[3]);
    const hit = seq.some(
      (g) => g.side === side && (revised
        ? g.minute >= lo && (g.minute <= hi || (hi === 90 && g.minute > 90))
        : g.minute > lo && g.minute <= hi),
    );
    return m[4] === "oui" ? hit : !hit;
  }
  if (market.endsWith("_first_goal_interval") || market.endsWith("_last_goal_interval")) {
    const m = /^(tfgi|tlgi)_([ha])_(.+)$/.exec(outcome);
    if (!m) return false;
    const side = m[2] === "h" ? "home" : "away";
    const mine = seq.filter((g) => g.side === side);
    if (m[3] === "none") return mine.length === 0;
    const isFirst = market.endsWith("_first_goal_interval");
    const target = isFirst ? mine[0] : mine[mine.length - 1];
    return target != null && intervalTokenOf(target.minute) === m[3];
  }
  if (market === "nth_goal_interval") {
    const m = /^ngi(\d)_(.+)$/.exec(outcome);
    if (!m) return false;
    const n = Number(m[1]);
    if (m[2] === "none") return seq.length < n;
    return seq.length >= n && intervalTokenOf(seq[n - 1].minute) === m[2];
  }
  if (market === "goals_by_interval_exact") {
    const m = /^gie_(\d+)_(\d+)_(\d)$/.exec(outcome);
    if (!m) return false;
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    const n = seq.filter((g) => g.minute > lo && (g.minute <= hi || (revised && hi === 90 && g.minute > 90))).length;
    return m[3] === "2" ? n >= 2 : n === Number(m[3]);
  }
  if (market === "nth_goal_team") {
    const m = /^ng(\d+)_(home|away|none)$/.exec(outcome);
    if (!m) return false;
    const n = Number(m[1]);
    if (m[2] === "none") return seq.length < n;
    return seq.length >= n && seq[n - 1].side === m[2];
  }
  if (market === "score_after_goals") {
    const m = /^sa(\d+)_(less|(\d+)_(\d+))$/.exec(outcome);
    if (!m) return false;
    const k = Number(m[1]);
    if (m[2] === "less") return seq.length < k;
    const hh = seq.slice(0, k).filter((g) => g.side === "home").length;
    const aa = seq.slice(0, k).filter((g) => g.side === "away").length;
    return seq.length >= k && hh === Number(m[3]) && aa === Number(m[4]);
  }
  return false;
}

const GOAL_TIMING_MARKETS = new Set([
  "home_first_goal_interval",
  "away_first_goal_interval",
  "home_last_goal_interval",
  "away_last_goal_interval",
  "nth_goal_interval",
  "goals_by_interval_exact",
  "first_goal_interval",
  "last_goal_interval",
  "goal_in_interval",
  "team_goal_in_interval",
  "nth_goal_team",
  "score_after_goals",
]);

/** Fabrique commune des marchés du temps des buts (cotés par le processus de buts, fermés en live). */
function goalTimingMarket(opts: {
  key: string;
  label: string;
  short: string;
  category?: string;
  partition?: boolean;
  outcomes: (home: string, away: string) => OutcomeSpec[];
  prob: (outcome: string, s: LiveHalfSplitModel) => number;
}): MarketDef {
  return {
    key: opts.key,
    label: opts.label,
    short: opts.short,
    category: (opts.category ?? "goals") as MarketDef["category"],
    partition: opts.partition ?? false,
    liveCloseMinute: 1,
    // Nouvelles clés versionnées : les tickets déjà placés conservent leurs anciennes règles.
    outcomes: (home, away) => opts.outcomes(home, away).map((o) => ({ ...o, key: `${o.key}__v2` })),
    // Règlement sur la chronologie vérifiée uniquement (voir `marketSettle`).
    win: () => false,
    splitProb: (o, s) => Math.min(1, Math.max(0, opts.prob(o.replace(/__v2$/, ""), s))),
  };
}

function goalTimingMarkets(): MarketDef[] {
  const intervalOutcomes = (
    prefix: string,
    noneLabel: string,
  ): OutcomeSpec[] => [
    {
      key: `${prefix}_none`,
      label: `${noneLabel} : aucun but`,
      short: "Aucun",
    },
    ...GOAL_INTERVALS.map(([tok]) => {
      const [lo, hi] = tok.split("_");
      return {
        key: `${prefix}_${tok}`,
        label: `${noneLabel} : ${lo}'–${hi}'`,
        short: `${lo}-${hi}`,
      };
    }),
  ];

  const defs: MarketDef[] = [
    goalTimingMarket({
      key: "first_goal_interval",
      label: "Intervalle du 1er but",
      short: "1er but (tranche)",
      partition: true,
      outcomes: () => intervalOutcomes("fg", "1er but"),
      prob: (o, s) => {
        const p = goalProcess(s);
        if (o === "fg_none") return p.pNone;
        const bounds = intervalBounds(o.slice(3));
        if (!bounds) return 0;
        const before = Math.exp(-p.lam * goalTimeCDF(bounds[0]));
        return before * p.pIn(bounds[0], bounds[1]);
      },
    }),
    goalTimingMarket({
      key: "last_goal_interval",
      label: "Intervalle du dernier but",
      short: "Dernier but (tranche)",
      partition: true,
      outcomes: () => intervalOutcomes("lg", "Dernier but"),
      prob: (o, s) => {
        const p = goalProcess(s);
        if (o === "lg_none") return p.pNone;
        const bounds = intervalBounds(o.slice(3));
        if (!bounds) return 0;
        return (
          p.pIn(bounds[0], bounds[1]) *
          Math.exp(-(p.lam - p.lam * goalTimeCDF(bounds[1])))
        );
      },
    }),
    goalTimingMarket({
      key: "goal_in_interval",
      label: "But marqué pendant la tranche",
      short: "But par tranche",
      outcomes: () =>
        GOAL_INTERVALS.flatMap(([tok, lo, hi]) => [
          {
            key: `gi_${tok}_oui`,
            label: `Un but sera marqué entre ${lo}' et ${hi}' : Oui`,
            short: `${lo}-${hi} Oui`,
          },
          {
            key: `gi_${tok}_non`,
            label: `Un but sera marqué entre ${lo}' et ${hi}' : Non`,
            short: `${lo}-${hi} Non`,
          },
        ]),
      prob: (o, s) => {
        const p = goalProcess(s);
        const m = /^gi_(\d+)_(\d+)_(oui|non)$/.exec(o);
        if (!m) return 0;
        const bounds = intervalBounds(`${m[1]}_${m[2]}`);
        if (!bounds) return 0;
        const hit = p.pIn(bounds[0], bounds[1]);
        return m[3] === "oui" ? hit : 1 - hit;
      },
    }),
    goalTimingMarket({
      key: "team_goal_in_interval",
      label: "But d'une équipe pendant la tranche",
      short: "But équipe/tranche",
      category: "teams",
      outcomes: (home, away) =>
        GOAL_INTERVALS.flatMap(([tok, lo, hi]) =>
          (["h", "a"] as const).flatMap((side) => {
            const team = side === "h" ? home : away;
            return [
              {
                key: `ti_${side}_${tok}_oui`,
                label: `${team} marquera entre ${lo}' et ${hi}' : Oui`,
                short: `${side === "h" ? "V1" : "V2"} ${lo}-${hi} Oui`,
              },
              {
                key: `ti_${side}_${tok}_non`,
                label: `${team} marquera entre ${lo}' et ${hi}' : Non`,
                short: `${side === "h" ? "V1" : "V2"} ${lo}-${hi} Non`,
              },
            ];
          }),
        ),
      prob: (o, s) => {
        const m = /^ti_([ha])_(\d+)_(\d+)_(oui|non)$/.exec(o);
        if (!m) return 0;
        const bounds = intervalBounds(`${m[2]}_${m[3]}`);
        if (!bounds) return 0;
        const lamSide = m[1] === "h" ? s.lamH : s.lamA;
        const hit =
          1 -
          Math.exp(
            -lamSide * (goalTimeCDF(bounds[1]) - goalTimeCDF(bounds[0])),
          );
        return m[4] === "oui" ? hit : 1 - hit;
      },
    }),
    goalTimingMarket({
      key: "nth_goal_team",
      label: "Équipe qui marque le n-ième but",
      short: "n-ième but",
      category: "teams",
      outcomes: () =>
        [1, 2, 3, 4, 5].flatMap((n) => [
          {
            key: `ng${n}_home`,
            label: `${n}e but : Équipe 1`,
            short: `${n}e : Éq. 1`,
          },
          {
            key: `ng${n}_away`,
            label: `${n}e but : Équipe 2`,
            short: `${n}e : Éq. 2`,
          },
          {
            key: `ng${n}_none`,
            label: `${n}e but : aucun (moins de ${n} but)`,
            short: `${n}e : aucun`,
          },
        ]),
      prob: (o, s) => {
        const p = goalProcess(s);
        const m = /^ng(\d+)_(home|away|none)$/.exec(o);
        if (!m) return 0;
        const n = Number(m[1]);
        if (m[2] === "none") return poissonCdf(p.lam, n - 1);
        return p.pAtLeast(n) * (m[2] === "home" ? p.q : 1 - p.q);
      },
    }),
    ...(["h", "a"] as const).flatMap((side) => [
      goalTimingMarket({
        key: side === "h" ? "home_first_goal_interval" : "away_first_goal_interval",
        label: "Intervalle du 1er but d'une équipe",
        short: side === "h" ? "1er but V1" : "1er but V2",
        category: "teams",
        outcomes: (home, away) => {
          const team = side === "h" ? home : away;
          return [
            { key: `${side === "h" ? "tfgi_h" : "tfgi_a"}_none`, label: `${team} ne marque pas`, short: "Aucun" },
            ...GOAL_INTERVALS.map(([tok]) => {
              const [lo, hi] = tok.split("_");
              return {
                key: `${side === "h" ? "tfgi_h" : "tfgi_a"}_${tok}`,
                label: `${team} marque son 1er but entre ${lo}' et ${hi}'`,
                short: `${side === "h" ? "V1" : "V2"} ${lo}-${hi}`,
              };
            }),
          ];
        },
        prob: (o, s2) => {
          if (o.endsWith("_none")) return Math.exp(-(side === "h" ? s2.lamH : s2.lamA));
          const bounds = intervalBounds(o.replace(/^tfgi_[ha]_/, ""));
          if (!bounds) return 0;
          const lamSide = side === "h" ? s2.lamH : s2.lamA;
          return (
            Math.exp(-lamSide * goalTimeCDF(bounds[0])) *
            (1 - Math.exp(-lamSide * (goalTimeCDF(bounds[1]) - goalTimeCDF(bounds[0]))))
          );
        },
      }),
      goalTimingMarket({
        key: side === "h" ? "home_last_goal_interval" : "away_last_goal_interval",
        label: "Intervalle du dernier but d'une équipe",
        short: side === "h" ? "Dernier but V1" : "Dernier but V2",
        category: "teams",
        outcomes: (home, away) => {
          const team = side === "h" ? home : away;
          return [
            { key: `${side === "h" ? "tlgi_h" : "tlgi_a"}_none`, label: `${team} ne marque pas`, short: "Aucun" },
            ...GOAL_INTERVALS.map(([tok]) => {
              const [lo, hi] = tok.split("_");
              return {
                key: `${side === "h" ? "tlgi_h" : "tlgi_a"}_${tok}`,
                label: `${team} marque son dernier but entre ${lo}' et ${hi}'`,
                short: `${side === "h" ? "V1" : "V2"} ${lo}-${hi}`,
              };
            }),
          ];
        },
        prob: (o, s2) => {
          const lamSide = side === "h" ? s2.lamH : s2.lamA;
          if (o.endsWith("_none")) return Math.exp(-lamSide);
          const bounds = intervalBounds(o.replace(/^tlgi_[ha]_/, ""));
          if (!bounds) return 0;
          return (
            (1 - Math.exp(-lamSide * (goalTimeCDF(bounds[1]) - goalTimeCDF(bounds[0])))) *
            Math.exp(-(lamSide - lamSide * goalTimeCDF(bounds[1])))
          );
        },
      }),
    ]),
    goalTimingMarket({
      key: "nth_goal_interval",
      label: "Tranche du n-ième but",
      short: "n-ième but (tranche)",
      outcomes: () =>
        [1, 2, 3].flatMap((n) => [
          { key: `ngi${n}_none`, label: `${n}e but : moins de ${n} but(s)`, short: `${n}e : aucun` },
          ...GOAL_INTERVALS.map(([tok]) => {
            const [lo, hi] = tok.split("_");
            return {
              key: `ngi${n}_${tok}`,
              label: `${n}e but entre ${lo}' et ${hi}'`,
              short: `${n}e ${lo}-${hi}`,
            };
          }),
        ]),
      prob: (o, s2) => {
        const p = goalProcess(s2);
        const m = /^ngi(\d)_(.+)$/.exec(o);
        if (!m) return 0;
        const n = Number(m[1]);
        if (m[2] === "none") return poissonCdf(p.lam, n - 1);
        const bounds = intervalBounds(m[2]);
        if (!bounds) return 0;
        // Le n-ième but tombe dans (a,b] ssi N(a)<n et N(b)>=n.
        // P(N(a)<n) - P(N(b)<n), y compris plusieurs buts dans la tranche.
        return Math.max(0,
          poissonCdf(p.lam * goalTimeCDF(bounds[0]), n - 1) -
          poissonCdf(p.lam * goalTimeCDF(bounds[1]), n - 1),
        );
      },
    }),
    goalTimingMarket({
      key: "goals_by_interval_exact",
      label: "Nombre exact de buts par tranche",
      short: "Buts exacts/tranche",
      outcomes: () =>
        GOAL_INTERVALS.flatMap(([tok, lo, hi]) => [
          { key: `gie_${lo}_${hi}_0`, label: `Aucun but entre ${lo}' et ${hi}'`, short: `${lo}-${hi} : 0` },
          { key: `gie_${lo}_${hi}_1`, label: `1 but entre ${lo}' et ${hi}'`, short: `${lo}-${hi} : 1` },
          { key: `gie_${lo}_${hi}_2`, label: `2 buts ou plus entre ${lo}' et ${hi}'`, short: `${lo}-${hi} : 2+` },
        ]),
      prob: (o, s2) => {
        const m = /^gie_(\d+)_(\d+)_(\d)$/.exec(o);
        if (!m) return 0;
        const p = goalProcess(s2);
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        const mu = p.lam * (goalTimeCDF(hi) - goalTimeCDF(lo));
        const p0 = Math.exp(-mu);
        const p1 = mu * p0;
        return m[3] === "0" ? p0 : m[3] === "1" ? p1 : Math.max(0, 1 - p0 - p1);
      },
    }),
    goalTimingMarket({
      key: "score_after_goals",
      label: "Score après N buts",
      short: "Score après N buts",
      category: "scores",
      outcomes: () =>
        [2, 3, 4].flatMap((k) => [
          {
            key: `sa${k}_less`,
            label: `Score après ${k} buts : moins de ${k} but(s)`,
            short: `<${k} buts`,
          },
          ...Array.from({ length: k + 1 }, (_, goalsHome) => {
            const goalsAway = k - goalsHome;
            return {
              key: `sa${k}_${goalsHome}_${goalsAway}`,
              label: `Score après ${k} buts : ${goalsHome}-${goalsAway}`,
              short: `${goalsHome}-${goalsAway}`,
            };
          }),
        ]),
      prob: (o, s) => {
        const p = goalProcess(s);
        const m = /^sa(\d+)_(less|(\d+)_(\d+))$/.exec(o);
        if (!m) return 0;
        const k = Number(m[1]);
        if (m[2] === "less") return poissonCdf(p.lam, k - 1);
        const j = Number(m[3]);
        const binomial = (() => {
          let c = 1;
          for (let i = 0; i < j; i++) c = (c * (k - i)) / (i + 1);
          return c * Math.pow(p.q, j) * Math.pow(1 - p.q, k - j);
        })();
        return p.pAtLeast(k) * binomial;
      },
    }),
  ];
  return defs;
}

/**
 * Construit un marché complet (avant-match ou live) à partir du modèle joint unifié.
 */
function buildMarketGroup(
  m: MarketDef,
  home: string,
  away: string,
  model: LiveScoreModel,
  split: LiveHalfSplitModel,
  homeScore: number,
  awayScore: number,
  minute: number,
  isLive: boolean,
  opts?: MarketModelOpts,
  bets?: BetLike[],
): MarketGroup | null {
  if (isLive && m.liveCloseMinute != null && minute >= m.liveCloseMinute) {
    return null;
  }

  const overround = opts?.fixedOverround ?? effectiveMargin(m.key, model.margin);
  const maxOdds = MARKET_MAX_ODDS[m.key] ?? DEFAULT_MAX_ODDS;
  const specs = m.outcomes(home, away).map((o) => clarifyCombinationOutcome(m.key, o));

  // Cas 1 : marché structuré en lignes (total_ou, ht_total_ou, home_total, away_total, handicap_euro)
  if (m.rows) {
    const rowSpecs = m.rows(home, away);
    const builtRows: MarketRow[] = [];
    const builtOutcomes: MarketOutcome[] = [];

    for (const rSpec of rowSpecs) {
      const expectedCols = rSpec.keys.length;
      const rowEntries = rSpec.keys
        .map((k) => specs.find((s) => s.key === k))
        .filter((s): s is OutcomeSpec => Boolean(s))
        .map((s) => {
          const prob = rawProbOnModel(m, s.key, model, split);
          const settled = isLive
            ? marketOutcomeSettled(
                m.key,
                s.key,
                homeScore,
                awayScore,
                minute,
                opts,
              ) ||
              prob < 0.008 ||
              prob > 0.985
            : prob < 0.006 || prob > 0.988;
          return { spec: s, prob, settled };
        });

      // 1X, 12 et X2 peuvent gagner simultanément. Les normaliser comme une
      // partition ferait artificiellement gonfler leurs cotes.
      if (m.independentRowOutcomes) {
        const open = rowEntries.filter((e) => !e.settled && Number.isFinite(e.prob) && e.prob > 1e-9 && e.prob < 1 - 1e-9);
        if (open.length === 0) continue;
        const rowOutcomes: MarketOutcome[] = open.map((e) => ({
          ...e.spec,
          odds: exposureAdjustedOdds(m.key, e.spec.key, binaryOutcomeOdds(e.prob, overround, maxOdds), bets, Boolean(opts?.skipMlCalibrator)),
        }));
        builtRows.push({ label: rSpec.label, outcomes: rowOutcomes });
        builtOutcomes.push(...rowOutcomes);
        continue;
      }

      // Si une issue d'une ligne exclusive est décidée, toute la ligne est retirée.
      if (rowEntries.length < expectedCols || rowEntries.some((e) => e.settled))
        continue;

      const sumRow = rowEntries.reduce((acc, e) => acc + e.prob, 0) || 1;
      const oddsTuple = partitionOutcomeOdds(
        rowEntries.map((e) => e.prob / sumRow),
        overround,
        maxOdds,
      );
      const rowOutcomes: MarketOutcome[] = rowEntries.map((e, idx) => ({
        key: e.spec.key,
        label: e.spec.label,
        short: e.spec.short,
        odds: exposureAdjustedOdds(
          m.key,
          e.spec.key,
          oddsTuple[idx],
          bets,
          Boolean(opts?.skipMlCalibrator),
        ),
      }));

      builtRows.push({ label: rSpec.label, outcomes: rowOutcomes });
      builtOutcomes.push(...rowOutcomes);
    }

    if (builtRows.length === 0) return null;
    return {
      key: m.key,
      label: m.label,
      short: m.short,
      category: m.category,
      outcomes: builtOutcomes,
      rows: builtRows,
    };
  }

  // Cas 2 : marché standard sans sous-lignes
  const entries = specs.map((s) => {
    const prob = rawProbOnModel(m, s.key, model, split);
    const settled = isLive
      ? marketOutcomeSettled(
          m.key,
          s.key,
          homeScore,
          awayScore,
          minute,
          opts,
        ) ||
        prob < 0.006 ||
        prob > 0.985
      : false;
    return { spec: s, prob, settled };
  });

  // Sur les marchés binaires Oui/Non, DNB ou Pair/Impair, on retire la paire complète si un côté est décidé
  if (m.partition && specs.length === 2 && entries.some((e) => e.settled)) {
    return null;
  }

  // Une issue de probabilité nulle (combinaison impossible, ex. « les 2 marquent et moins
  // de 1,5 but ») n'est jamais proposée : ce serait un pari perdu d'avance affiché à 60.00.
  const open = entries.filter(
    (e) => !e.settled && Number.isFinite(e.prob) && e.prob > 1e-9 && e.prob < 1 - 1e-9,
  );
  if (open.length === 0) return null;

  const skipMl = Boolean(opts?.skipMlCalibrator);
  let outcomes: MarketOutcome[];
  if (m.conditionalPartition) {
    // Ex. Draw No Bet : cotation conditionnelle sur les issues décisives (hors nul remboursé)
    const sumDecisive = open.reduce((acc, e) => acc + e.prob, 0);
    if (open.length < 2 || sumDecisive < (isLive ? 0.28 : 0.15)) {
      return null;
    }
    const condProbs = open.map((e) => e.prob / sumDecisive);
    if (isLive && condProbs.some((q) => q < 0.035 || q > 0.965)) {
      return null;
    }
    const oddsList = partitionOutcomeOdds(condProbs, overround, maxOdds);
    outcomes = open.map((e, idx) => ({
      key: e.spec.key,
      label: e.spec.label,
      short: e.spec.short,
      odds: exposureAdjustedOdds(
        m.key,
        e.spec.key,
        oddsList[idx],
        bets,
        skipMl,
      ),
    }));
  } else if (m.partition && open.length >= 2) {
    const sumOpen = open.reduce((acc, e) => acc + e.prob, 0);
    if (sumOpen > 0.96) {
      const oddsList = partitionOutcomeOdds(
        open.map((e) => e.prob / sumOpen),
        overround,
        maxOdds,
      );
      outcomes = open.map((e, idx) => ({
        key: e.spec.key,
        label: e.spec.label,
        short: e.spec.short,
        odds: exposureAdjustedOdds(
          m.key,
          e.spec.key,
          oddsList[idx],
          bets,
          skipMl,
        ),
      }));
    } else {
      outcomes = open.map((e) => ({
        key: e.spec.key,
        label: e.spec.label,
        short: e.spec.short,
        odds: exposureAdjustedOdds(
          m.key,
          e.spec.key,
          binaryOutcomeOdds(e.prob, overround, maxOdds),
          bets,
          skipMl,
        ),
      }));
    }
  } else {
    outcomes = open.map((e) => ({
      key: e.spec.key,
      label: e.spec.label,
      short: e.spec.short,
      odds: exposureAdjustedOdds(
        m.key,
        e.spec.key,
        binaryOutcomeOdds(e.prob, overround, maxOdds),
        bets,
        skipMl,
      ),
    }));
  }

  return {
    key: m.key,
    label: m.label,
    short: m.short,
    category: m.category,
    outcomes,
  };
}

export function buildMarkets(
  home: string,
  away: string,
  opts?: MarketModelOpts,
  bets?: BetLike[],
): MarketGroup[] {
  const model = liveScoreModel(home, away, 0, 0, 0, opts);
  const split = liveHalfSplitModel(home, away, 0, 0, 0, opts, model);
  const out: MarketGroup[] = [];
  const activeKeys = activeMarketKeySet();
  for (const m of MARKETS) {
    if (!activeKeys.has(m.key)) continue;
    if (BOOK_ONLY_MARKETS.has(m.key)) continue; // book uniquement : jamais de cote modèle
    const grp = buildMarketGroup(
      m,
      home,
      away,
      model,
      split,
      0,
      0,
      0,
      false,
      opts,
      bets,
    );
    if (grp) out.push(grp);
  }
  return out;
}

export function buildLiveMarkets(
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
  minute: number,
  opts?: MarketModelOpts,
  bets?: BetLike[],
): MarketGroup[] {
  const model = liveScoreModel(home, away, homeScore, awayScore, minute, opts);
  const split = liveHalfSplitModel(
    home,
    away,
    homeScore,
    awayScore,
    minute,
    opts,
    model,
  );
  const out: MarketGroup[] = [];
  const activeKeys = activeMarketKeySet();
  for (const m of MARKETS) {
    if (!activeKeys.has(m.key)) continue;
    if (BOOK_ONLY_MARKETS.has(m.key)) continue; // book uniquement : jamais de cote modèle
    const grp = buildMarketGroup(
      m,
      home,
      away,
      model,
      split,
      homeScore,
      awayScore,
      minute,
      true,
      opts,
      bets,
    );
    if (grp) out.push(grp);
  }
  return out;
}

export function marketOddsFor(
  market: string,
  outcome: string,
  home: string,
  away: string,
  opts?: MarketModelOpts,
  bets?: BetLike[],
): number | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  const model = liveScoreModel(home, away, 0, 0, 0, opts);
  const split = liveHalfSplitModel(home, away, 0, 0, 0, opts, model);
  const grp = buildMarketGroup(
    def,
    home,
    away,
    model,
    split,
    0,
    0,
    0,
    false,
    opts,
    bets,
  );
  return grp?.outcomes.find((o) => o.key === outcome)?.odds ?? null;
}

export function liveMarketOddsFor(
  market: string,
  outcome: string,
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
  minute: number,
  opts?: MarketModelOpts,
  bets?: BetLike[],
): number | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  const model = liveScoreModel(home, away, homeScore, awayScore, minute, opts);
  const split = liveHalfSplitModel(
    home,
    away,
    homeScore,
    awayScore,
    minute,
    opts,
    model,
  );
  const grp = buildMarketGroup(
    def,
    home,
    away,
    model,
    split,
    homeScore,
    awayScore,
    minute,
    true,
    opts,
    bets,
  );
  return grp?.outcomes.find((o) => o.key === outcome)?.odds ?? null;
}

export function marketTitleFor(market: string): string | null {
  return MARKET_BY_KEY.get(market)?.label ?? null;
}

export function marketLabelFor(
  market: string,
  outcome: string,
  home: string,
  away: string,
): string | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  const spec = def.outcomes(home, away).find((o) => o.key === outcome);
  return spec ? spec.label : null;
}

/** Règlement complet d'un pari (victoire, défaite ou remboursement/void ex. DNB sur nul). */
export function marketSettle(
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  events?: MatchTimelineEvent[] | null,
  matchId = 0,
): { won: boolean; voided: boolean } {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return { won: false, voided: true };
  // Les marchés temporels ne peuvent pas être réglés par le prédicat de score seul.
  // Les clés historiques gardent leurs bornes ; les nouvelles utilisent les règles v2.
  // Une chronologie incomplète entraîne le remboursement, jamais une perte par défaut.
  if (GOAL_TIMING_MARKETS.has(market)) {
    const seq = verifiedGoalSequence(homeScore, awayScore, events ?? null);
    if (!seq) return { won: false, voided: true };
    return { won: goalTimingWin(market, outcome, seq), voided: false };
  }
  const tl = extractMatchTimelineStats(homeScore, awayScore, events, matchId);
  if (def.isVoid && def.isVoid(outcome, homeScore, awayScore, tl)) {
    return { won: false, voided: true };
  }
  return {
    won: def.win(outcome, homeScore, awayScore, tl),
    voided: false,
  };
}

export function marketWin(
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  events?: MatchTimelineEvent[] | null,
  matchId = 0,
): boolean {
  return marketSettle(market, outcome, homeScore, awayScore, events, matchId)
    .won;
}

export function closingOddsFor(
  market: string,
  outcome: string,
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
  opts?: MarketModelOpts,
): number | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  if (!def.outcomes(home, away).some((o) => o.key === outcome)) return null;

  const model = liveScoreModel(home, away, 0, 0, 0, opts);
  const split = liveHalfSplitModel(home, away, 0, 0, 0, opts, model);
  const overround = effectiveMargin(market, model.margin);

  if (def.conditionalPartition) {
    const pHome = rawProbOnModel(def, "home", model, split);
    const pAway = rawProbOnModel(def, "away", model, split);
    const sum = pHome + pAway;
    if (sum <= 0.01) return null;
    const condProb = (outcome === "home" ? pHome : pAway) / sum;
    return binaryOutcomeOdds(condProb, overround, 250);
  }

  const prob = rawProbOnModel(def, outcome, model, split);
  if (prob <= 0) return null;
  return binaryOutcomeOdds(prob, overround, 250);
}

export function liveOutcomeProbability(
  market: string,
  outcome: string,
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
  minute: number,
  opts?: MarketModelOpts,
): number | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  if (!def.outcomes(home, away).some((o) => o.key === outcome)) return null;

  if (market === "result") {
    const p = liveResultProbs(home, away, homeScore, awayScore, minute, opts);
    return outcome === "home" ? p.home : outcome === "draw" ? p.draw : p.away;
  }

  if (market === "dnb") {
    const p = liveResultProbs(home, away, homeScore, awayScore, minute, opts);
    const pWin = outcome === "home" ? p.home : p.away;
    // Probabilité équivalente prudente tenant compte du remboursement en cas de nul
    return Math.min(0.98, pWin + p.draw * 0.48);
  }

  const model = liveScoreModel(home, away, homeScore, awayScore, minute, opts);
  const split = liveHalfSplitModel(
    home,
    away,
    homeScore,
    awayScore,
    minute,
    opts,
    model,
  );
  return rawProbOnModel(def, outcome, model, split);
}

export interface CustomMarketGroup {
  key: string;
  label: string;
  short: string;
  outcomes: MarketOutcome[];
  rows?: MarketRow[];
}

export function customMarketOdds(
  markets: CustomMarketGroup[] | null | undefined,
  market: string,
  outcome: string,
): number | null {
  if (!markets || markets.length === 0) return null;
  const g = markets.find((m) => m.key === market);
  if (!g) return null;
  if (g.rows) {
    for (const r of g.rows) {
      const hit = r.outcomes.find((o) => o.key === outcome);
      if (hit) return hit.odds;
    }
    return null;
  }
  return g.outcomes.find((o) => o.key === outcome)?.odds ?? null;
}

export function customMarketLabel(
  markets: CustomMarketGroup[] | null | undefined,
  market: string,
  outcome: string,
): string | null {
  if (!markets || markets.length === 0) return null;
  const g = markets.find((m) => m.key === market);
  if (!g) return null;
  if (g.rows) {
    for (const r of g.rows) {
      const hit = r.outcomes.find((o) => o.key === outcome);
      if (hit) return hit.label;
    }
    return null;
  }
  return g.outcomes.find((o) => o.key === outcome)?.label ?? null;
}

export function marketCatalog(): Array<{
  key: string;
  label: string;
  short: string;
  outcomes: MarketOutcome[];
}> {
  return MARKETS.filter((m) => !RETIRED_MARKETS.includes(m.key)).map((m) => {
    const spec = m.outcomes("Domicile", "Extérieur").map((o) => clarifyCombinationOutcome(m.key, o));
    return {
      key: m.key,
      label: m.label,
      short: m.short,
      outcomes: spec.map((o) => ({
        key: o.key,
        label: o.label,
        short: o.short,
        odds: 2,
      })),
    };
  });
}

/* ============================================================================
 *  MOTEUR DÉDIÉ AUX MATCHS RÉELS AJOUTÉS PAR L'ADMIN (`source === "manual"`)
 *  Totalement isolé du simulateur virtuel (`teamStrength`, calibrateur ML, RNG).
 * ========================================================================== */

export const HT_DEPENDENT_MARKETS = new Set([
  "ht_result",
  "ht_total_ou",
  "ht_ft",
  "highest_scoring_half",
  "first_team_to_score",
  ...halfPeriodMarkets().map((d) => d.key),
  "team_scores_both_halves",
  "goals_in_both_halves",
  "same_result_halves",
  "same_total_halves",
  "btts_both_halves",
  "team_wins_both_halves",
  "team_wins_a_half",
  "halves_total_combo",
  "ht_team_exact_goals",
  "ht_clean_sheet",
  "ht_btts_total",
  "ht_team_win_to_nil",
  "h2_team_exact_goals",
  "h2_clean_sheet",
  "h2_btts_total",
  "h2_team_win_to_nil",
  "ht_total_at_least",
  "h2_total_at_least",
  "ht_home_total",
  "ht_away_total",
  "ht_team_odd_even",
  "ht_both_teams_over",
  "ht_score_group",
  "h2_home_total",
  "h2_away_total",
  "h2_team_odd_even",
  "h2_both_teams_over",
  "h2_score_group",
]);

/** Fail closed when a half/first-goal market requires facts the feed has not verified. */
function hasReliableRealMarketHistory(
  m: RealMatchInput,
  market: string,
  minuteLabel: string | null,
): boolean {
  if (m.status !== "live" || !HT_DEPENDENT_MARKETS.has(market)) return true;
  const h = m.homeScore;
  const a = m.awayScore;
  if (!Number.isInteger(h) || !Number.isInteger(a) || h! < 0 || a! < 0)
    return false;
  if (market === "first_team_to_score") {
    return (
      (h === 0 && a === 0) || hasVerifiedGoalTimeline(h!, a!, m.events ?? null)
    );
  }
  if (!isFirstHalfCompleted(minuteLabel, m.status)) return true;
  if (h === 0 && a === 0) return true;
  const htH = m.htHomeScore;
  const htA = m.htAwayScore;
  return (
    Number.isInteger(htH) &&
    Number.isInteger(htA) &&
    htH! >= 0 &&
    htA! >= 0 &&
    htH! <= h! &&
    htA! <= a!
  );
}

const NEUTRAL_SPLIT_MODEL: LiveHalfSplitModel = {
  htResult: { home: 0.33, draw: 0.34, away: 0.33 },
  htOver: () => 0.5,
  htFt: {
    "1_1": 0.15,
    X_1: 0.12,
    "2_1": 0.05,
    "1_X": 0.06,
    X_X: 0.18,
    "2_X": 0.06,
    "1_2": 0.05,
    X_2: 0.12,
    "2_2": 0.21,
  },
  highestHalf: { h1: 0.3, equal: 0.22, h2: 0.48 },
  firstScorer: { home: 0.45, none: 0.1, away: 0.45 },
  htGrid: [
    [0.22, 0.14, 0.05],
    [0.14, 0.18, 0.09],
    [0.05, 0.09, 0.04],
  ],
  h2Grid: [
    [0.22, 0.14, 0.05],
    [0.14, 0.18, 0.09],
    [0.05, 0.09, 0.04],
  ],
  lamH: 1.35,
  lamA: 1.1,
};

export interface RealMatchInput {
  id: number;
  sport?: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  startsAt: Date | string;
  minute?: string | null;
  homeScore?: number | null;
  awayScore?: number | null;
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  redHome?: number | null;
  redAway?: number | null;
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
  suspended?: boolean | null;
  lastGoalAt?: Date | string | null;
  externalId?: string | null;
  autoSync?: boolean | null;
  events?: MatchTimelineEvent[] | null;
  realStats?: RealMatchLiveStatsInput | null;
  markets?: CustomMarketGroup[] | null;
}

/** Fenêtre post-incident (but / rouge) : bornée à 12 s (spec 10-15 s) — couvre la latence
 * d'affichage des cotes (push < 1 s + marge) sans bloquer les paris plus que nécessaire. */
export const REAL_POST_INCIDENT_SUSPEND_MS = 12_000;

export function isRealMatchPostIncidentSuspended(
  m: Pick<RealMatchInput, "status" | "lastGoalAt">,
  now = Date.now(),
): boolean {
  if (m.status !== "live" || !m.lastGoalAt) return false;
  const ts =
    typeof m.lastGoalAt === "string"
      ? new Date(m.lastGoalAt).getTime()
      : m.lastGoalAt.getTime();
  return (
    Number.isFinite(ts) &&
    now - ts >= 0 &&
    now - ts < REAL_POST_INCIDENT_SUSPEND_MS
  );
}

/**
 * Un match réel en statut `upcoming` dont l'heure officielle de coup d'envoi est atteinte
 * verrouille automatiquement ses paris pré-match jusqu'à ce que l'admin passe le match en
 * direct ou saisisse le score final (empêche tout pari tardif après le coup d'envoi réel).
 */
export function isRealMatchKickoffReached(
  m: Pick<RealMatchInput, "status" | "startsAt">,
  now = Date.now(),
): boolean {
  if (m.status !== "upcoming") return false;
  const startMs =
    typeof m.startsAt === "string"
      ? new Date(m.startsAt).getTime()
      : m.startsAt.getTime();
  return Number.isFinite(startMs) && now >= startMs;
}

function effectiveRealMinuteLabel(
  m: RealMatchInput,
  now = Date.now(),
): string | null {
  if (m.status !== "live") return m.minute ?? null;
  return normalizeRealLiveMinuteLabel(
    {
      source: "manual",
      status: "live",
      minute: m.minute ?? null,
      startsAt: m.startsAt,
      htHomeScore: m.htHomeScore ?? null,
      htAwayScore: m.htAwayScore ?? null,
      events: m.events ?? null,
      realStats: m.realStats
        ? {
            clockSeconds: m.realStats.clockSeconds ?? null,
            clockPeriod: m.realStats.clockPeriod ?? null,
          }
        : null,
    },
    now,
  );
}

export function effectiveMatchMinuteNumber(
  m: {
    source?: string | null;
    status: string;
    minute?: string | null;
    startsAt?: Date | string | null;
    feedSyncedAt?: Date | string | null;
    htHomeScore?: number | null;
    htAwayScore?: number | null;
    events?: Array<{ minute?: number }> | null;
    realStats?: {
      clockSeconds?: number | null;
      clockPeriod?: number | null;
      htHomeScore?: number | null;
      htAwayScore?: number | null;
      updatedAt?: string | null;
    } | null;
  },
  now = Date.now(),
): number {
  if (m.source === "manual" && m.status === "live") {
    return minuteNumber(normalizeRealLiveMinuteLabel(m, now));
  }
  return minuteNumber(m.minute ?? null);
}

/**
 * Calcule les cotes d'affichage 1X2 en direct d'un match réel (`1.01 .. 45.00`) à partir
 * du modèle live complet, même lorsqu'une issue devient quasi acquise (`prob > 0.985` ou `< 0.006`)
 * afin que les cartes et en-têtes ne retombent jamais sur les cotes pré-match `0-0`.
 */
export function computeRealLiveHeadline1x2Odds(m: RealMatchInput): {
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
} {
  if (m.status !== "live" || (m.sport ?? "football") !== "football") {
    return {
      oddsHome: round2(Math.max(1.01, m.oddsHome)),
      oddsDraw: m.oddsDraw != null ? round2(Math.max(1.01, m.oddsDraw)) : null,
      oddsAway: round2(Math.max(1.01, m.oddsAway)),
    };
  }

  const homeScore = m.homeScore ?? 0;
  const awayScore = m.awayScore ?? 0;
  // Cote live du bookmaker de référence : reprise telle quelle (c'est le marché).
  const bookQuote = getLiveQuote(m.homeTeam, m.awayTeam, m.homeScore, m.awayScore);
  if (bookQuote) {
    return {
      oddsHome: round2(bookQuote.oddsHome),
      oddsDraw: round2(bookQuote.oddsDraw),
      oddsAway: round2(bookQuote.oddsAway),
    };
  }
  const effMinuteLabel = effectiveRealMinuteLabel(m);
  const minute = minuteNumber(effMinuteLabel);
  const model = realMatchScoreModel({
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    homeScore,
    awayScore,
    minute,
    minuteLabel: effMinuteLabel,
    isLive: true,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? null,
    realStats: m.realStats ?? null,
    // Cote live réelle du bookmaker quand elle est disponible : elle pilote la cotation.
    providerProbs: getProviderLiveProbs(
      m.homeTeam,
      m.awayTeam,
      homeScore,
      awayScore,
    ),
  });

  const resDef = MARKET_BY_KEY.get("result")!;
  const pH = Math.max(
    0.0005,
    rawProbOnModel(resDef, "home", model, NEUTRAL_SPLIT_MODEL),
  );
  const pD =
    m.oddsDraw != null
      ? Math.max(
          0.0005,
          rawProbOnModel(resDef, "draw", model, NEUTRAL_SPLIT_MODEL),
        )
      : 0;
  const pA = Math.max(
    0.0005,
    rawProbOnModel(resDef, "away", model, NEUTRAL_SPLIT_MODEL),
  );
  const sum = pH + pD + pA || 1;
  const overround = model.margin;

  return {
    oddsHome: round2(
      Math.min(45, Math.max(1.01, 1 / ((pH / sum) * overround))),
    ),
    oddsDraw:
      m.oddsDraw != null
        ? round2(Math.min(45, Math.max(1.01, 1 / ((pD / sum) * overround))))
        : null,
    oddsAway: round2(
      Math.min(45, Math.max(1.01, 1 / ((pA / sum) * overround))),
    ),
  };
}

/**
 * Remplace les prix du modèle par ceux du bookmaker de référence, sur les seuls marchés dont le
 * mapping est certain et vérifiable dans son flux :
 *  - `result` (avant-match uniquement : en direct, la cotation suit déjà ses probabilités) ;
 *  - `double_chance` (1X · 12 · 2X) ;
 *  - `total_ou` (échelle de lignes commune avec notre catalogue).
 *
 * Les marchés exotiques (score exact, MT-Fin, totaux par équipe…) restent calculés sur la grille
 * interne : le flux ne les expose pas de façon univoque, et une cote attribuée au mauvais marché
 * serait pire que pas de cote du tout.
 */
/**
 * Score exact : quand le catalogage complet du match est disponible (`gameEvents`), les issues
 * reprennent **les cotes du bookmaker** (groupId 136, `params` = [buts domicile, buts extérieur]).
 */
/** A fresh explicit group suspension must override older detailed caches. */
function usableProviderLines(quote: ProviderQuote): GameLinesQuote | null {
  const lines = getGameLines(quote.gameId);
  if (!lines || (!quote.blockedGroupIds?.length && !quote.blockedLines?.length)) return lines;
  const blocked = new Set(quote.blockedGroupIds);
  const lineBlocked = (groupId: number, line: number) => quote.blockedLines?.some(b => b.groupId === groupId &&
    (groupId === 2 ? Math.abs(b.line) === Math.abs(line) : b.line === line)) ?? false;
  return {
    ...lines,
    totals: blocked.has(17) ? [] : lines.totals.filter(t => !lineBlocked(17, t.line)),
    handicaps: blocked.has(2) ? [] : lines.handicaps.filter(h => !lineBlocked(2, h.line)),
    teamTotals: {
      home: blocked.has(15) ? [] : lines.teamTotals.home.filter(t => !lineBlocked(15, t.line)),
      away: blocked.has(62) ? [] : lines.teamTotals.away.filter(t => !lineBlocked(62, t.line)),
    },
    btts: blocked.has(19) ? null : lines.btts,
    resultBtts: blocked.has(11212) ? {home:null,draw:null,away:null} : lines.resultBtts,
    dcBtts: blocked.has(11412) ? {"1X":null,"12":null,"X2":null} : lines.dcBtts,
    exactScore: blocked.has(136) ? [] : lines.exactScore,
    otherScoreOdds: blocked.has(136) ? null : lines.otherScoreOdds,
  };
}
function usableProviderGameMarkets(quote: ProviderQuote) {
  return quote.blockedGroupIds?.includes(136) ? null : getGameMarkets(quote.gameId);
}

function applyProviderExactScore(
  groups: MarketGroup[],
  quote: ProviderQuote,
): void {
  // Catalogue complet (famille 136 + « autre score ») prioritaire sur le flux « Goals ».
  const rich = usableProviderLines(quote);
  const game = usableProviderGameMarkets(quote);
  const lines =
    rich && rich.exactScore.length > 0
      ? rich.exactScore
      : (game?.exactScore ?? []);
  const other =
    rich && rich.exactScore.length > 0
      ? rich.otherScoreOdds
      : (game?.otherScoreOdds ?? null);
  if (lines.length === 0 && other == null) return;
  const byKey = new Map(lines.map((l) => [`${l.home}_${l.away}`, l.odds]));
  const completeListedScores = byKey.size === SCORE_EXACT_LISTED.size &&
    [...SCORE_EXACT_LISTED].every((key) => byKey.has(key));
  if (other != null && completeListedScores) byKey.set("other", other);
  for (const g of groups) {
    if (g.key !== "score_exact") continue;
    g.outcomes = g.outcomes.flatMap((o) => {
      const odds = byKey.get(o.key);
      return odds == null ? [] : [{ ...o, odds: round2(odds) }];
    });
  }
}

/**
 * Marchés « servis par le book uniquement » : construits à partir des sous-jeux réellement
 * cotés (2ème mi-temps, corners). Aucune ligne sans cote du book n'est exposée, donc aucune
 * cote inventée — et rien à afficher si le match n'a pas de catalogue.
 */
/** Description d'une famille de statistiques servie par le book (clés + échelles). */
type BookStatFamily = {
  totalKey: string;
  totalPrefix: string;
  totalLines: number[];
  handicapKey?: string;
  handicapPrefix?: string;
  handicapLines?: number[];
};

/**
 * Familles de statistiques : clés de marché, préfixes d'issues et échelles de lignes.
 * Les préfixes sont ceux lus par le règlement (`settleBookOnly`).
 */
const BOOK_STAT_FAMILIES: Partial<Record<SubGameKind, BookStatFamily>> = {
  corners: {
    totalKey: "corners_total_ou",
    totalPrefix: "co",
    totalLines: CORNERS_TOTAL_LINES,
    handicapKey: "corners_handicap",
    handicapPrefix: "cha",
    handicapLines: CORNERS_HANDICAP_LINES,
  },
  cards: {
    totalKey: "cards_total_ou",
    totalPrefix: "cd",
    totalLines: CARDS_TOTAL_LINES,
    handicapKey: "cards_handicap",
    handicapPrefix: "cdh",
    handicapLines: CARDS_HANDICAP_LINES,
  },
  shots: {
    totalKey: "shots_on_target_total_ou",
    totalPrefix: "sot",
    totalLines: SHOTS_ON_TARGET_LINES,
    handicapKey: "shots_on_target_handicap",
    handicapPrefix: "soth",
    handicapLines: SHOTS_ON_TARGET_HANDICAP_LINES,
  },
  shots_total: {
    totalKey: "shots_total_ou",
    totalPrefix: "st",
    totalLines: SHOTS_TOTAL_LINES,
    handicapKey: "shots_total_handicap",
    handicapPrefix: "sth",
    handicapLines: SHOTS_TOTAL_HANDICAP_LINES,
  },
  fouls: {
    totalKey: "fouls_total_ou",
    totalPrefix: "fl",
    totalLines: FOULS_TOTAL_LINES,
    handicapKey: "fouls_handicap",
    handicapPrefix: "flh",
    handicapLines: FOULS_HANDICAP_LINES,
  },
  offsides: {
    totalKey: "offsides_total_ou",
    totalPrefix: "of",
    totalLines: OFFSIDES_TOTAL_LINES,
    handicapKey: "offsides_handicap",
    handicapPrefix: "ofh",
    handicapLines: OFFSIDES_HANDICAP_LINES,
  },
};

/**
 * Marchés « servis par le book uniquement » : construits à partir des sous-jeux réellement
 * cotés (2ème mi-temps, corners, cartons, tirs, fautes, hors-jeu). Aucune ligne sans cote du
 * book n'est exposée, donc aucune cote inventée — et rien à afficher si le book ne cote pas.
 */
export function buildBookOnlyMarkets(
  lines: GameLinesQuote | null,
  home: string,
  away: string,
): MarketGroup[] {
  if (!lines) return [];
  const out: MarketGroup[] = [];
  const push = (key: string, group: MarketGroup | null) => {
    if (!group) return;
    if (!isMarketActive(key)) return;
    if (out.some((g) => g.key === key)) return; // une seule citation par famille
    group.outcomes = group.outcomes.map((o) => clarifyCombinationOutcome(key, o));
    if (group.rows) group.rows = group.rows.map((r) => ({ ...r, outcomes: r.outcomes.map((o) => clarifyCombinationOutcome(key, o)) }));
    out.push(group);
  };

  // « Les deux équipes vont marquer » : cote du book (groupe 19), jamais recalculée.
  if (lines.btts) {
    push("btts", {
      key: "btts",
      label: "Les deux équipes vont marquer",
      short: "Les 2 marquent",
      category: "main",
      outcomes: [
        {
          key: "oui",
          label: "Les deux équipes vont marquer : Oui",
          short: "Oui",
          odds: round2(lines.btts.yes),
        },
        {
          key: "non",
          label: "Les deux équipes vont marquer : Non",
          short: "Non",
          odds: round2(lines.btts.no),
        },
      ],
    });
  }

  // « 1X2 + Chaque équipe va marquer » (groupe 11212) : trois combinaisons, chacune cotée
  // en Oui/Non par le book. Les cotes sont reprises telles quelles, jamais recalculées.
  {
    const pairs: Array<[string, string, string, TwoWayOdds | null]> = [
      ["home", `V1 ${home}`, "V1", lines.resultBtts?.home ?? null],
      ["draw", "X", "X", lines.resultBtts?.draw ?? null],
      ["away", `V2 ${away}`, "V2", lines.resultBtts?.away ?? null],
    ];
    const outcomes = pairs.flatMap(([key, prefix, shortPrefix, pair]) => {
      if (!pair) return [];
      return [
        {
          key: `${key}_yes`,
          label: `${prefix} et les deux marquent : Oui`,
          short: `${shortPrefix} et Oui`,
          odds: round2(pair.yes),
        },
        {
          key: `${key}_no`,
          label: `${prefix} et les deux marquent : Non`,
          short: `${shortPrefix} et Non`,
          odds: round2(pair.no),
        },
      ];
    });
    if (outcomes.length > 0) {
      push("result_btts", {
        key: "result_btts",
        label: "Résultat et les deux équipes vont marquer",
        short: "1x2 + Les 2 marquent",
        category: "main",
        outcomes,
      });
    }
  }

  // « Double chance + Les deux équipes vont marquer » (groupe 11412).
  {
    const pairs: Array<[string, TwoWayOdds | null]> = [
      ["1X", lines.dcBtts?.["1X"] ?? null],
      ["12", lines.dcBtts?.["12"] ?? null],
      ["X2", lines.dcBtts?.["X2"] ?? null],
    ];
    const outcomes = pairs.flatMap(([key, pair]) => {
      if (!pair) return [];
      return [
        {
          key: `${key}_yes`,
          label: `${key} et les deux marquent : Oui`,
          short: `${key} et Oui`,
          odds: round2(pair.yes),
        },
        {
          key: `${key}_no`,
          label: `${key} et les deux marquent : Non`,
          short: `${key} et Non`,
          odds: round2(pair.no),
        },
      ];
    });
    if (outcomes.length > 0) {
      push("dc_btts", {
        key: "dc_btts",
        label: "Double chance et les deux équipes vont marquer",
        short: "DC + Les 2 marquent",
        category: "main",
        outcomes,
      });
    }
  }

  for (const sg of lines.subGames ?? []) {
    // Le libellé reprend mot pour mot le nom publié par le bookmaker pour ce sous-jeu.
    const sgName = sg.name;
    const headline = sgName.charAt(0).toUpperCase() + sgName.slice(1);

    if (sg.kind === "h1") {
      // 1ère mi-temps : 1x2 et totaux repris tels quels chez le book (plus de cotation modèle).
      const r = sg.result;
      if (r) {
        push("ht_result", {
          key: "ht_result",
          label: "1x2. 1ère mi-temps",
          short: "1x2. 1ère MT",
          category: "halftime",
          outcomes: [
            {
              key: "home",
              label: `1x2. 1ère mi-temps : V1 ${home}`,
              short: "V1",
              odds: round2(r.home),
            },
            {
              key: "draw",
              label: "1x2. 1ère mi-temps : X",
              short: "X",
              odds: round2(r.draw),
            },
            {
              key: "away",
              label: `1x2. 1ère mi-temps : V2 ${away}`,
              short: "V2",
              odds: round2(r.away),
            },
          ],
        });
      }
      const htRows: MarketRow[] = [];
      for (const t of sg.totals) {
        if (!HT_TOTAL_LINES.some((l) => Math.abs(l - t.line) < 1e-6)) continue;
        const token = lineToken(t.line);
        htRows.push({
          label: String(t.line),
          outcomes: [
            {
              key: `ht_ou_${token}_over`,
              label: `Total. 1ère mi-temps : Plus de ${t.line}`,
              short: `TP ${t.line}`,
              odds: round2(t.over),
            },
            {
              key: `ht_ou_${token}_under`,
              label: `Total. 1ère mi-temps : Moins de ${t.line}`,
              short: `TM ${t.line}`,
              odds: round2(t.under),
            },
          ],
        });
      }
      push(
        "ht_total_ou",
        htRows.length
          ? {
              key: "ht_total_ou",
              label: "Total. 1ère mi-temps",
              short: "Total. 1ère MT",
              category: "halftime",
              outcomes: htRows.flatMap((r2) => r2.outcomes),
              rows: htRows,
            }
          : null,
      );
      continue;
    }

    if (sg.kind === "h2") {
      const r = sg.result;
      if (r) {
        push("h2_result", {
          key: "h2_result",
          label: headline,
          short: headline,
          category: "secondhalf",
          outcomes: [
            {
              key: "home",
              label: `${headline} : V1 ${home}`,
              short: "V1",
              odds: round2(r.home),
            },
            {
              key: "draw",
              label: `${headline} : X`,
              short: "X",
              odds: round2(r.draw),
            },
            {
              key: "away",
              label: `${headline} : V2 ${away}`,
              short: "V2",
              odds: round2(r.away),
            },
          ],
        });
      }
      const rows: MarketRow[] = [];
      for (const t of sg.totals) {
        if (!H2_TOTAL_LINES.some((l) => Math.abs(l - t.line) < 1e-6)) continue;
        const token = lineToken(t.line);
        rows.push({
          label: String(t.line),
          outcomes: [
            {
              key: `h2_ou_${token}_over`,
              label: `Total ${headline} : Plus de ${t.line}`,
              short: `TP ${t.line}`,
              odds: round2(t.over),
            },
            {
              key: `h2_ou_${token}_under`,
              label: `Total ${headline} : Moins de ${t.line}`,
              short: `TM ${t.line}`,
              odds: round2(t.under),
            },
          ],
        });
      }
      push(
        "h2_total_ou",
        rows.length
          ? {
              key: "h2_total_ou",
              label: `Total ${headline}`,
              short: `Total ${headline}`,
              category: "secondhalf",
              outcomes: rows.flatMap((r2) => r2.outcomes),
              rows,
            }
          : null,
      );
      const hRows: MarketRow[] = [];
      for (const h of sg.handicaps) {
        if (!H2_HANDICAP_LINES.some((l) => Math.abs(l - h.line) < 1e-6))
          continue;
        const homeSign = h.line > 0 ? `+${h.line}` : String(h.line);
        const awaySign = h.line > 0 ? `-${h.line}` : `+${Math.abs(h.line)}`;
        hRows.push({
          label: String(h.line),
          outcomes: [
            {
              key: `h2h_${asianToken(h.line)}_home`,
              label: `Handicap ${headline} ${homeSign} : V1`,
              short: `V1 ${homeSign}`,
              odds: round2(h.home),
            },
            {
              key: `h2h_${asianToken(h.line)}_away`,
              label: `Handicap ${headline} ${awaySign} : V2`,
              short: `V2 ${awaySign}`,
              odds: round2(h.away),
            },
          ],
        });
      }
      push(
        "h2_handicap",
        hRows.length
          ? {
              key: "h2_handicap",
              label: `Handicap ${headline}`,
              short: `Handicap ${headline}`,
              category: "secondhalf",
              outcomes: hRows.flatMap((r2) => r2.outcomes),
              rows: hRows,
            }
          : null,
      );
      continue;
    }

    const family = BOOK_STAT_FAMILIES[sg.kind];
    if (!family) continue;

    const rows: MarketRow[] = [];
    for (const t of sg.totals) {
      if (!family.totalLines.some((l) => Math.abs(l - t.line) < 1e-6)) continue;
      const token = lineToken(t.line);
      rows.push({
        label: String(t.line),
        outcomes: [
          {
            key: `${family.totalPrefix}_${token}_over`,
            label: `Total ${headline} : Plus de ${t.line}`,
            short: `TP ${t.line}`,
            odds: round2(t.over),
          },
          {
            key: `${family.totalPrefix}_${token}_under`,
            label: `Total ${headline} : Moins de ${t.line}`,
            short: `TM ${t.line}`,
            odds: round2(t.under),
          },
        ],
      });
    }
    push(
      family.totalKey,
      rows.length
        ? {
            key: family.totalKey,
            label: `Total ${headline}`,
            short: `Total ${headline}`,
            category: "teams",
            outcomes: rows.flatMap((r2) => r2.outcomes),
            rows,
          }
        : null,
    );

    if (!family.handicapKey || !family.handicapPrefix || !family.handicapLines)
      continue;
    const hRows: MarketRow[] = [];
    for (const h of sg.handicaps) {
      if (!family.handicapLines.some((l) => Math.abs(l - h.line) < 1e-6))
        continue;
      const homeSign = h.line > 0 ? `+${h.line}` : String(h.line);
      const awaySign = h.line > 0 ? `-${h.line}` : `+${Math.abs(h.line)}`;
      hRows.push({
        label: String(h.line),
        outcomes: [
          {
            key: `${family.handicapPrefix}_${asianToken(h.line)}_home`,
            label: `Handicap ${headline} ${homeSign} : V1`,
            short: `V1 ${homeSign}`,
            odds: round2(h.home),
          },
          {
            key: `${family.handicapPrefix}_${asianToken(h.line)}_away`,
            label: `Handicap ${headline} ${awaySign} : V2`,
            short: `V2 ${awaySign}`,
            odds: round2(h.away),
          },
        ],
      });
    }
    push(
      family.handicapKey,
      hRows.length
        ? {
            key: family.handicapKey,
            label: `Handicap ${headline}`,
            short: `Handicap ${headline}`,
            category: "teams",
            outcomes: hRows.flatMap((r2) => r2.outcomes),
            rows: hRows,
          }
        : null,
    );
  }
  return out;
}

/** Couverture effective du book après fusion flux de liste / catalogue complet. */
type ProviderCoverage = {
  totals: number;
  teamTotals: number;
  handicaps: number;
  doubleChance: boolean;
};

/** Groupe 1X2 identique pour les réponses légères, détaillées et la validation. */
function providerResultMarket(m: RealMatchInput, q: ProviderQuote): MarketGroup | null {
  const outcomes: MarketOutcome[] = [
    { key: "home", label: `V1 ${m.homeTeam}`, short: "V1", odds: q.oddsHome },
    { key: "draw", label: "X", short: "X", odds: q.oddsDraw },
    { key: "away", label: `V2 ${m.awayTeam}`, short: "V2", odds: q.oddsAway },
  ]
    .filter((o) => Number.isFinite(o.odds) && o.odds > 1)
    .map((o) => ({ ...o, odds: round2(o.odds) }));
  if (!outcomes.length) return null;
  return {
    key: "result",
    label: "1x2",
    short: "1x2",
    category: "main",
    outcomes,
  };
}

/**
 * Fusionne le catalogue détaillé (`gameLines`) et le flux de liste (`quote`) en
 * garantissant qu'aucun groupe ou ligne explicitement suspendu (`blockedGroupIds`
 * / `blockedLines`) ne réapparaisse via le repli sur `quote.*`.
 */
function resolveProviderLines(quote: ProviderQuote): {
  totals: ProviderQuote["totals"];
  handicaps: ProviderQuote["handicaps"];
  teamHome: ProviderQuote["teamTotals"]["home"];
  teamAway: ProviderQuote["teamTotals"]["away"];
} {
  const blocked = new Set(quote.blockedGroupIds ?? []);
  const lineBlocked = (groupId: number, line: number) =>
    quote.blockedLines?.some(
      (b) =>
        b.groupId === groupId &&
        (groupId === 2 ? Math.abs(b.line) === Math.abs(line) : b.line === line),
    ) ?? false;

  const rich = usableProviderLines(quote);
  const pick = <T extends { line: number }>(
    groupId: number,
    richList: T[] | undefined,
    baseList: T[],
  ): T[] => {
    if (blocked.has(groupId)) return [];
    const safeBase = quote.blockedLines?.length
      ? baseList.filter((x) => !lineBlocked(groupId, x.line))
      : baseList;
    if (richList && richList.length >= safeBase.length) return richList;
    return safeBase;
  };

  return {
    totals: pick(17, rich?.totals, quote.totals),
    handicaps: pick(2, rich?.handicaps, quote.handicaps),
    teamHome: pick(15, rich?.teamTotals.home, quote.teamTotals.home),
    teamAway: pick(62, rich?.teamTotals.away, quote.teamTotals.away),
  };
}

function applyProviderPrices(
  groups: MarketGroup[],
  quote: ProviderQuote,
  opts: { hasLiveEvolution: boolean },
): ProviderCoverage {
  const lineKey = (line: number) => String(line).replace(".", "_");
  // Échelles du book : filtrées strictement contre les suspensions explicites.
  const { totals, handicaps, teamHome, teamAway } = resolveProviderLines(quote);
  const priceFor = (groupKey: string, outcomeKey: string): number | null => {
    if (groupKey === "total_ou") {
      const parsed = /^ou_(.+)_(over|under)$/.exec(outcomeKey);
      if (!parsed) return null;
      const t = totals.find((x) => lineKey(x.line) === parsed[1]);
      if (!t) return null;
      return parsed[2] === "over" ? t.over : t.under;
    }
    if (groupKey === "home_total" || groupKey === "away_total") {
      const parsed = /^(?:h|a)_(\d+(?:_\d+)?)_(over|under)$/.exec(outcomeKey);
      if (!parsed) return null;
      const side = groupKey === "home_total" ? teamHome : teamAway;
      const t = side.find((x) => lineKey(x.line) === parsed[1]);
      if (!t) return null;
      return parsed[2] === "over" ? t.over : t.under;
    }
    if (groupKey === "handicap_asian") {
      const line = asianLineOf(outcomeKey);
      if (line == null) return null;
      const h = handicaps.find((x) => Math.abs(x.line - line) < 1e-6);
      if (!h) return null;
      return outcomeKey.endsWith("_home") ? h.home : h.away;
    }
    return null;
  };
  // Couverture effective (jamais de mutation du cache du book).
  // Le book publie ses propres lignes de handicap (7 à 18 selon l'affiche) alors que la grille
  // interne n'en propose que quelques-unes : on reconstruit le marché avec exactement ses lignes
  // et son ordre, sinon des marchés réellement cotés disparaissent faute d'issue correspondante.
  const handicapGroup = groups.find((g) => g.key === "handicap_asian");
  // Quarter/split lines need half-win / half-loss settlement, including in combos.
  // Do not offer provider lines that the existing full win/loss/push settlement
  // cannot represent. This does not alter the settlement of historical tickets.
  const supportedHandicaps = handicaps.filter((h) =>
    Number.isFinite(h.line) && Number.isInteger(h.line * 2),
  );
  if (handicapGroup && handicaps.length > 0) {
    handicapGroup.outcomes = supportedHandicaps.flatMap((h) => {
      const token = asianToken(h.line);
      const homeSign = h.line > 0 ? `+${h.line}` : String(h.line);
      const awaySign = h.line > 0 ? `-${h.line}` : `+${Math.abs(h.line)}`;
      return [
        {
          key: `ha_${token}_home`,
          label: `Handicap ${homeSign} : V1 ${quote.homeName}`,
          short: `V1 ${homeSign}`,
          odds: 0,
        },
        {
          key: `ha_${token}_away`,
          label: `Handicap ${awaySign} : V2 ${quote.awayName}`,
          short: `V2 ${awaySign}`,
          odds: 0,
        },
      ];
    });
    handicapGroup.rows = undefined;
  }

  const withPrice = <T extends MarketOutcome>(groupKey: string, o: T): T => {
    const price = priceFor(groupKey, o.key);
    return price == null ? o : { ...o, odds: round2(price) };
  };
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g.key === "result") {
      g.outcomes = g.outcomes.map((o) => {
        if (o.key === "home") return { ...o, odds: round2(quote.oddsHome) };
        if (o.key === "draw") return { ...o, odds: round2(quote.oddsDraw) };
        if (o.key === "away") return { ...o, odds: round2(quote.oddsAway) };
        return o;
      });
    } else if (g.key === "double_chance") {
      const dc = quote.doubleChance;
      const priced = dc
        ? g.outcomes
            .filter((o) => o.key === "1X" || o.key === "12" || o.key === "X2")
            .map((o) => ({
              ...o,
              odds: round2(dc[o.key as "1X" | "12" | "X2"]),
            }))
        : [];
      if (priced.length === 0) {
        groups.splice(i, 1);
        continue;
      }
      g.outcomes = priced;
    } else if (
      g.key === "total_ou" ||
      g.key === "home_total" ||
      g.key === "away_total" ||
      g.key === "handicap_asian"
    ) {
      // Seules les issues réellement cotées par le book sont conservées : une ligne absente de
      // sa grille ne doit jamais être affichée avec une cote calculée par nos modèles.
      const pricedOutcomes = g.outcomes
        .map((o) => {
          const price = priceFor(g.key, o.key);
          return price == null ? null : { ...o, odds: round2(price) };
        })
        .filter((o): o is MarketOutcome => o != null);
      if (pricedOutcomes.length === 0) {
        groups.splice(i, 1);
        continue;
      }
      g.outcomes = pricedOutcomes;
      if (g.rows) {
        g.rows = g.rows
          .map((row) => ({
            ...row,
            // Même objet/prix que la liste plate : la fiche, le coupon et le
            // serveur ne doivent jamais coter différemment la même sélection.
            outcomes: row.outcomes
              .map((o) => pricedOutcomes.find((p) => p.key === o.key))
              .filter((o): o is MarketOutcome => o != null),
          }))
          .filter((row) => row.outcomes.length > 0);
      }
    }
  }
  return {
    totals: totals.length,
    teamTotals: teamHome.length + teamAway.length,
    handicaps: handicaps.length,
    doubleChance: Boolean(quote.doubleChance),
  };
}

/**
 * Un prix modèle pour exactement le même événement ne doit pas dépasser le prix
 * vérifié du fournisseur. Aucune ligne avec remboursement n'est mélangée ici.
 * Les prix book et les grilles personnalisées ne sont jamais modifiés.
 */
function capEquivalentModelOdds(groups: MarketGroup[], providerKeys: Set<string>): void {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const pairs: Array<[string, string, string, string]> = [];
  const link = (source: string, key: string, target: string, other: string) =>
    pairs.push([source, key, target, other]);
  for (const answer of ["oui", "non"] as const) {
    link("btts", answer, "both_teams_over_line", `btol_0_5_${answer}`);
    link("btts", answer, "btts_total_lines", `bt_1_5_p_${answer}`);
  }
  link("result", "draw", "goal_diff", "gd_0");
  link("result", "draw", "win_margin", "wm_draw");
  link("result", "draw", "result_odd_even", "roe_draw_pair");
  for (let n = 1; n <= 4; n++) {
    const token = `${n - 1}_5`;
    link("total_ou", `ou_${token}_over`, "total_at_least", `tal_${n}_plus`);
    if (n >= 2) link("total_ou", `ou_${token}_over`, "total_three_way", `t3_${n - 1}_p`);
    link("total_ou", `ou_${token}_under`, "total_three_way", `t3_${n}_m`);
  }
  for (const [side, market, clean] of [["h", "home_total", "away_clean_sheet"], ["a", "away_total", "home_clean_sheet"]] as const) {
    for (const token of ["0_5", "1_5"] as const) {
      link(market, `${side}_${token}_over`, "team_over_line", `bto_${side}_${token}_oui`);
      link(market, `${side}_${token}_under`, "team_over_line", `bto_${side}_${token}_non`);
    }
    link(market, `${side}_0_5_under`, clean, "oui");
    link(market, `${side}_0_5_over`, clean, "non");
    link(market, `${side}_0_5_under`, "team_total_exact", `tt_${side}_0`);
    for (const n of [2, 3]) {
      const token = `${n - 1}_5`;
      link(market, `${side}_${token}_over`, "team_scores_at_least", `ts${n}_${side}_oui`);
      link(market, `${side}_${token}_under`, "team_scores_at_least", `ts${n}_${side}_non`);
    }
    link(market, `${side}_1_5_over`, "team_goal_band", `tgb_${side}_0_1_non`);
    link(market, `${side}_1_5_under`, "team_goal_band", `tgb_${side}_0_1_oui`);
  }
  for (const [source, key, target, other] of pairs) {
    if (!providerKeys.has(source) || providerKeys.has(target)) continue;
    const price = byKey.get(source)?.outcomes.find((o) => o.key === key)?.odds;
    if (price == null || !Number.isFinite(price) || price <= 1) continue;
    const group = byKey.get(target);
    if (!group) continue;
    const cap = (o: MarketOutcome) => o.key === other && o.odds > price ? { ...o, odds: price } : o;
    group.outcomes = group.outcomes.map(cap);
    if (group.rows) group.rows = group.rows.map((row) => ({ ...row, outcomes: row.outcomes.map(cap) }));
  }
}

/** Build supported live provider lines directly rather than suppressing them
 * because a model thinks too little time or too few possible goals remain. */
function liveProviderCoreMarkets(quote: ProviderQuote, home: string, away: string): MarketGroup[] {
  const rich = usableProviderLines(quote);
  const out: MarketGroup[] = [];
  const dc = quote.doubleChance;
  const def = MARKET_BY_KEY.get("double_chance")!;
  if (dc && isMarketActive(def.key)) {
    const outcomes = def.outcomes(home, away).flatMap((spec) => {
      const price = dc[spec.key as "1X" | "12" | "X2"];
      return Number.isFinite(price) && price > 1 ? [{...spec, odds:round2(price)}] : [];
    });
    if (outcomes.length) out.push({key:def.key,label:def.label,short:def.short,category:def.category,outcomes});
  }
  const { totals, handicaps, teamHome: h, teamAway: a } = resolveProviderLines(quote);
  const hcpDef = MARKET_BY_KEY.get("handicap_asian");
  if (hcpDef && isMarketActive(hcpDef.key) && handicaps.length > 0) {
    const supported = handicaps.filter(
      (line) =>
        Number.isFinite(line.line) &&
        Number.isInteger(line.line * 2),
    );
    const outcomes = supported.flatMap((line) => {
      const token = asianToken(line.line);
      const homeSign = line.line > 0 ? `+${line.line}` : String(line.line);
      const awaySign = line.line > 0 ? `-${line.line}` : `+${Math.abs(line.line)}`;
      const pair: MarketOutcome[] = [];
      if (Number.isFinite(line.home) && line.home > 1) {
        pair.push({
          key: `ha_${token}_home`,
          label: `Handicap ${homeSign} : V1 ${home}`,
          short: `V1 ${homeSign}`,
          odds: round2(line.home),
        });
      }
      if (Number.isFinite(line.away) && line.away > 1) {
        pair.push({
          key: `ha_${token}_away`,
          label: `Handicap ${awaySign} : V2 ${away}`,
          short: `V2 ${awaySign}`,
          odds: round2(line.away),
        });
      }
      return pair;
    });
    if (outcomes.length > 0) {
      out.push({
        key: hcpDef.key,
        label: hcpDef.label,
        short: hcpDef.short,
        category: hcpDef.category,
        outcomes,
      });
    }
  }
  for (const [key, prefix, lines] of [["total_ou", "ou", totals], ["home_total", "h", h], ["away_total", "a", a]] as const) {
    const d = MARKET_BY_KEY.get(key)!;
    if (!isMarketActive(key) || !d.rows) continue;
    const specs = new Map(d.outcomes(home, away).map(spec => [spec.key, spec]));
    const prices = new Map(lines.map(line => [lineToken(line.line), line]));
    const rows = d.rows(home, away).flatMap(row => {
      const token = new RegExp(`^${prefix}_(.+)_(?:over|under)$`).exec(row.keys[0])?.[1];
      const line = token ? prices.get(token) : undefined;
      if (!line) return [];
      const outcomes = row.keys.flatMap(k => {
        const spec = specs.get(k);
        const price = k.endsWith("_over") ? line.over : line.under;
        return spec && Number.isFinite(price) && price > 1 ? [{...spec, odds:round2(price)}] : [];
      });
      return outcomes.length ? [{label:row.label,outcomes}] : [];
    });
    if (rows.length) out.push({key:d.key,label:d.label,short:d.short,category:d.category,rows,outcomes:rows.flatMap(r=>r.outcomes)});
  }
  // Use only score-checked detailed live lines; the separate game-markets cache
  // has no score context and must not resurrect stale exact-score quotes.
  const exactDef = MARKET_BY_KEY.get("score_exact")!;
  if (rich && isMarketActive(exactDef.key)) {
    const prices = new Map(rich.exactScore.map(line => [`${line.home}_${line.away}`, line.odds]));
    if (prices.size === SCORE_EXACT_LISTED.size && [...SCORE_EXACT_LISTED].every(k => prices.has(k)) && rich.otherScoreOdds != null) {
      prices.set("other", rich.otherScoreOdds);
    }
    const outcomes = exactDef.outcomes(home,away).flatMap(spec => {
      const price = prices.get(spec.key);
      return price != null && Number.isFinite(price) && price > 1 ? [{...spec,odds:round2(price)}] : [];
    });
    if (outcomes.length) out.push({key:exactDef.key,label:exactDef.label,short:exactDef.short,category:exactDef.category,outcomes});
  }
  return out;
}

/**
 * Construit les marchés d'un match réel (`source === "manual"`) :
 * - en avant-match, `1x2` (`result`) reprend les cotes pré-match synchronisées (ou celles de l'admin) ;
 * - en direct, tous les marchés évoluent minute par minute (et toutes les 30 s dès 75’) selon le score,
 *   le chrono, les statistiques réelles, la pression des 12 dernières minutes et les probabilités live ESPN ;
 * - tout marché personnalisé saisi par l'admin dans `m.markets` remplace ou enrichit la grille.
 */
export function buildRealMatchMarkets(
  m: RealMatchInput,
  now = Date.now(),
): MarketGroup[] {
  if (m.status === "finished") return [];
  if (isRealMatchKickoffReached(m, now)) return [];

  const isLive = m.status === "live";
  const homeScore = m.homeScore ?? 0;
  const awayScore = m.awayScore ?? 0;
  const liveQuote = isLive ? getLiveQuote(m.homeTeam, m.awayTeam, m.homeScore, m.awayScore) : null;
  // Sans citation fiable, aucun marché réel live ne doit être coté par le modèle.
  if (isLive && !liveQuote) return [];
  const effMinuteLabel = isLive
    ? effectiveRealMinuteLabel(m, now)
    : (m.minute ?? null);
  const minute = isLive ? minuteNumber(effMinuteLabel) : 0;

  const opts: MarketModelOpts = {
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? [],
    matchId: m.id,
    skipMlCalibrator: true,
  };

  const adminKeys = new Set<string>();
  const finalizeGroups = (groups: MarketGroup[]): MarketGroup[] => {
    const impossible: Record<string, ReadonlySet<string>> = {
      result_total_exact: new Set(["rte_home_0", "rte_away_0", "rte_draw_1", "rte_draw_3"]),
      result_odd_even: new Set(["roe_draw_impair"]),
      btts_total_lines: new Set(["bt_1_5_m_oui", "bt_1_5_m_non"]),
      ht_btts_total: new Set(["ht_bt_under_oui", "ht_bt_under_non"]),
      h2_btts_total: new Set(["h2_bt_under_oui", "h2_bt_under_non"]),
    };
    for (const group of groups) {
      const usable = (o: MarketOutcome) => !impossible[group.key]?.has(o.key) && Number.isFinite(o.odds) && o.odds > 1 &&
        (!isLive || !betOutcomeAlreadyDecided("manual", group.key, o.key, homeScore, awayScore, effMinuteLabel, opts));
      group.outcomes = group.outcomes.filter(usable).map((o) => clarifyCombinationOutcome(group.key, o));
      if (group.rows) group.rows = group.rows.map((r) => ({ ...r, outcomes: r.outcomes.filter(usable).map((o) => clarifyCombinationOutcome(group.key, o)) })).filter((r) => r.outcomes.length > 0);
    }
    // Écarte les familles vides ou non valorisables (aucune cote > 1).
    return groups.filter((g) => {
      if (adminKeys.has(g.key)) return g.outcomes.length > 0;
      const priced = g.rows
        ? g.rows.some((r) => r.outcomes.some((o) => (o.odds ?? 0) > 1.001))
        : g.outcomes.some((o) => (o.odds ?? 0) > 1.001);
      return priced;
    });
  };

  // Live réel : ne publier que des groupes effectivement cotés par le fournisseur,
  // sans gaspiller de CPU à calculer ~100 familles modèle ensuite jetées.
  if (isLive && liveQuote) {
    const liveGroups: MarketGroup[] = [];
    const liveRes = providerResultMarket(m, liveQuote);
    if (liveRes) liveGroups.push(liveRes);
    try {
      const bookOnly = buildBookOnlyMarkets(
        usableProviderLines(liveQuote),
        m.homeTeam,
        m.awayTeam,
      );
      for (const g of bookOnly) {
        if (g.key === "result") continue;
        liveGroups.push(g);
      }
    } catch {
      // ignoré volontairement : le flux principal reste servi
    }
    const core = liveProviderCoreMarkets(liveQuote, m.homeTeam, m.awayTeam);
    for (const g of core) {
      const idx = liveGroups.findIndex((existing) => existing.key === g.key);
      if (idx >= 0) liveGroups[idx] = g;
      else liveGroups.push(g);
    }
    return finalizeGroups(liveGroups);
  }

  const model = realMatchScoreModel({
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    homeScore,
    awayScore,
    minute,
    minuteLabel: effMinuteLabel,
    isLive: false,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? null,
    realStats: m.realStats ?? null,
    providerProbs: null,
  });

  const hasLiveEvolution = false;

  const generated: MarketGroup[] = [
    {
      key: "result",
      label: "1x2",
      short: "1x2",
      category: "main",
      outcomes: [
        {
          key: "home",
          label: `V1 ${m.homeTeam}`,
          short: "V1",
          odds: round2(Math.max(1.01, m.oddsHome)),
        },
        ...(m.oddsDraw != null
          ? [
              {
                key: "draw",
                label: "X",
                short: "X",
                odds: round2(Math.max(1.01, m.oddsDraw)),
              },
            ]
          : []),
        {
          key: "away",
          label: `V2 ${m.awayTeam}`,
          short: "V2",
          odds: round2(Math.max(1.01, m.oddsAway)),
        },
      ],
    },
  ];

  // Le modèle de demi est construit **dans tous les cas** : sans flux, il se réduit à une
  // prévision pure (aucun score de mi-temps ni chronologie), ce qui reste infiniment plus
  // juste que la grille neutre 50/50 utilisée auparavant pour les matchs sans `externalId`.
  const splitModel = realMatchHalfSplitModel({
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    homeScore,
    awayScore,
    minute,
    minuteLabel: effMinuteLabel,
    isLive: false,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    htHomeScore: m.htHomeScore ?? null,
    htAwayScore: m.htAwayScore ?? null,
    events: m.events ?? null,
    realStats: m.realStats ?? null,
    ftModel: model,
  });

  const activeKeys = activeMarketKeySet();
  for (const def of MARKETS) {
    if (def.key === "result") continue;
    // Familles servies par le book : jamais cotées par le modèle (sinon cotes inventées).
    if (BOOK_ONLY_MARKETS.has(def.key)) continue;
    if (!activeKeys.has(def.key)) continue;
    if (!hasReliableRealMarketHistory(m, def.key, effMinuteLabel)) continue;
    // Sur un match réel : on conserve la fermeture 1ère MT à 41', mais pas la coupure virtuelle à 75'
    const safeDef: MarketDef = {
      ...def,
      liveCloseMinute:
        def.liveCloseMinute && def.liveCloseMinute <= 45
          ? def.liveCloseMinute
          : undefined,
    };
    const grp = buildMarketGroup(
      safeDef,
      m.homeTeam,
      m.awayTeam,
      model,
      splitModel,
      homeScore,
      awayScore,
      minute,
      false,
      opts,
    );
    if (grp) generated.push(grp);
  }

  // Cotes du bookmaker de référence : priorité sur le modèle, mais jamais sur l'admin.
  const adminLockedOdds =
    (m as { regime?: string | null }).regime === "admin_odds_locked";
  const quote = adminLockedOdds
    ? null
    : getPreMatchQuote(m.homeTeam, m.awayTeam, m.startsAt);
  // Familles réellement cotées par le bookmaker : elles doivent survivre à la fusion des
  // grilles stockées (import/seed), qui portent sinon d'anciennes cotes et écrasent le book.
  const providerKeys = new Set<string>();
  if (quote) {
    const coverage = applyProviderPrices(generated, quote, {
      hasLiveEvolution,
    });
    applyProviderExactScore(generated, quote);
    if ((usableProviderLines(quote)?.exactScore.length ?? 0) > 0 ||
        (usableProviderGameMarkets(quote)?.exactScore.length ?? 0) > 0 ||
        usableProviderGameMarkets(quote)?.otherScoreOdds != null ||
        usableProviderLines(quote)?.otherScoreOdds != null) {
      providerKeys.add("score_exact");
    }
    providerKeys.add("result");
    if (usableProviderLines(quote)?.btts) providerKeys.add("btts");
    if (coverage.doubleChance && generated.some((g) => g.key === "double_chance")) {
      providerKeys.add("double_chance");
    }
    if (coverage.totals > 0 && generated.some((g) => g.key === "total_ou")) {
      providerKeys.add("total_ou");
    }
    if (coverage.teamTotals > 0) {
      if (generated.some((g) => g.key === "home_total")) providerKeys.add("home_total");
      if (generated.some((g) => g.key === "away_total")) providerKeys.add("away_total");
    }
    if (coverage.handicaps > 0 && generated.some((g) => g.key === "handicap_asian")) {
      providerKeys.add("handicap_asian");
    }
  }

  // Familles servies par le book uniquement (2ème mi-temps, corners) : ajoutées telles quelles,
  // déjà valorisées aux cotes du book, et protégées du mélange avec les grilles stockées.
  if (!adminLockedOdds && quote) {
    // Ne doit jamais faire échouer la fiche match : si la citation du book est d'une forme
    // inattendue (cache d'une version précédente, sous-jeux absents), on continue sans elle.
    try {
      const bookOnly = buildBookOnlyMarkets(
        usableProviderLines(quote),
        m.homeTeam,
        m.awayTeam,
      );
      // Le book a toujours le dernier mot : son groupe remplace celui du modèle sur la même
      // famille (jamais deux fois le même marché), et les autres familles gardent la cote
      // du modèle house.
      const bookKeys = new Set(bookOnly.map((g) => g.key));
      if (bookKeys.size > 0) {
        for (let i = generated.length - 1; i >= 0; i--) {
          if (bookKeys.has(generated[i].key)) generated.splice(i, 1);
        }
      }
      for (const g of bookOnly) {
        generated.push(g);
        providerKeys.add(g.key);
      }
    } catch {
      // ignoré volontairement : la fiche reste complète avec les marchés du modèle + book 1x2
    }
  }

  capEquivalentModelOdds(generated, providerKeys);

  // Fusionne proprement les marchés personnalisés saisis par l'admin (sans jamais écraser les autres)
  if (m.markets && m.markets.length > 0) {
    const byKey = new Map(generated.map((g) => [g.key, g]));
    for (const cg of m.markets) {
      // Grille stockée sur une famille cotée par le bookmaker : on garde la cote du book.
      if (providerKeys.has(cg.key)) continue;
      if (!hasReliableRealMarketHistory(m, cg.key, effMinuteLabel)) {
        byKey.delete(cg.key);
        continue;
      }
      // Les anciennes clés temporelles restent réglables pour les tickets existants,
      // mais ne doivent pas être remises en vente par une grille stockée.
      if (GOAL_TIMING_MARKETS.has(cg.key) && cg.outcomes.some((o) => !o.key.endsWith("__v2"))) continue;
      const openOutcomes = isLive
        ? cg.outcomes.filter(
            (o) =>
              !marketOutcomeSettled(
                cg.key,
                o.key,
                homeScore,
                awayScore,
                minute,
                opts,
              ),
          )
        : cg.outcomes;
      if (openOutcomes.length === 0) {
        byKey.delete(cg.key);
        continue;
      }
      const existing = byKey.get(cg.key);
      adminKeys.add(cg.key);
      byKey.set(cg.key, {
        key: cg.key,
        label: cg.label || existing?.label || cg.key,
        short: cg.short || existing?.short || cg.key,
        category: existing?.category ?? "main",
        outcomes: openOutcomes,
        ...(cg.rows ? { rows: cg.rows } : {}),
      });
    }
    return finalizeGroups([...byKey.values()]);
  }

  return finalizeGroups(generated);
}

/**
 * Version réellement allégée : ne construit que le groupe `result` et calcule
 * `marketCount` sans pricer les ~100 autres familles.
 *
 * - Avant-match : comptage ensembliste à partir du catalogue actif + ajustements book/admin.
 * - Live : le comptage exact (qui dépend des issues réglées et des cotes) est mis en cache
 *   par état de match ; la reconstruction complète n'a lieu qu'au changement d'état.
 */
export function buildRealMatchResultMarket(
  m: RealMatchInput,
  now = Date.now(),
): { result: MarketGroup | null; marketCount: number } {
  if (m.status === "finished") return { result: null, marketCount: 0 };
  if (isRealMatchKickoffReached(m, now)) return { result: null, marketCount: 0 };

  const isLive = m.status === "live";
  const homeScore = m.homeScore ?? 0;
  const awayScore = m.awayScore ?? 0;
  const liveQuote = isLive ? getLiveQuote(m.homeTeam, m.awayTeam, m.homeScore, m.awayScore) : null;
  if (isLive && !liveQuote) return { result: null, marketCount: 0 };
  const effMinuteLabel = isLive
    ? effectiveRealMinuteLabel(m, now)
    : (m.minute ?? null);
  const minute = isLive ? minuteNumber(effMinuteLabel) : 0;

  const opts: MarketModelOpts = {
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? [],
    matchId: m.id,
    skipMlCalibrator: true,
  };
  const hasLiveEvolution =
    isLive &&
    (homeScore > 0 ||
      awayScore > 0 ||
      minute > 0 ||
      (m.realStats?.clockSeconds ?? 0) > 0 ||
      (m.redHome ?? 0) > 0 ||
      (m.redAway ?? 0) > 0);

  let result: MarketGroup | null = null;
  if (hasLiveEvolution) {
    const model = realMatchScoreModel({
      oddsHome: m.oddsHome,
      oddsDraw: m.oddsDraw,
      oddsAway: m.oddsAway,
      homeScore,
      awayScore,
      minute,
      minuteLabel: effMinuteLabel,
      isLive: true,
      redHome: m.redHome ?? 0,
      redAway: m.redAway ?? 0,
      events: m.events ?? null,
      realStats: m.realStats ?? null,
      providerProbs: getProviderLiveProbs(
        m.homeTeam,
        m.awayTeam,
        homeScore,
        awayScore,
      ),
    });
    const resDef = MARKET_BY_KEY.get("result")!;
    result = buildMarketGroup(
      resDef,
      m.homeTeam,
      m.awayTeam,
      model,
      NEUTRAL_SPLIT_MODEL,
      homeScore,
      awayScore,
      minute,
      true,
      opts,
    );
  } else {
    result = {
      key: "result",
      label: "1x2",
      short: "1x2",
      category: "main",
      outcomes: [
        {
          key: "home",
          label: `V1 ${m.homeTeam}`,
          short: "V1",
          odds: round2(Math.max(1.01, m.oddsHome)),
        },
        ...(m.oddsDraw != null
          ? [
              {
                key: "draw",
                label: "X",
                short: "X",
                odds: round2(Math.max(1.01, m.oddsDraw)),
              },
            ]
          : []),
        {
          key: "away",
          label: `V2 ${m.awayTeam}`,
          short: "V2",
          odds: round2(Math.max(1.01, m.oddsAway)),
        },
      ],
    };
  }

  const adminLockedOdds =
    !isLive && (m as { regime?: string | null }).regime === "admin_odds_locked";
  const quote = isLive
    ? liveQuote
    : adminLockedOdds ? null : getPreMatchQuote(m.homeTeam, m.awayTeam, m.startsAt);

  if (isLive && quote) {
    result = providerResultMarket(m, quote);
  } else if (quote && result) {
    result = {
      ...result,
      outcomes: result.outcomes
        .map((o) => {
          const next =
            o.key === "home"
              ? quote.oddsHome
              : o.key === "draw"
                ? quote.oddsDraw
                : o.key === "away"
                  ? quote.oddsAway
                  : o.odds;
          return Number.isFinite(next) && next > 1 ? { ...o, odds: round2(next) } : null;
        })
        .filter((o): o is MarketOutcome => o != null),
    };
    if (result.outcomes.length === 0) result = null;
  }

  // Le book peut fournir un groupe `result` via les sous-jeux (rare) : il remplace le modèle.
  if (!isLive && !adminLockedOdds && quote) {
    try {
      const bookOnly = buildBookOnlyMarkets(
        usableProviderLines(quote),
        m.homeTeam,
        m.awayTeam,
      );
      const bookResult = bookOnly.find((g) => g.key === "result");
      if (bookResult) result = bookResult;
    } catch {
      /* identique au build complet : le book optionnel ne casse jamais la réponse */
    }
  }

  const activeKeys = activeMarketKeySet();
  const coverageState = providerCoverage(m.homeTeam, m.awayTeam);
  const bookDomain =
    quote != null ||
    coverageState === "covered" ||
    (coverageState === "unknown" && m.externalId != null);
  const allProviderKeys =
    isLive && isOddsProviderEnabled() && !adminLockedOdds && bookDomain;

  // Marchés personnalisés admin : même règle de fusion que le build complet.
  if (m.markets && m.markets.length > 0 && !quote && !allProviderKeys) {
    for (const cg of m.markets) {
      if (cg.key !== "result") continue;
      if (!hasReliableRealMarketHistory(m, cg.key, effMinuteLabel)) {
        result = null;
        continue;
      }
      const openOutcomes = isLive
        ? cg.outcomes.filter(
            (o) =>
              !marketOutcomeSettled(
                cg.key,
                o.key,
                homeScore,
                awayScore,
                minute,
                opts,
              ),
          )
        : cg.outcomes;
      if (openOutcomes.length === 0) {
        result = null;
        continue;
      }
      const existing = result;
      result = {
        key: cg.key,
        label: cg.label || existing?.label || cg.key,
        short: cg.short || existing?.short || cg.key,
        category: existing?.category ?? "main",
        outcomes: openOutcomes,
        ...(cg.rows ? { rows: cg.rows } : {}),
      };
    }
  }

  let marketCount: number;
  if (!isLive) {
    const keys = new Set<string>();
    if (result) keys.add("result");
    for (const def of MARKETS) {
      if (def.key === "result") continue;
      if (BOOK_ONLY_MARKETS.has(def.key)) continue;
      if (!activeKeys.has(def.key)) continue;
      keys.add(def.key);
    }

    const providerKeys = new Set<string>();
    if (quote && !adminLockedOdds) {
      const rich = usableProviderLines(quote);
      const totals =
        rich && rich.totals.length >= quote.totals.length
          ? rich.totals
          : quote.totals;
      const handicaps =
        rich && rich.handicaps.length >= quote.handicaps.length
          ? rich.handicaps
          : quote.handicaps;
      const teamHome =
        rich && rich.teamTotals.home.length >= quote.teamTotals.home.length
          ? rich.teamTotals.home
          : quote.teamTotals.home;
      const teamAway =
        rich && rich.teamTotals.away.length >= quote.teamTotals.away.length
          ? rich.teamTotals.away
          : quote.teamTotals.away;
      const intersects = (
        lines: ReadonlyArray<{ line: number }>,
        allowed: readonly number[],
      ) =>
        lines.some((x) =>
          allowed.some((l) => Math.abs(l - x.line) < 1e-6),
        );

      if (!quote.doubleChance) keys.delete("double_chance");
      else providerKeys.add("double_chance");
      if (intersects(totals, TOTAL_LINES)) providerKeys.add("total_ou");
      else keys.delete("total_ou");
      if (intersects(teamHome, TEAM_TOTAL_LINES)) providerKeys.add("home_total");
      else keys.delete("home_total");
      if (intersects(teamAway, TEAM_TOTAL_LINES)) providerKeys.add("away_total");
      else keys.delete("away_total");
      if (handicaps.length > 0) providerKeys.add("handicap_asian");
      else keys.delete("handicap_asian");
      providerKeys.add("result");
      if ((rich?.exactScore.length ?? 0) > 0) providerKeys.add("score_exact");
      if (rich?.btts) providerKeys.add("btts");
      if (totals.length > 0) providerKeys.add("total_ou");
      if (teamHome.length + teamAway.length > 0) {
        providerKeys.add("home_total");
        providerKeys.add("away_total");
      }
      if (handicaps.length > 0) providerKeys.add("handicap_asian");

      try {
        const bookOnly = buildBookOnlyMarkets(
          rich,
          m.homeTeam,
          m.awayTeam,
        );
        for (const g of bookOnly) keys.delete(g.key);
        for (const g of bookOnly) {
          keys.add(g.key);
          providerKeys.add(g.key);
        }
      } catch {
        /* optionnel */
      }
    }

    if (m.markets && m.markets.length > 0) {
      for (const cg of m.markets) {
        if (providerKeys.has(cg.key)) continue;
        if (!hasReliableRealMarketHistory(m, cg.key, effMinuteLabel)) {
          keys.delete(cg.key);
          continue;
        }
        if (!cg.outcomes || cg.outcomes.length === 0) {
          keys.delete(cg.key);
          continue;
        }
        keys.add(cg.key);
      }
    }
    marketCount = keys.size;
  } else {
    const cacheKey = [
      m.id,
      m.homeTeam,
      m.awayTeam,
      homeScore,
      awayScore,
      effMinuteLabel,
      minute,
      m.redHome ?? 0,
      m.redAway ?? 0,
      m.htHomeScore ?? "",
      m.htAwayScore ?? "",
      m.oddsHome,
      m.oddsDraw ?? "",
      m.oddsAway,
      m.externalId ?? "",
      m.autoSync ?? "",
      adminLockedOdds ? 1 : 0,
      [...activeKeys].join(","),
      quote ? `${quote.gameId}:${quote.fetchedAt}` : "noq",
      quote ? (usableProviderLines(quote)?.at ?? "nor") : "nor",
      JSON.stringify(m.events ?? null),
      JSON.stringify(m.realStats ?? null),
      JSON.stringify(m.markets ?? null),
    ].join("|");
    const cached = liveMarketCountCache.get(cacheKey);
    if (cached != null) {
      marketCount = cached;
    } else {
      marketCount = buildRealMatchMarkets(m, now).length;
      if (liveMarketCountCache.size >= 500) {
        const oldest = liveMarketCountCache.keys().next().value;
        if (oldest != null) liveMarketCountCache.delete(oldest);
      }
      liveMarketCountCache.set(cacheKey, marketCount);
    }
  }

  return { result, marketCount };
}

const liveMarketCountCache = new Map<string, number>();

/**
 * Diagnostic de provenance des cotes d'une fiche (champ `oddsDebug` de
 * `/api/matches/[id]`) : indique si le book est censé servir ce match et si ses prix
 * sont réellement disponibles. Aucun effet sur l'affichage.
 */
export function oddsProviderDebug(m: RealMatchInput): {
  providerEnabled: boolean;
  coverage: string;
  bookDomain: boolean;
  quote: boolean;
  rich: boolean;
  richBtts: boolean;
  richError: string | null;
} {
  const isLive = m.status === "live";
  const quote = isLive
    ? getLiveQuote(m.homeTeam, m.awayTeam, m.homeScore, m.awayScore)
    : getPreMatchQuote(m.homeTeam, m.awayTeam, m.startsAt);
  const rich = quote ? usableProviderLines(quote) : null;
  const coverage = providerCoverage(m.homeTeam, m.awayTeam);
  return {
    providerEnabled: isOddsProviderEnabled(),
    coverage,
    bookDomain:
      quote != null ||
      coverage === "covered" ||
      (coverage === "unknown" && m.externalId != null),
    quote: quote != null,
    rich: rich != null,
    richBtts: rich?.btts != null,
    richError: gameLinesStatus(quote?.gameId)?.lastError ?? null,
  };
}

export interface ScoreModelMarketsParams {
  homeTeam: string;
  awayTeam: string;
  homeScore?: number;
  awayScore?: number;
  /** Minute « football » équivalente (0-90) : sert aux fermetures et aux issues acquises. */
  minute?: number;
  isLive?: boolean;
  /** Modèle de score joint fourni par l'appelant (ex. grille Poisson du moteur virtuel). */
  model: LiveScoreModel;
  /** Fourni uniquement si les marchés de mi-temps doivent être exposés. */
  splitModel?: LiveHalfSplitModel | null;
  excludeMarkets?: readonly string[] | null;
  /** Overround FIXE appliqué à tous les marchés (virtuels : 25 % partout). */
  fixedOverround?: number;
}

/**
 * Construit **le même catalogue de marchés que les matchs réels** (`MARKETS`, filtré par le
 * catalogue admin) à partir d'un modèle de score fourni par l'appelant.
 *
 * Utilisé par les matchs virtuels : mêmes marchés, mêmes libellés, mêmes clés que le réel —
 * seules les probabilités changent (grille Poisson sur le temps restant).
 */
/**
 * Probabilité juste d'une issue calculée directement sur une grille `LiveScoreModel`
 * donnée (ex. modèle Poisson des matchs virtuels).
 */
export function scoreModelOutcomeProbability(
  model: LiveScoreModel,
  market: string,
  outcome: string,
  splitModel?: LiveHalfSplitModel | null,
): number | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def) return null;
  if (!splitModel && (HT_DEPENDENT_MARKETS.has(def.key) || def.splitProb)) {
    return null;
  }
  if (!def.outcomes("Domicile", "Extérieur").some((o) => o.key === outcome)) {
    return null;
  }
  const p = rawProbOnModel(def, outcome, model, splitModel ?? NEUTRAL_SPLIT_MODEL);
  if (!Number.isFinite(p) || p <= 0) return null;
  return Math.max(0, Math.min(1, p));
}

export function buildScoreModelMarkets(
  params: ScoreModelMarketsParams,
): MarketGroup[] {
  const homeScore = Math.max(0, Math.round(params.homeScore ?? 0));
  const awayScore = Math.max(0, Math.round(params.awayScore ?? 0));
  const minute = Math.max(0, Math.min(90, Math.round(params.minute ?? 0)));
  const isLive = Boolean(params.isLive);
  const excluded = new Set(params.excludeMarkets ?? []);
  const split = params.splitModel ?? NEUTRAL_SPLIT_MODEL;
  const hasSplit = Boolean(params.splitModel);

  const opts: MarketModelOpts = {
    events: [],
    matchId: 0,
    skipMlCalibrator: true,
    fixedOverround: params.fixedOverround,
  };

  const generated: MarketGroup[] = [];
  const activeKeys = activeMarketKeySet();

  for (const def of MARKETS) {
    if (excluded.has(def.key)) continue;
    if (!activeKeys.has(def.key)) continue;
    // Une grille neutre ne constitue pas une cote de mi-temps ou de chronologie.
    // Sans modèle de période fiable, on ne publie pas ces sélections même avant match.
    if (!hasSplit && (HT_DEPENDENT_MARKETS.has(def.key) || def.splitProb)) continue;

    // Pas de coupure « 1re mi-temps » hors mi-temps réelle : on ne garde que la fermeture douce.
    const safeDef: MarketDef = {
      ...def,
      liveCloseMinute:
        def.liveCloseMinute && def.liveCloseMinute <= 45
          ? def.liveCloseMinute
          : undefined,
    };

    const group = buildMarketGroup(
      safeDef,
      params.homeTeam,
      params.awayTeam,
      params.model,
      split,
      homeScore,
      awayScore,
      minute,
      isLive,
      opts,
    );
    if (!group) continue;

    if (!isLive) {
      generated.push(group);
      continue;
    }

    // En direct : on retire les issues déjà mathématiquement acquises.
    const openOutcomes = group.outcomes.filter(
      (o) =>
        !marketOutcomeSettled(
          def.key,
          o.key,
          homeScore,
          awayScore,
          minute,
          opts,
        ),
    );
    if (openOutcomes.length === 0) continue;
    if (group.rows) {
      const rows = group.rows
        .map((r) => ({
          label: r.label,
          outcomes: r.outcomes.filter((o) =>
            openOutcomes.some((x) => x.key === o.key),
          ),
        }))
        .filter((r) => r.outcomes.length > 0);
      generated.push({ ...group, outcomes: openOutcomes, rows });
    } else {
      generated.push({ ...group, outcomes: openOutcomes });
    }
  }

  return generated;
}

const scoreModelMarketCountCache = new Map<string, number>();

/**
 * Variante « result seul » de `buildScoreModelMarkets` (matchs virtuels et grilles
 * d'archives) : construit uniquement le groupe 1X2 et évite les ~100 autres familles.
 */
export function buildScoreModelResultMarket(
  params: ScoreModelMarketsParams,
  countCacheKey?: string,
): { result: MarketGroup | null; marketCount: number } {
  const homeScore = Math.max(0, Math.round(params.homeScore ?? 0));
  const awayScore = Math.max(0, Math.round(params.awayScore ?? 0));
  const minute = Math.max(0, Math.min(90, Math.round(params.minute ?? 0)));
  const isLive = Boolean(params.isLive);
  const excluded = new Set(params.excludeMarkets ?? []);
  const split = params.splitModel ?? NEUTRAL_SPLIT_MODEL;
  const hasSplit = Boolean(params.splitModel);
  const opts: MarketModelOpts = {
    events: [],
    matchId: 0,
    skipMlCalibrator: true,
    fixedOverround: params.fixedOverround,
  };
  const activeKeys = activeMarketKeySet();

  let result: MarketGroup | null = null;
  const resDef = MARKET_BY_KEY.get("result")!;
  if (
    !excluded.has("result") &&
    activeKeys.has("result") &&
    !(!hasSplit && isLive && HT_DEPENDENT_MARKETS.has("result"))
  ) {
    const safeDef: MarketDef = {
      ...resDef,
      liveCloseMinute:
        resDef.liveCloseMinute && resDef.liveCloseMinute <= 45
          ? resDef.liveCloseMinute
          : undefined,
    };
    const group = buildMarketGroup(
      safeDef,
      params.homeTeam,
      params.awayTeam,
      params.model,
      split,
      homeScore,
      awayScore,
      minute,
      isLive,
      opts,
    );
    if (group) {
      if (!isLive) {
        result = group;
      } else {
        const openOutcomes = group.outcomes.filter(
          (o) =>
            !marketOutcomeSettled(
              resDef.key,
              o.key,
              homeScore,
              awayScore,
              minute,
              opts,
            ),
        );
        result =
          openOutcomes.length === 0
            ? null
            : { ...group, outcomes: openOutcomes };
      }
    }
  }

  if (!isLive) {
    let count = 0;
    for (const def of MARKETS) {
      if (excluded.has(def.key)) continue;
      if (!activeKeys.has(def.key)) continue;
      if (!hasSplit && (HT_DEPENDENT_MARKETS.has(def.key) || def.splitProb)) continue;
      count += 1;
    }
    return { result, marketCount: count };
  }

  if (!countCacheKey) {
    return { result, marketCount: buildScoreModelMarkets(params).length };
  }
  const cached = scoreModelMarketCountCache.get(countCacheKey);
  if (cached != null) return { result, marketCount: cached };
  const count = buildScoreModelMarkets(params).length;
  if (scoreModelMarketCountCache.size >= 300) {
    const oldest = scoreModelMarketCountCache.keys().next().value;
    if (oldest != null) scoreModelMarketCountCache.delete(oldest);
  }
  scoreModelMarketCountCache.set(countCacheKey, count);
  return { result, marketCount: count };
}

export function realMatchOddsFor(
  m: RealMatchInput,
  market: string,
  outcome: string,
  now = Date.now(),
): { odds: number; label: string } | null {
  const groups = buildRealMatchMarkets(m, now);
  const g = groups.find((x) => x.key === market);
  if (!g) return null;
  if (g.rows) {
    for (const r of g.rows) {
      const hit = r.outcomes.find((o) => o.key === outcome);
      if (hit) return { odds: hit.odds, label: hit.label };
    }
  }
  const hit = g.outcomes.find((o) => o.key === outcome);
  if (!hit) return null;
  return { odds: hit.odds, label: hit.label };
}

export function realMatchLiveProbability(
  m: RealMatchInput,
  market: string,
  outcome: string,
): number | null {
  if ((m.sport ?? "football") !== "football") {
    const cOdds = customMarketOdds(m.markets ?? null, market, outcome);
    if (cOdds != null) return Math.min(0.95, 0.94 / Math.max(1.02, cOdds));
    return null;
  }

  const isLive = m.status === "live";
  const homeScore = m.homeScore ?? 0;
  const awayScore = m.awayScore ?? 0;
  const effMinuteLabel = isLive
    ? effectiveRealMinuteLabel(m)
    : (m.minute ?? null);
  const minute = isLive ? minuteNumber(effMinuteLabel) : 0;
  if (!hasReliableRealMarketHistory(m, market, effMinuteLabel)) return null;

  const model = realMatchScoreModel({
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    homeScore,
    awayScore,
    minute,
    minuteLabel: effMinuteLabel,
    isLive,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? null,
    realStats: m.realStats ?? null,
  });

  const hasFeedTimeline = Boolean(m.externalId && (m.autoSync ?? true));
  const def = MARKET_BY_KEY.get(market);
  if (def && (hasFeedTimeline || !HT_DEPENDENT_MARKETS.has(market))) {
    if (!def.outcomes(m.homeTeam, m.awayTeam).some((o) => o.key === outcome)) {
      return null;
    }
    const splitModel =
      hasFeedTimeline && HT_DEPENDENT_MARKETS.has(market)
        ? realMatchHalfSplitModel({
            oddsHome: m.oddsHome,
            oddsDraw: m.oddsDraw,
            oddsAway: m.oddsAway,
            homeScore,
            awayScore,
            minute,
            minuteLabel: effMinuteLabel,
            isLive,
            redHome: m.redHome ?? 0,
            redAway: m.redAway ?? 0,
            htHomeScore: m.htHomeScore ?? null,
            htAwayScore: m.htAwayScore ?? null,
            events: m.events ?? null,
            realStats: m.realStats ?? null,
            ftModel: model,
          })
        : NEUTRAL_SPLIT_MODEL;

    if (market === "dnb") {
      const resDef = MARKET_BY_KEY.get("result")!;
      const pHome = rawProbOnModel(resDef, "home", model, splitModel);
      const pDraw = rawProbOnModel(resDef, "draw", model, splitModel);
      const pAway = rawProbOnModel(resDef, "away", model, splitModel);
      const pWin = outcome === "home" ? pHome : pAway;
      return Math.min(0.98, pWin + pDraw * 0.48);
    }
    return rawProbOnModel(def, outcome, model, splitModel);
  }

  const cOdds = customMarketOdds(m.markets ?? null, market, outcome);
  if (cOdds != null) {
    return Math.min(0.95, 0.94 / Math.max(1.02, cOdds));
  }
  return null;
}

/**
 * Règlement strict d'un match réel (`source === "manual"`) :
 * - les 19 marchés temps réglementaire dépendent uniquement du score final officiel `(homeScore, awayScore)` ;
 * - les marchés mi-temps / 1er but sont réglés de façon 100 % déterministe dès que le flux officiel
 *   (ou l'admin) fournit le score mi-temps (`htHomeScore`/`htAwayScore`) ou la chronologie complète ;
 * - si la mi-temps réelle n'est pas connue, le pari mi-temps est remboursé (`voided: true`) sans tirage aléatoire.
 */
/** Règlement des marchés servis par le book (2ème mi-temps, corners). */
function settleBookOnly(
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  ctx: {
    htHomeScore: number | null;
    htAwayScore: number | null;
    stats: RealMatchLiveStatsInput | null;
  },
): { won: boolean; voided: boolean } {
  const voided = { won: false, voided: true } as const;

  // « Les deux équipes vont marquer » : tranché sur le score final, jamais remboursé.
  if (market === "btts") {
    const both = homeScore > 0 && awayScore > 0;
    return { won: outcome === "oui" ? both : !both, voided: false };
  }

  // Combinés « résultat / double chance + les deux équipes vont marquer » : chaque combinaison
  // est cotée en Oui/Non exclusifs, donc le Non gagne dès que la combinaison échoue.
  if (market === "result_btts" || market === "dc_btts") {
    const both = homeScore > 0 && awayScore > 0;
    let hit: boolean;
    if (market === "result_btts") {
      hit = outcome.startsWith("home")
        ? homeScore > awayScore
        : outcome.startsWith("away")
          ? awayScore > homeScore
          : homeScore === awayScore;
    } else {
      const dc = outcome.slice(0, 2);
      hit =
        dc === "1X"
          ? homeScore >= awayScore
          : dc === "12"
            ? homeScore !== awayScore
            : awayScore >= homeScore;
    }
    const yes = outcome.endsWith("_yes");
    return { won: yes ? hit && both : !(hit && both), voided: false };
  }

  // 1ère mi-temps : 1x2 et total réglés sur le score à la pause (remboursé s'il manque).
  if (market === "ht_result" || market === "ht_total_ou") {
    const { htHomeScore: htH, htAwayScore: htA } = ctx;
    if (
      htH == null ||
      htA == null ||
      !Number.isFinite(htH) ||
      !Number.isFinite(htA) ||
      htH < 0 ||
      htA < 0 ||
      htH > homeScore ||
      htA > awayScore
    ) {
      return voided;
    }
    if (market === "ht_result") {
      const won =
        outcome === "home"
          ? htH > htA
          : outcome === "away"
            ? htA > htH
            : htH === htA;
      return { won, voided: false };
    }
    const line = totalLineOf(outcome);
    if (line == null) return voided;
    const tot = htH + htA;
    if (isExactLine(tot, line)) return voided;
    return {
      won: outcome.endsWith("_over") ? tot > line : tot < line,
      voided: false,
    };
  }

  if (
    market === "h2_result" ||
    market === "h2_total_ou" ||
    market === "h2_handicap"
  ) {
    const { htHomeScore: htH, htAwayScore: htA } = ctx;
    if (
      htH == null ||
      htA == null ||
      !Number.isFinite(htH) ||
      !Number.isFinite(htA) ||
      htH < 0 ||
      htA < 0 ||
      htH > homeScore ||
      htA > awayScore
    ) {
      return voided;
    }
    const h2Home = homeScore - htH;
    const h2Away = awayScore - htA;
    if (market === "h2_result") {
      const won =
        outcome === "home"
          ? h2Home > h2Away
          : outcome === "away"
            ? h2Away > h2Home
            : h2Home === h2Away;
      return { won, voided: false };
    }
    if (market === "h2_handicap") {
      const line = /^h2h_/.test(outcome)
        ? asianLineOf(outcome.replace(/^h2h_/, "ha_"))
        : null;
      if (line == null) return voided;
      const diff = h2Home + line - h2Away;
      if (diff === 0) return voided;
      return {
        won: outcome.endsWith("_home") ? diff > 0 : diff < 0,
        voided: false,
      };
    }
    const line = h2TotalLineOf(outcome);
    if (line == null) return voided;
    const tot = h2Home + h2Away;
    if (isExactLine(tot, line)) return voided;
    return {
      won: outcome.endsWith("_over") ? tot > line : tot < line,
      voided: false,
    };
  }

  // Toutes les familles de statistiques (corners, cartons, tirs, fautes, hors-jeu) :
  // total = somme des deux équipes, handicap = écart vu de l'équipe 1.
  const corners = {
    home: ctx.stats?.cornersHome,
    away: ctx.stats?.cornersAway,
  };
  const cards = {
    home: ctx.stats?.yellowCardsHome,
    away: ctx.stats?.yellowCardsAway,
  };
  const shotsOnTarget = {
    home: ctx.stats?.shotsOnTargetHome,
    away: ctx.stats?.shotsOnTargetAway,
  };
  const shotsTotal = {
    home: ctx.stats?.shotsTotalHome,
    away: ctx.stats?.shotsTotalAway,
  };
  const fouls = { home: ctx.stats?.foulsHome, away: ctx.stats?.foulsAway };
  const offsides = {
    home: ctx.stats?.offsidesHome,
    away: ctx.stats?.offsidesAway,
  };
  // Totaux (`xx_`) et handicaps (`xxh_`) d'une même statistique partagent la même source.
  const statFamily: Record<
    string,
    { home?: number | null; away?: number | null } | undefined
  > = {
    co: corners,
    cha: corners,
    cd: cards,
    cdh: cards,
    sot: shotsOnTarget,
    soth: shotsOnTarget,
    st: shotsTotal,
    sth: shotsTotal,
    fl: fouls,
    flh: fouls,
    of: offsides,
    ofh: offsides,
  };
  const parts = splitStatKey(outcome);
  if (!parts) return voided;
  const family = statFamily[parts.prefix];
  if (!family) return voided;
  const left = family.home;
  const right = family.away;
  if (left == null || right == null || !Number.isSafeInteger(left) || !Number.isSafeInteger(right) || left < 0 || right < 0) return voided;
  if (parts.side === "over" || parts.side === "under") {
    const tot = left + right;
    if (isExactLine(tot, parts.line)) return voided;
    return {
      won: parts.side === "over" ? tot > parts.line : tot < parts.line,
      voided: false,
    };
  }
  const diff = left + parts.line - right;
  if (diff === 0) return voided;
  return { won: parts.side === "home" ? diff > 0 : diff < 0, voided: false };
}

export function realMatchSettle(
  market: string,
  outcome: string,
  homeScore: number,
  awayScore: number,
  events?: MatchTimelineEvent[] | null,
  matchId = 0,
  htHomeScore?: number | null,
  htAwayScore?: number | null,
  realStats?: RealMatchLiveStatsInput | null,
): { won: boolean; voided: boolean } {
  // Familles « book uniquement » : règlement déterministe sur la seconde période (score de
  // mi-temps) ou sur les statistiques officielles. Sans donnée → remboursement, jamais un
  // pari tranché au hasard.
  if (BOOK_ONLY_MARKETS.has(market)) {
    return settleBookOnly(market, outcome, homeScore, awayScore, {
      htHomeScore: htHomeScore ?? null,
      htAwayScore: htAwayScore ?? null,
      stats: realStats ?? null,
    });
  }
  const def = MARKET_BY_KEY.get(market);
  if (!def) return { won: false, voided: true };

  // Temps des buts : règlement uniquement sur la chronologie officielle complète, sinon
  // remboursement (jamais de minute devinée).
  if (GOAL_TIMING_MARKETS.has(market)) {
    const seq = verifiedGoalSequence(homeScore, awayScore, events ?? null);
    if (!seq) return { won: false, voided: true };
    return { won: goalTimingWin(market, outcome, seq), voided: false };
  }

  if (HT_DEPENDENT_MARKETS.has(market)) {
    const exactEvents = hasVerifiedGoalTimeline(homeScore, awayScore, events);
    const hasHtPair =
      htHomeScore != null &&
      htAwayScore != null &&
      Number.isFinite(htHomeScore) &&
      Number.isFinite(htAwayScore) &&
      htHomeScore >= 0 &&
      htAwayScore >= 0 &&
      htHomeScore <= homeScore &&
      htAwayScore <= awayScore;

    if (market === "first_team_to_score") {
      const unambiguousFirst =
        (homeScore === 0 && awayScore === 0) ||
        (homeScore > 0 && awayScore === 0) ||
        (awayScore > 0 && homeScore === 0) ||
        exactEvents ||
        (hasHtPair &&
          ((htHomeScore! > 0 && htAwayScore! === 0) ||
            (htAwayScore! > 0 && htHomeScore! === 0)));
      if (!unambiguousFirst) {
        return { won: false, voided: true };
      }
    } else if (!exactEvents && !hasHtPair) {
      return { won: false, voided: true };
    }

    const effectiveEvents =
      exactEvents || !hasHtPair
        ? events
        : synthesizeEventsFromHtScore(
            homeScore,
            awayScore,
            htHomeScore!,
            htAwayScore!,
          );

    return marketSettle(
      market,
      outcome,
      homeScore,
      awayScore,
      effectiveEvents,
      matchId,
    );
  }

  return marketSettle(market, outcome, homeScore, awayScore, events, matchId);
}

/**
 * Restitue le score officiel de la 1ère mi-temps `(htHome, htAway)` uniquement lorsqu'il est
 * 100 % certain et vérifié (jamais d'approximation en cours de match).
 */
export function resolveConfirmedHalfTimeScore(params: {
  source: "manual" | "virtual";
  minute: string | null | undefined;
  status?: string | null;
  homeScore: number;
  awayScore: number;
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  events?: MatchTimelineEvent[] | null;
  matchId?: number;
}): { htHome: number; htAway: number } | null {
  if (!isFirstHalfCompleted(params.minute, params.status)) return null;

  const h = Math.max(0, params.homeScore);
  const a = Math.max(0, params.awayScore);

  if (params.source === "virtual") {
    const tl = extractMatchTimelineStats(
      h,
      a,
      params.events ?? null,
      params.matchId ?? 0,
    );
    return { htHome: tl.htHome, htAway: tl.htAway };
  }

  // Match réel : 1) linescores mi-temps explicites
  if (
    params.htHomeScore != null &&
    params.htAwayScore != null &&
    Number.isFinite(params.htHomeScore) &&
    Number.isFinite(params.htAwayScore) &&
    params.htHomeScore >= 0 &&
    params.htAwayScore >= 0 &&
    params.htHomeScore <= h &&
    params.htAwayScore <= a
  ) {
    return { htHome: params.htHomeScore, htAway: params.htAwayScore };
  }

  // 2) Score actuel 0 - 0 après la fin de la 1ère période => score MT nécessairement 0 - 0
  if (h === 0 && a === 0) {
    return { htHome: 0, htAway: 0 };
  }

  // 3) Tous les buts du match sont couverts avec leur minute officielle dans `events`
  if (hasVerifiedGoalTimeline(h, a, params.events ?? null)) {
    const tl = extractMatchTimelineStats(
      h,
      a,
      params.events ?? null,
      params.matchId ?? 0,
    );
    return { htHome: tl.htHome, htAway: tl.htAway };
  }

  return null;
}

/** Settlements must never turn an absent or malformed persisted score into 0–0. */
export function hasValidMatchScore(home: number | null | undefined, away: number | null | undefined): boolean {
  return home != null && away != null && Number.isSafeInteger(home) && Number.isSafeInteger(away) && home >= 0 && away >= 0;
}

export interface EarlyLiveSettleDecision {
  won: boolean;
  voided: boolean;
  /** `true` si la décision repose sur ≥ 1 but inscrit (soumis au délai anti-VAR sur match réel). */
  dependsOnGoals: boolean;
}

/**
 * Évalue si un pari sur un match encore en direct (`status === "live"`) est DÉJÀ
 * mathématiquement et irréversiblement tranché (sans aucun plafond heuristique de buts futurs) :
 * - Marchés 1ère mi-temps (`ht_result`, `ht_total_ou`) dès que la 1ère période est terminée (`MT` ou `≥ 46'`),
 *   ou dès qu'un seuil `Plus de / Moins de` est franchi en 1ère mi-temps ;
 * - `MT-Fin` (`ht_ft`) perdant dès la mi-temps si l'issue de la 1ère période ne correspond pas ;
 * - Seuils monotones irréversibles en temps réglementaire (`total_ou`, `home_total`, `away_total`,
 *   `btts`, `first_team_to_score`, `clean_sheet`, `to_nil`, `score_exact`, `total_exact`, `goal_range`,
 *   `result_total` under, `highest_scoring_half`).
 */
export function tryEarlyLiveSettle(
  market: string,
  outcome: string,
  params: {
    source: "manual" | "virtual";
    status?: string | null;
    minute: string | null | undefined;
    homeScore: number;
    awayScore: number;
    htHomeScore?: number | null;
    htAwayScore?: number | null;
    events?: MatchTimelineEvent[] | null;
    matchId?: number;
  },
): EarlyLiveSettleDecision | null {
  const def = MARKET_BY_KEY.get(market);
  if (!def || !hasValidMatchScore(params.homeScore, params.awayScore)) return null;
  if (!def.outcomes("Domicile", "Extérieur").some((o) => o.key === outcome))
    return null;

  const h = Math.max(0, params.homeScore);
  const a = Math.max(0, params.awayScore);
  const tot = h + a;
  const fhDone = isFirstHalfCompleted(params.minute, params.status);
  const htConfirmed = fhDone ? resolveConfirmedHalfTimeScore(params) : null;

  // 1. 1x2 · 1ère mi-temps : intégralement tranché dès la fin de la 1ère période
  if (market === "ht_result") {
    if (!htConfirmed) return null;
    const won =
      outcome === "home"
        ? htConfirmed.htHome > htConfirmed.htAway
        : outcome === "away"
          ? htConfirmed.htAway > htConfirmed.htHome
          : htConfirmed.htHome === htConfirmed.htAway;
    return {
      won,
      voided: false,
      dependsOnGoals: htConfirmed.htHome + htConfirmed.htAway > 0,
    };
  }

  // 2. Total · 1ère mi-temps : tranché dès franchissement du seuil en 1re MT OU dès la fin de la 1re MT
  if (market === "ht_total_ou") {
    const m = /^ht_ou_(\d+)_(\d+)_(over|under)$/.exec(outcome);
    if (!m) return null;
    const line = Number(`${m[1]}.${m[2]}`);
    const isOver = m[3] === "over";

    if (htConfirmed) {
      const htTot = htConfirmed.htHome + htConfirmed.htAway;
      return {
        won: isOver ? htTot > line : htTot <= line,
        voided: false,
        dependsOnGoals: htTot > 0,
      };
    }

    // Toujours en 1ère mi-temps (`!fhDone`) : tous les buts actuels appartiennent à la 1ère MT
    if (!fhDone && tot > line) {
      return {
        won: isOver,
        voided: false,
        dependsOnGoals: true,
      };
    }
    return null;
  }

  // 3. MT-Fin : perdant dès la pause si le symbole de la 1ère mi-temps est déjà faux
  if (market === "ht_ft") {
    if (!htConfirmed) return null;
    const [expectedHt] = outcome.split("_");
    const actualHt = htSymbol(htConfirmed.htHome, htConfirmed.htAway);
    if (expectedHt && actualHt !== expectedHt) {
      return {
        won: false,
        voided: false,
        dependsOnGoals: htConfirmed.htHome + htConfirmed.htAway > 0,
      };
    }
    return null;
  }

  // 4. Mi-temps avec le plus de buts : tranché si la 2e MT a déjà dépassé (ou égalé pour `h1`) la 1re MT
  if (market === "highest_scoring_half") {
    if (!htConfirmed) return null;
    const g1 = htConfirmed.htHome + htConfirmed.htAway;
    const curG2 =
      Math.max(0, h - htConfirmed.htHome) + Math.max(0, a - htConfirmed.htAway);
    if (curG2 > g1) {
      return {
        won: outcome === "h2",
        voided: false,
        dependsOnGoals: true,
      };
    }
    if (curG2 === g1 && outcome === "h1") {
      return {
        won: false,
        voided: false,
        dependsOnGoals: tot > 0,
      };
    }
    return null;
  }

  // 5. 1er but inscrit
  if (market === "first_team_to_score") {
    if (tot === 0) return null;
    if (outcome === "none") {
      return { won: false, voided: false, dependsOnGoals: true };
    }
    if (h > 0 && a === 0) {
      return { won: outcome === "home", voided: false, dependsOnGoals: true };
    }
    if (a > 0 && h === 0) {
      return { won: outcome === "away", voided: false, dependsOnGoals: true };
    }
    if (
      params.source === "virtual" ||
      hasVerifiedGoalTimeline(h, a, params.events ?? null)
    ) {
      const tl = extractMatchTimelineStats(
        h,
        a,
        params.events ?? null,
        params.matchId ?? 0,
      );
      if (tl.firstScorer !== "none") {
        return {
          won: outcome === tl.firstScorer,
          voided: false,
          dependsOnGoals: true,
        };
      }
    }
    if (htConfirmed) {
      if (htConfirmed.htHome > 0 && htConfirmed.htAway === 0) {
        return { won: outcome === "home", voided: false, dependsOnGoals: true };
      }
      if (htConfirmed.htAway > 0 && htConfirmed.htHome === 0) {
        return { won: outcome === "away", voided: false, dependsOnGoals: true };
      }
    }
    return null;
  }

  // 6. Total buts temps réglementaire
  if (market === "total_ou") {
    const m = /^ou_(\d+)_(\d+)_(over|under)$/.exec(outcome);
    if (!m) return null;
    const line = Number(`${m[1]}.${m[2]}`);
    if (tot > line) {
      return { won: m[3] === "over", voided: false, dependsOnGoals: true };
    }
    return null;
  }

  // 7. Total individuel Équipe 1 / Équipe 2
  if (market === "home_total" || market === "away_total") {
    const m = /^(h|a)_(\d+)_(\d+)_(over|under)$/.exec(outcome);
    if (!m) return null;
    const line = Number(`${m[2]}.${m[3]}`);
    const teamGoals = m[1] === "h" ? h : a;
    if (teamGoals > line) {
      return { won: m[4] === "over", voided: false, dependsOnGoals: true };
    }
    return null;
  }

  // 8. Les deux équipes vont marquer
  if (market === "btts") {
    if (h > 0 && a > 0) {
      return { won: outcome === "oui", voided: false, dependsOnGoals: true };
    }
    return null;
  }

  // 9. Clean sheet & Victoire sans encaisser
  if (market === "home_clean_sheet" || market === "home_to_nil") {
    if (a > 0) {
      return { won: outcome === "non", voided: false, dependsOnGoals: true };
    }
    return null;
  }
  if (market === "away_clean_sheet" || market === "away_to_nil") {
    if (h > 0) {
      return { won: outcome === "non", voided: false, dependsOnGoals: true };
    }
    return null;
  }

  // 10. Combinaisons Résultat + Total / Résultat + BTTS (issues devenues impossibles)
  if (market === "result_total") {
    if (outcome === "under" && tot >= 3) {
      return { won: false, voided: false, dependsOnGoals: true };
    }
    return null;
  }
  // A current result or double-chance outcome can always change while play
  // continues, even after both teams have scored. Neither the Yes nor the No
  // combination is mathematically settled before the final result.
  if (market === "result_btts" || market === "dc_btts") return null;

  // 11. Intervalle de buts, Nombre exact de buts, Score exact
  if (market === "goal_range") {
    if (tot >= 6) {
      return { won: outcome === "6p", voided: false, dependsOnGoals: true };
    }
    if (outcome === "0_1" && tot >= 2) {
      return { won: false, voided: false, dependsOnGoals: true };
    }
    if (outcome === "2_3" && tot >= 4) {
      return { won: false, voided: false, dependsOnGoals: true };
    }
    return null;
  }

  if (market === "total_exact") {
    if (outcome === "5+" && tot >= 5) {
      return { won: true, voided: false, dependsOnGoals: true };
    }
    if (outcome !== "5+" && tot > Number(outcome)) {
      return { won: false, voided: false, dependsOnGoals: true };
    }
    return null;
  }

  if (market === "score_exact") {
    if (outcome === "other") {
      if (h > 5 || a > 5) {
        return { won: true, voided: false, dependsOnGoals: true };
      }
      return null;
    }
    const parts = /^(\d+)_(\d+)$/.exec(outcome);
    if (parts) {
      const targetH = Number(parts[1]);
      const targetA = Number(parts[2]);
      if (h > targetH || a > targetA) {
        return { won: false, voided: false, dependsOnGoals: true };
      }
    }
    return null;
  }

  return null;
}
