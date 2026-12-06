/**
 * Cotes en direct réelles, récupérées auprès du flux live de 1xBet
 * (`service-api/main-live-feed/v3/games1x2`).
 *
 * Le flux renvoie, en une requête, tous les matchs en cours avec :
 *  - le sport (`sport.id`, 1 = football), la compétition (`liga`) ;
 *  - les deux équipes (`opponent1` / `opponent2`) ;
 *  - le score et le chrono (`scores.scoreOpp1/2`, `scores.timer.timeSec`) ;
 *  - les marchés et leur état : `eventGroups` (groupId 1 = 1x2, 17 = total, 62 = les deux
 *    marquent), avec `blocked: true` quand le bookmaker a suspendu le marché ;
 *  - les statistiques live (`scores.tabloStats` : xG, possession, tirs, corners…).
 *
 * Ce module ne conserve que ce qui est nécessaire à la cotation : le 1x2 dévigorisé, la ligne
 * de total et le « les deux marquent », plus le score pour refuser une cote périmée.
 *
 * Le cache est un `globalThis` : il survit d'une invocation à l'autre dans une même instance
 * serverless, avec un TTL court (les cotes live bougent en continu) et un « single flight »
 * pour éviter d'empiler les requêtes quand plusieurs visiteurs arrivent en même temps.
 */

const FEED_URL =
  "https://1xbet.com/service-api/main-live-feed/v3/games1x2?cfView=3&count=50&fcountry=25&gr=285&grMode=4&lng=fr&ref=1";

const CACHE_TTL_MS = 12_000;
const FETCH_TIMEOUT_MS = 3_500;

export type LiveQuote = {
  homeKey: string;
  awayKey: string;
  homeName: string;
  awayName: string;
  league: string | null;
  homeScore: number | null;
  awayScore: number | null;
  timeSec: number | null;
  oddsHome: number;
  oddsDraw: number;
  oddsAway: number;
  blocked: boolean;
  totalLine: number | null;
  totalOver: number | null;
  totalUnder: number | null;
  bttsYes: number | null;
  bttsNo: number | null;
  fetchedAt: number;
};

export type LiveProbs = { pH: number; pD: number; pA: number };

type CacheShape = {
  at: number;
  quotes: LiveQuote[];
  inFlight: Promise<void> | null;
  lastError: string | null;
};

const globalKey = "__pulse1xbetLiveFeed";
function store(): CacheShape {
  const g = globalThis as unknown as Record<string, CacheShape | undefined>;
  if (!g[globalKey]) {
    g[globalKey] = { at: 0, quotes: [], inFlight: null, lastError: null };
  }
  return g[globalKey]!;
}

/** Désactivation d'urgence sans redéploiement de code : `LIVE_ODDS_1XBET=off`. */
export function isLiveOddsProviderEnabled(): boolean {
  return (process.env.LIVE_ODDS_1XBET ?? "").toLowerCase() !== "off";
}

/**
 * Suffixes de club sans valeur discriminante. Attention : ne jamais y mettre un mot qui
 * distingue deux équipes (« Atlético », « Deportivo », « Real »…), sinon Real Madrid et
 * Atlético Madrid se retrouveraient sur la même clé.
 */
const NOISE_TOKENS = new Set([
  "fc",
  "cf",
  "ac",
  "ss",
  "ssc",
  "sc",
  "as",
  "asc",
  "ca",
  "cd",
  "ud",
  "sv",
  "vfl",
  "vfb",
  "fk",
  "bk",
  "if",
  "sk",
  "us",
  "de",
  "the",
  "club",
  "clube",
  "calcio",
  "balompie",
]);

/**
 * Rapprochements explicites pour les clubs dont le nom diffère vraiment d'une source à
 * l'autre (traduction, surnom, langue). On ne fait aucun rapprochement approximatif au-delà :
 * mieux vaut ne pas utiliser la cote du bookmaker que de coter le mauvais match.
 */
const TEAM_ALIASES: Record<string, string> = {
  "paris sg": "paris",
  "paris saint germain": "paris",
  psg: "paris",
  "bayern munich": "bayern",
  "bayern munchen": "bayern",
  "fc barcelone": "barcelona",
  barcelone: "barcelona",
  "inter milan": "inter",
  internazionale: "inter",
  "borussia dortmund": "dortmund",
  "bayer leverkusen": "leverkusen",
  "rb leipzig": "leipzig",
  "sporting cp": "sporting",
  "sporting lisbonne": "sporting",
  "sl benfica": "benfica",
  "fc porto": "porto",
};

/** Clé de rapprochement des équipes entre les deux sources (accents, suffixes de club). */
export function teamKey(raw: string | null | undefined): string {
  const key = (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((t) => t && !NOISE_TOKENS.has(t) && !/^\d+$/.test(t))
    .join(" ")
    .trim();
  return TEAM_ALIASES[key] ?? key;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

type RawEvent = {
  type?: number;
  cf?: number;
  parameter?: number;
  blocked?: boolean;
};

function groupEvents(game: Record<string, unknown>, groupId: number) {
  const groups = Array.isArray(game.eventGroups) ? game.eventGroups : [];
  for (const g of groups) {
    const r = rec(g);
    if (!r || num(r.groupId) !== groupId) continue;
    const events = Array.isArray(r.events) ? r.events : [];
    return events.flatMap((pair) =>
      Array.isArray(pair) ? pair.map((e) => (rec(e) ?? {}) as RawEvent) : [],
    );
  }
  return [] as RawEvent[];
}

function oddOf(events: RawEvent[], type: number, parameter?: number) {
  for (const e of events) {
    if (num(e.type) !== type) continue;
    if (parameter != null && num(e.parameter) !== parameter) continue;
    const cf = num(e.cf);
    if (cf == null || cf <= 1.01) continue;
    if (e.blocked === true) continue;
    return cf;
  }
  return null;
}

function centeredParameter(events: RawEvent[]) {
  for (const e of events) {
    const p = num(e.parameter);
    if (p != null) return p;
  }
  return null;
}

/** Transforme une réponse brute du flux en cotation utilisable (1x2 uniquement). */
export function parseLiveFeed(payload: unknown, now = Date.now()): LiveQuote[] {
  const games = Array.isArray(payload) ? payload : [];
  const out: LiveQuote[] = [];
  for (const raw of games) {
    const game = rec(raw);
    if (!game) continue;
    const sport = rec(game.sport);
    if (num(sport?.id) !== 1) continue; // football uniquement

    const o1 = rec(game.opponent1);
    const o2 = rec(game.opponent2);
    const homeName = String(o1?.fullNameEng ?? o1?.fullName ?? "");
    const awayName = String(o2?.fullNameEng ?? o2?.fullName ?? "");
    if (!homeName || !awayName) continue;

    const scores = rec(game.scores);
    const x1 = groupEvents(game, 1);
    const homeOdds = oddOf(x1, 1);
    const drawOdds = oddOf(x1, 2);
    const awayOdds = oddOf(x1, 3);
    if (homeOdds == null || drawOdds == null || awayOdds == null) continue;

    const totals = groupEvents(game, 17);
    const totLine = centeredParameter(totals);
    const btts = groupEvents(game, 62);
    const bttsLine = centeredParameter(btts);
    const liga = rec(game.liga);

    out.push({
      homeKey: teamKey(homeName),
      awayKey: teamKey(awayName),
      homeName,
      awayName,
      league: liga ? String(liga.name ?? liga.nameEng ?? "") || null : null,
      homeScore: num(scores?.scoreOpp1),
      awayScore: num(scores?.scoreOpp2),
      timeSec: num(rec(scores?.timer)?.timeSec),
      oddsHome: homeOdds,
      oddsDraw: drawOdds,
      oddsAway: awayOdds,
      blocked: x1.some((e) => e.blocked === true),
      totalLine: totLine,
      totalOver: totLine != null ? oddOf(totals, 9, totLine) : null,
      totalUnder: totLine != null ? oddOf(totals, 10, totLine) : null,
      bttsYes: bttsLine != null ? oddOf(btts, 13, bttsLine) : null,
      bttsNo: bttsLine != null ? oddOf(btts, 14, bttsLine) : null,
      fetchedAt: now,
    });
  }
  return out;
}

async function fetchOnce(): Promise<LiveQuote[]> {
  const res = await fetch(FEED_URL, {
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      accept: "application/json, text/plain, */*",
      "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      referer: "https://1xbet.com/fr/live/Football/",
    },
  });
  if (!res.ok) throw new Error(`1xbet feed ${res.status}`);
  return parseLiveFeed(await res.json());
}

/**
 * Rafraîchit le cache si nécessaire. Ne lève jamais : en cas d'échec réseau ou de blocage,
 * la cotation retombe simplement sur le modèle interne.
 */
export async function refreshProviderLiveOdds(force = false): Promise<void> {
  if (!isLiveOddsProviderEnabled()) return;
  const c = store();
  if (!force && Date.now() - c.at < CACHE_TTL_MS) return;
  if (c.inFlight) return c.inFlight;
  c.inFlight = (async () => {
    try {
      const quotes = await fetchOnce();
      c.quotes = quotes;
      c.at = Date.now();
      c.lastError = null;
    } catch (err) {
      c.lastError = err instanceof Error ? err.message : String(err);
      // On garde les dernières cotes connues : mieux vaut 12 s d'ancienneté que rien.
      c.at = Date.now();
    } finally {
      c.inFlight = null;
    }
  })();
  return c.inFlight;
}

export function providerLiveFeedStats() {
  const c = store();
  return {
    enabled: isLiveOddsProviderEnabled(),
    quotes: c.quotes.length,
    ageMs: c.at ? Date.now() - c.at : null,
    lastError: c.lastError,
  };
}

/** Recherche d'une cote pour un match, avec tolérance sur les suffixes de club. */
function findQuote(
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
): LiveQuote | null {
  const c = store();
  if (Date.now() - c.at > 120_000) return null;
  const hk = teamKey(home);
  const ak = teamKey(away);
  if (!hk || !ak) return null;
  const scoreOk = (q: LiveQuote) =>
    (q.homeScore == null || q.homeScore === homeScore) &&
    (q.awayScore == null || q.awayScore === awayScore);

  const exact = c.quotes.find(
    (q) => q.homeKey === hk && q.awayKey === ak && scoreOk(q),
  );
  if (exact) return exact;

  const hTok = hk.split(" ");
  const aTok = ak.split(" ");
  const subset = (small: string[], big: string[]) =>
    small.length > 0 && small.every((t) => big.includes(t));
  return (
    c.quotes.find((q) => {
      if (!scoreOk(q)) return false;
      const qh = q.homeKey.split(" ");
      const qa = q.awayKey.split(" ");
      return (
        (subset(hTok, qh) || subset(qh, hTok)) &&
        (subset(aTok, qa) || subset(qa, aTok))
      );
    }) ?? null
  );
}

/**
 * Probabilités 1x2 dévigorisées du bookmaker pour ce match, ou `null` si le match n'est pas
 * couvert / si le marché est suspendu / si le score ne correspond pas.
 */
export function getProviderLiveProbs(
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
): LiveProbs | null {
  if (!isLiveOddsProviderEnabled()) return null;
  const q = findQuote(home, away, homeScore, awayScore);
  if (!q || q.blocked) return null;
  const rawH = 1 / q.oddsHome;
  const rawD = 1 / q.oddsDraw;
  const rawA = 1 / q.oddsAway;
  const sum = rawH + rawD + rawA;
  if (!(sum > 0.9 && sum < 1.25)) return null;
  return { pH: rawH / sum, pD: rawD / sum, pA: rawA / sum };
}

/** Ligne de total et « les deux marquent » du bookmaker, pour les marchés dérivés. */
export function getProviderLiveExtras(
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
): LiveQuote | null {
  if (!isLiveOddsProviderEnabled()) return null;
  const q = findQuote(home, away, homeScore, awayScore);
  return q && !q.blocked ? q : null;
}
