/**
 * Sources d'autorité des questions de prédiction « réelles ».
 *
 * Ce module ne dépend NI de la base de données NI d'aucun autre module
 * serveur : les évaluateurs y sont purs (testables hors ligne) et seuls les
 * fetchs de prix publics y sont effectués (Binance sans clé, repli CoinGecko
 * — Binance est souvent injoignable/geo-bloqué depuis les runtimes cloud).
 * L'orchestration (lecture des matchs en base, repli ESPN, règlement) vit
 * dans `src/lib/predictions.ts`.
 *
 * Économie de quotas : les APIs de prix ne sont appelées qu'à la génération
 * d'une fenêtre crypto (1×/jour) et à la résolution d'une question échue
 * (1×/question) — jamais sur le chemin de lecture du catalogue.
 */

export type EspnMatchRule = "over25" | "home_win";

/** Issue Oui/Non d'une question binaire liée à un match réel terminé. */
/**
 * Données temporelles optionnelles (mi-temps, premier buteur) lues dans le
 * résumé ESPN / la base. Absentes → les marchés concernés retournent
 * `null` (question en attente, jamais devinée).
 */
export interface EspnMatchExtraData {
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  /** Équipe du premier but vérifié ; "none" = match sans aucun but. */
  firstGoalScorer?: "home" | "away" | "none" | null;
  /** Corners du match (stats officielles), si disponibles. */
  cornersHome?: number | null;
  cornersAway?: number | null;
  /** Cartons jaunes + rouges de chaque équipe, si disponibles. */
  cardsHome?: number | null;
  cardsAway?: number | null;
  /** Arrêts des gardiens (stats officielles), si disponibles. */
  savesHome?: number | null;
  savesAway?: number | null;
  /**
   * Nombre de buts par joueur (noms normalisés), uniquement quand la
   * chronologie des buts est complète et vérifiée (marchés joueurs).
   */
  playerGoalCounts?: Record<string, number> | null;
  /** Ligne des marchés totaux statistiques (corners_over, cards_over). */
  line?: number | null;
}

/**
 * Une fixture ne peut porter une question de prédiction que si c'est un
 * match **réel** suivi par ESPN : identifiant externe présent et jamais
 * un match du moteur virtuel (`matches.source = "virtual"`, qui n'a pas
 * d'identifiant ESPN). Garde-fou explicite — les prédictions ne doivent
 * rien proposer sur des matchs virtuels ou scriptés.
 */
export function isRealEspnFixtureRef(fixture: {
  externalId?: string | null;
  source?: string | null;
}): boolean {
  return (
    typeof fixture.externalId === "string" &&
    fixture.externalId.trim().length > 0 &&
    fixture.source !== "virtual"
  );
}

export type PlayerMarketBase =
  | "player_anytime"
  | "player_brace"
  | "player_hattrick"
  | "gk_clean_sheet"
  | "gk_saves_over";

export interface ParsedPlayerMarketRule {
  base: PlayerMarketBase;
  /** Équipe du joueur dans le match (pricing + gardien). */
  side: "home" | "away";
  /** Nom d'affichage du joueur, tel que publié par ESPN. */
  name: string;
}

/**
 * Règles nommées : `<base>:<home|away>:<Nom du joueur>` — ex.
 * `player_brace:home:Kylian Mbappé`, `gk_clean_sheet:away:Thibaut Courtois`.
 * Le nom voyage dans la règle (aucune colonne ajoutée) ; la résolution
 * compare aux comptages vérifiés des buteurs.
 */
export function parsePlayerMarketRule(
  rule: string
): ParsedPlayerMarketRule | null {
  const parts = rule.split(":");
  if (parts.length < 3) return null;
  const base = parts[0] as PlayerMarketBase;
  if (
    base !== "player_anytime" &&
    base !== "player_brace" &&
    base !== "player_hattrick" &&
    base !== "gk_clean_sheet" &&
    base !== "gk_saves_over"
  ) {
    return null;
  }
  const side = parts[1];
  if (side !== "home" && side !== "away") return null;
  const name = parts.slice(2).join(":").trim();
  if (!name || name.length > 60) return null;
  return { base, side, name };
}

/** Buts d'un joueur nommé dans les comptages vérifiés (matching insensible casse/espaces). */
export function playerGoalsInCounts(
  counts: Record<string, number> | null | undefined,
  name: string
): number | null {
  if (!counts) return null;
  const key = name.trim().toLowerCase();
  for (const [k, v] of Object.entries(counts)) {
    if (k.trim().toLowerCase() === key) return v;
  }
  return 0;
}

export function evaluateEspnMatchOutcome(
  rule: string,
  homeScore: number,
  awayScore: number,
  extra?: EspnMatchExtraData
): "yes" | "no" | null {
  const total = homeScore + awayScore;
  if (rule === "home_win") {
    return homeScore > awayScore ? "yes" : "no";
  }
  if (rule === "away_win") {
    return awayScore > homeScore ? "yes" : "no";
  }
  if (rule === "draw") {
    return homeScore === awayScore ? "yes" : "no";
  }
  if (rule === "win2_home") {
    return homeScore - awayScore >= 2 ? "yes" : "no";
  }
  if (rule === "win2_away") {
    return awayScore - homeScore >= 2 ? "yes" : "no";
  }
  if (rule === "home_clean_sheet") {
    return awayScore === 0 ? "yes" : "no";
  }
  if (rule === "away_clean_sheet") {
    return homeScore === 0 ? "yes" : "no";
  }
  if (rule === "any_team_2") {
    return homeScore >= 2 || awayScore >= 2 ? "yes" : "no";
  }
  if (rule === "btts") {
    // Les deux équipes marquent (≥ 1 but chacune).
    return homeScore > 0 && awayScore > 0 ? "yes" : "no";
  }
  if (rule === "over45") {
    return total > 4 ? "yes" : "no";
  }
  if (rule === "over35") {
    return total > 3 ? "yes" : "no";
  }
  if (rule === "result_btts_home") {
    // Victoire domicile avec les deux équipes qui marquent.
    return homeScore > awayScore && homeScore > 0 && awayScore > 0
      ? "yes"
      : "no";
  }
  if (rule === "result_btts_away") {
    return awayScore > homeScore && homeScore > 0 && awayScore > 0
      ? "yes"
      : "no";
  }
  if (rule === "result_btts_draw") {
    return homeScore === awayScore && homeScore > 0 ? "yes" : "no";
  }
  if (
    rule === "ht_home_win" ||
    rule === "ht_away_win" ||
    rule === "ht_draw"
  ) {
    const htHome = extra?.htHomeScore;
    const htAway = extra?.htAwayScore;
    if (htHome == null || htAway == null) return null;
    if (rule === "ht_home_win") return htHome > htAway ? "yes" : "no";
    if (rule === "ht_away_win") return htAway > htHome ? "yes" : "no";
    return htHome === htAway ? "yes" : "no";
  }
  if (rule === "corners_over" || rule === "cards_over") {
    const homeStat =
      rule === "corners_over" ? extra?.cornersHome : extra?.cardsHome;
    const awayStat =
      rule === "corners_over" ? extra?.cornersAway : extra?.cardsAway;
    const line = extra?.line;
    if (homeStat == null || awayStat == null || line == null) return null;
    return homeStat + awayStat > line ? "yes" : "no";
  }
  if (
    rule === "any_player_brace" ||
    rule === "any_player_hattrick" ||
    rule === "any_two_scorers"
  ) {
    const counts = extra?.playerGoalCounts;
    if (!counts) return null;
    const values = Object.values(counts);
    if (rule === "any_player_brace") {
      return values.some((n) => n >= 2) ? "yes" : "no";
    }
    if (rule === "any_player_hattrick") {
      return values.some((n) => n >= 3) ? "yes" : "no";
    }
    return values.length >= 2 ? "yes" : "no";
  }
  const named = parsePlayerMarketRule(rule);
  if (named) {
    if (
      named.base === "player_anytime" ||
      named.base === "player_brace" ||
      named.base === "player_hattrick"
    ) {
      // Seulement sur chronologie vérifiée ; absent des comptages = 0 but.
      const goals = playerGoalsInCounts(extra?.playerGoalCounts, named.name);
      if (goals == null) return null;
      const threshold =
        named.base === "player_anytime"
          ? 1
          : named.base === "player_brace"
            ? 2
            : 3;
      return goals >= threshold ? "yes" : "no";
    }
    if (named.base === "gk_clean_sheet") {
      const conceded = named.side === "home" ? awayScore : homeScore;
      return conceded === 0 ? "yes" : "no";
    }
    // gk_saves_over
    const saves =
      named.side === "home" ? extra?.savesHome : extra?.savesAway;
    const line = extra?.line;
    if (saves == null || line == null) return null;
    return saves > line ? "yes" : "no";
  }
  if (rule === "first_half_goal" || rule === "second_half_goal") {
    const htHome = extra?.htHomeScore;
    const htAway = extra?.htAwayScore;
    if (htHome == null || htAway == null) return null;
    const htGoals = htHome + htAway;
    const inPeriod = rule === "first_half_goal" ? htGoals : total - htGoals;
    return inPeriod >= 1 ? "yes" : "no";
  }
  if (rule === "first_goal_home" || rule === "first_goal_away") {
    const scorer = extra?.firstGoalScorer;
    if (scorer === "home") return rule === "first_goal_home" ? "yes" : "no";
    if (scorer === "away") return rule === "first_goal_away" ? "yes" : "no";
    if (scorer === "none") return "no";
    // Chronologie inconnue : seul un 0-0 tranche (personne n'a marqué).
    return total === 0 ? "no" : null;
  }
  // "over25" (défaut) : plus de 2,5 buts dans le match.
  return total > 2 ? "yes" : "no";
}

/** Issue « prix en hausse » : strictement supérieur à la référence figée. */
export function evaluatePriceUp(
  referenceValue: number,
  observedPrice: number
): "yes" | "no" {
  return observedPrice > referenceValue ? "yes" : "no";
}

/**
 * Vainqueur « plus de buts » entre ligues : maximum des totaux observés.
 * Égalité éventuelle tranchée par l'ordre des options (déterministe).
 */
export function pickMostGoalsWinner(
  optionKeys: string[],
  goalsByKey: Map<string, number>
): string | null {
  let bestKey: string | null = null;
  let bestGoals = -1;
  for (const key of optionKeys) {
    const goals = goalsByKey.get(key);
    if (goals == null) continue;
    if (goals > bestGoals) {
      bestGoals = goals;
      bestKey = key;
    }
  }
  return bestKey;
}

const BINANCE_BASE = "https://api.binance.com";

function isValidSymbol(symbol: string): boolean {
  return /^[A-Z0-9]{5,12}$/.test(symbol);
}

async function fetchJsonTimeout(url: string, timeoutMs = 6000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const COINGECKO_IDS: Record<string, string> = {
  BTCUSDT: "bitcoin",
  ETHUSDT: "ethereum",
  BNBUSDT: "binancecoin",
  SOLUSDT: "solana",
  XRPUSDT: "ripple",
};

async function fetchCoingeckoPriceUsd(symbol: string): Promise<number | null> {
  const id = COINGECKO_IDS[symbol];
  if (!id) return null;
  const json = await fetchJsonTimeout(
    `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`
  );
  if (json && typeof json === "object") {
    const entry = (json as Record<string, { usd?: unknown }>)[id];
    const price = Number(entry?.usd);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return null;
}

/** Prix CoinGecko le plus proche d'un horodatage (fenêtre ±2 min). */
async function fetchCoingeckoCloseAtUsd(
  symbol: string,
  timestampMs: number
): Promise<number | null> {
  const id = COINGECKO_IDS[symbol];
  if (!id) return null;
  const from = Math.floor((timestampMs - 120_000) / 1000);
  const to = Math.ceil((timestampMs + 120_000) / 1000);
  const json = await fetchJsonTimeout(
    `https://api.coingecko.com/api/v3/coins/${id}/market_chart/range?vs_currency=usd&from=${from}&to=${to}`
  );
  if (json && typeof json === "object") {
    const prices = (json as { prices?: unknown }).prices;
    if (Array.isArray(prices) && prices.length > 0) {
      let best: number | null = null;
      let bestDelta = Infinity;
      for (const point of prices as unknown[]) {
        if (!Array.isArray(point)) continue;
        const t = Number(point[0]);
        const p = Number(point[1]);
        if (!Number.isFinite(t) || !Number.isFinite(p) || p <= 0) continue;
        const delta = Math.abs(t - timestampMs);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = p;
        }
      }
      if (best != null) return best;
    }
  }
  return null;
}

/**
 * Prix courant d'un symbole crypto (ex. BTCUSDT) : Binance d'abord, repli
 * CoinGecko (USD ≈ USDT). `null` uniquement si toutes les sources échouent.
 */
export async function fetchBinancePrice(symbol: string): Promise<number | null> {
  const sym = symbol.trim().toUpperCase();
  if (!isValidSymbol(sym)) return null;
  const json = await fetchJsonTimeout(
    `${BINANCE_BASE}/api/v3/ticker/price?symbol=${encodeURIComponent(sym)}`
  );
  if (json && typeof json === "object" && "price" in json) {
    const price = Number((json as { price?: unknown }).price);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return fetchCoingeckoPriceUsd(sym);
}

/**
 * Clôture de la bougie 1 minute ouverte à `timestampMs` (déterminée et
 * reproductible : c'est la valeur « officielle » de l'échéance, pas le prix
 * du moment où le cron passe). Repli sur le prix courant si la bougie est
 * indisponible. `null` uniquement si Binance est injoignable.
 */
export async function fetchBinanceCloseAt(
  symbol: string,
  timestampMs: number
): Promise<number | null> {
  const sym = symbol.trim().toUpperCase();
  if (!isValidSymbol(sym)) return null;
  const url =
    `${BINANCE_BASE}/api/v3/klines?symbol=${encodeURIComponent(sym)}` +
    `&interval=1m&startTime=${Math.round(timestampMs)}&limit=1`;
  const json = await fetchJsonTimeout(url);
  if (Array.isArray(json) && json.length > 0) {
    const candle = json[0] as unknown[];
    const close = Number(candle[4]);
    if (Number.isFinite(close) && close > 0) return close;
  }
  const coingeckoClose = await fetchCoingeckoCloseAtUsd(sym, timestampMs);
  if (coingeckoClose != null) return coingeckoClose;
  return fetchBinancePrice(sym);
}
