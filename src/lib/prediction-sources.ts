/**
 * Sources d'autorité des questions de prédiction « réelles ».
 *
 * Ce module ne dépend NI de la base de données NI d'aucun autre module
 * serveur : les évaluateurs y sont purs (testables hors ligne) et seuls les
 * fetchs Binance (API publique sans clé) y sont effectués. L'orchestration
 * (lecture des matchs en base, repli ESPN, règlement) vit dans
 * `src/lib/predictions.ts`.
 *
 * Économie de quotas : Binance n'est appelé qu'à la génération d'une fenêtre
 * crypto (1×/jour) et à la résolution d'une question échue (1×/question) —
 * jamais sur le chemin de lecture du catalogue.
 */

export type EspnMatchRule = "over25" | "home_win";

/** Issue Oui/Non d'une question binaire liée à un match réel terminé. */
export function evaluateEspnMatchOutcome(
  rule: string,
  homeScore: number,
  awayScore: number
): "yes" | "no" {
  if (rule === "home_win") {
    return homeScore > awayScore ? "yes" : "no";
  }
  // "over25" (défaut) : plus de 2,5 buts dans le match.
  return homeScore + awayScore > 2 ? "yes" : "no";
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

/** Prix courant d'un symbole Binance (ex. BTCUSDT). `null` si source injoignable. */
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
  return null;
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
  return fetchBinancePrice(sym);
}
