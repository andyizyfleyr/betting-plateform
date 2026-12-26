/**
 * Cotes réelles d'un bookmaker de référence (1xBet) pour les matchs réels : avant-match **et**
 * en direct.
 *
 * Deux flux du même service, de structure identique :
 *  - `main-live-feed/v3/games1x2`  : matchs en cours (score, chrono, marché suspendu ou non) ;
 *  - `main-line-feed/v3/games1x2`  : matchs à venir (heure de coup d'envoi).
 *
 * Chaque rencontre expose les deux équipes, la compétition, le score, le chrono, les principales
 * familles de marchés (`eventGroups`, avec `blocked` quand le bookmaker a fermé le marché) et,
 * pour les totaux, l'échelle complète des lignes (`centralBlockEventGroups`).
 *
 * On n'exploite ici que ce qui est **certain** et vérifiable dans le flux :
 *  - 1x2            : groupId 1, types 1 (V1) / 2 (X) / 3 (V2) ;
 *  - double chance  : groupId 8, types 4 (1X) / 5 (12) / 6 (2X) ;
 *  - total de buts  : groupId 17, types 9 (plus de) / 10 (moins de), `parameter` = ligne.
 * Les autres familles (handicaps, totaux par équipe, score exact…) ne sont pas mappées : mieux
 * vaut ne rien afficher que d'attribuer une cote au mauvais marché.
 *
 * Les cotes sont reprises **telles quelles** (c'est la référence marché), avec un cache court
 * partagé entre invocations, un « single flight » et un repli silencieux : si le flux tombe,
 * le modèle interne reprend la main sans que l'utilisateur voie d'erreur.
 */

import { waitUntil } from "@vercel/functions";

const FEED_BASE = {
  live: "https://1xbet.com/service-api/main-live-feed/v3/games1x2",
  line: "https://1xbet.com/service-api/main-line-feed/v3/games1x2",
} as const;

type FeedKind = keyof typeof FEED_BASE;

/**
 * Taille de page demandée au bookmaker. Constat prod : l'API refuse `count` > 50 (HTTP 400),
 * la page standard reste donc la valeur par défaut. Le mécanisme est conservé (bornes 50–500,
 * réglable via `ODDS_1XBET_COUNT`) au cas où le bookmaker l'ouvrirait, avec repli **automatique**
 * sur 50 : aucune régression possible. Élargir la couverture demande donc d'autres filtres
 * (`fcountry` / `gr`), pas une page plus grande.
 */
const MIN_COUNT = 50;
const MAX_COUNT = 500;
/**
 * Page demandée par défaut. Mesuré en prod : `count=200` est refusé par le flux
 * (`1xbet feed 400`) — la valeur est plafonnée côté bookmaker, ce n'est pas une pagination.
 * Élargir la couverture demande donc de changer les filtres (pays/championnat), pas la taille.
 */
const DEFAULT_COUNT = MIN_COUNT;

function feedCount(): number {
  const raw = Number.parseInt(process.env.ODDS_1XBET_COUNT ?? "", 10);
  if (!Number.isFinite(raw)) return DEFAULT_COUNT;
  return Math.min(MAX_COUNT, Math.max(MIN_COUNT, raw));
}

function feedUrl(kind: FeedKind, count: number): string {
  return `${FEED_BASE[kind]}?cfView=3&count=${count}&fcountry=25&gr=285&grMode=4&lng=fr&ref=1`;
}

/**
 * Flux complémentaire d'avant-match : `topGamesByStat` expose, en une seule réponse, les
 * rencontres à venir avec **tous les marchés principaux à plat** (groupId par issue) et leur
 * `id` (gameId). Il complète `games1x2`, plafonné à 50 événements, et couvre ainsi les matchs
 * que le flux principal ne sert pas (Ligue des Champions, Europa…).
 */
const LINE_EXTRA_URL =
  "https://1xbet.com/service-api/main-line-feed/v3/topGamesByStat?cfView=3&excludeSportIds=66&fcountry=25&gr=285&lng=fr&ref=1";

const LIVE_TTL_MS = 12_000;
const LINE_TTL_MS = 300_000;
const FETCH_TIMEOUT_MS = 3_500;
/** Une page élargie pèse plus lourd : on lui laisse un peu plus de temps avant de replier. */
const FETCH_TIMEOUT_WIDE_MS = 6_000;
/** Tolérance entre l'heure de coup d'envoi du bookmaker et la nôtre. */
const START_TS_TOLERANCE_SEC = 45 * 60;

export type TotalLine = { line: number; over: number; under: number };

/** Handicap signé appliqué à l'équipe 1 (négatif = handicap contre l'équipe 1). */
export type HandicapLine = { line: number; home: number; away: number };

export type ProviderQuote = {
  isLive: boolean;
  /** Identifiant du match chez le bookmaker : clé du catalogue complet (`gameEvents`). */
  gameId: number | null;
  homeKey: string;
  awayKey: string;
  homeName: string;
  awayName: string;
  league: string | null;
  startTs: number | null;
  homeScore: number | null;
  awayScore: number | null;
  timeSec: number | null;
  oddsHome: number;
  oddsDraw: number;
  oddsAway: number;
  doubleChance: { "1X": number; "12": number; X2: number } | null;
  totals: TotalLine[];
  /** Totaux de buts par équipe (familles 15 et 62 du bookmaker). */
  teamTotals: { home: TotalLine[]; away: TotalLine[] };
  /** Échelle des handicaps signés (famille 2 du bookmaker). */
  handicaps: HandicapLine[];
  /** Explicitly suspended main-event market groups in the current list update. */
  blockedGroupIds?: number[];
  /** Individually blocked total/handicap lines observed in the current update. */
  blockedLines?: Array<{ groupId: number; line: number }>;
  blocked: boolean;
  fetchedAt: number;
};

export type ProviderProbs = { pH: number; pD: number; pA: number };

type Cache = {
  at: number;
  quotes: ProviderQuote[];
  inFlight: Promise<void> | null;
  lastError: string | null;
  /** Échecs consécutifs : pilote le backoff exponentiel anti-martèlement. */
  fails?: number;
  /** Taille de page réellement servie (50 = repli sur la page standard). */
  count: number | null;
  /** Raison du repli quand la page élargie n'a pas été servie (diagnostic). */
  countError: string | null;
};

let oddsMutationVersion = 1;
export function oddsProviderVersion(): number {
  return oddsMutationVersion;
}

const liveKey = "__pulse1xbetLiveFeed";
const lineKey = "__pulse1xbetLineFeed";
const lineExtraKey = "__pulse1xbetLineFeedExtra";

function cacheFor(key: string): Cache {
  const g = globalThis as unknown as Record<string, Cache | undefined>;
  if (!g[key]) {
    g[key] = {
      at: 0,
      quotes: [],
      inFlight: null,
      lastError: null,
      count: null,
      countError: null,
    };
  }
  return g[key]!;
}

/** Coupure d'urgence sans redéploiement : `ODDS_PROVIDER=off` (ou l'ancien `LIVE_ODDS_1XBET=off`). */
export function isOddsProviderEnabled(): boolean {
  const flag = (
    process.env.ODDS_PROVIDER ??
    process.env.LIVE_ODDS_1XBET ??
    ""
  ).toLowerCase();
  return flag !== "off" && flag !== "0" && flag !== "false";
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
 * l'autre (traduction, surnom, langue). Aucun rapprochement approximatif au-delà.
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
    .filter((t) => t && !NOISE_TOKENS.has(t))
    .join(" ")
    .trim();
  return TEAM_ALIASES[key] ?? key;
}

type Rec = Record<string, unknown>;
type RawEvent = {
  type?: number;
  cf?: number;
  parameter?: number;
  blocked?: boolean;
  eventParams?: { params?: unknown[] };
};

function asRec(v: unknown): Rec | null {
  return v && typeof v === "object" ? (v as Rec) : null;
}
function asNum(v: unknown): number | null {
  // Number(null), Number("") and Number(false) all equal zero. None of those
  // values proves a 0-0 score, zero line, identifier or timestamp.
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function groupEvents(game: Rec, listKey: string, groupId: number): RawEvent[] {
  const groups = Array.isArray(game[listKey])
    ? (game[listKey] as unknown[])
    : [];
  for (const raw of groups) {
    const g = asRec(raw);
    if (!g || asNum(g.groupId) !== groupId) continue;
    const events = Array.isArray(g.events) ? g.events : [];
    const parsed = events.flatMap((pair) =>
      Array.isArray(pair) ? pair.map((e) => (asRec(e) ?? {}) as RawEvent) : [],
    );
    // A group-level suspension overrides every child. Preserve a marker even
    // for an empty group so the alternate list cannot resurrect its old odds.
    return g.blocked === true ? (parsed.length ? parsed.map((e) => ({ ...e, blocked: true })) : [{ blocked: true }]) : parsed;
  }
  return [];
}

function oddOf(
  events: RawEvent[],
  type: number,
  parameter?: number,
): number | null {
  for (const e of events) {
    if (asNum(e.type) !== type) continue;
    if (parameter != null && asNum(e.parameter) !== parameter) continue;
    if (e.blocked === true) continue;
    const cf = asNum(e.cf);
    if (cf == null || cf <= 1.01) continue;
    return cf;
  }
  return null;
}

/** Échelle complète des totaux (plus de / moins de par ligne). */
function parseTotals(game: Rec): TotalLine[] {
  const central = groupEvents(game, "centralBlockEventGroups", 17);
  const events = central.length
    ? central
    : groupEvents(game, "eventGroups", 17);
  const overs = new Map<number, number>();
  const unders = new Map<number, number>();
  for (const e of events) {
    if (e.blocked === true) continue;
    const line = asNum(e.parameter);
    const cf = asNum(e.cf);
    if (line == null || cf == null || cf <= 1.01) continue;
    const type = asNum(e.type);
    if (type === 9) overs.set(line, cf);
    else if (type === 10) unders.set(line, cf);
  }
  const out: TotalLine[] = [];
  for (const [line, over] of overs) {
    const under = unders.get(line);
    if (under == null) continue;
    out.push({ line, over, under });
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * Garde-fou sémantique : sur une échelle de totaux valide, la cote « plus de » monte
 * avec la ligne et la cote « moins de » descend. Une échelle qui ne respecte pas cette
 * forme n'est pas un total de buts (utile pour valider les familles 15 / 62 du book).
 */
function monotonicLines(lines: TotalLine[]): TotalLine[] {
  const sorted = [...lines].sort((a, b) => a.line - b.line);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].over < sorted[i - 1].over - 1e-6) return [];
    if (sorted[i].under > sorted[i - 1].under + 1e-6) return [];
  }
  return sorted;
}

/** Source d'événements d'un groupe : bloc central (lignes principales) puis groupes classiques. */
function groupEventsAny(game: Rec, groupId: number): RawEvent[] {
  const central = groupEvents(game, "centralBlockEventGroups", groupId);
  return central.length ? central : groupEvents(game, "eventGroups", groupId);
}

/** Totaux d'une équipe : types `overType` / `underType` de la famille concernée. */
function parseSideTotals(
  events: RawEvent[],
  overType: number,
  underType: number,
): TotalLine[] {
  const overs = new Map<number, number>();
  const unders = new Map<number, number>();
  for (const e of events) {
    if (e.blocked === true) continue;
    const line = asNum(e.parameter);
    const cf = asNum(e.cf);
    if (line == null || cf == null || cf <= 1.01) continue;
    const type = asNum(e.type);
    if (type === overType) overs.set(line, cf);
    else if (type === underType) unders.set(line, cf);
  }
  const out: TotalLine[] = [];
  for (const [line, over] of overs) {
    const under = unders.get(line);
    if (under == null) continue;
    out.push({ line, over, under });
  }
  return monotonicLines(out);
}

/** Événements d'un groupe donné, quelle que soit la liste (sous-jeu ou jeu principal). */
function eventsInGroups(groups: unknown[], groupId: number): RawEvent[] {
  for (const raw of groups) {
    const g = asRec(raw);
    if (!g || asNum(g.groupId) !== groupId) continue;
    const events = Array.isArray(g.events) ? (g.events as unknown[]) : [];
    const parsed = events.flatMap((pair) =>
      Array.isArray(pair) ? pair.map((e) => (asRec(e) ?? {}) as RawEvent) : [],
    );
    return g.blocked === true ? (parsed.length ? parsed.map((e) => ({ ...e, blocked: true })) : [{ blocked: true }]) : parsed;
  }
  return [];
}

/** Échelle « Plus de / Moins de » (types 9 / 10) d'un jeu de groupes. */
function totalsFromEvents(events: RawEvent[]): TotalLine[] {
  const overs = new Map<number, number>();
  const unders = new Map<number, number>();
  for (const e of events) {
    if (e.blocked === true) continue;
    const line = asNum(e.parameter);
    const cf = asNum(e.cf);
    if (line == null || cf == null || cf <= 1.01) continue;
    const type = asNum(e.type);
    if (type === 9) overs.set(line, cf);
    else if (type === 10) unders.set(line, cf);
  }
  const out: TotalLine[] = [];
  for (const [line, over] of overs) {
    const under = unders.get(line);
    if (under != null) out.push({ line, over, under });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** Handicaps signés (types 7 / 8, paramètre vu de l'équipe 1, équipe 2 au signe miroir). */
function handicapsFromEvents(events: RawEvent[]): HandicapLine[] {
  const homeByLine = new Map<number, number>();
  const awayByLine = new Map<number, number>();
  for (const e of events) {
    if (e.blocked === true) continue;
    const cf = asNum(e.cf);
    if (cf == null || cf <= 1.01) continue;
    const line = asNum(e.parameter);
    if (line == null) continue;
    const type = asNum(e.type);
    if (type === 7) homeByLine.set(line, cf);
    else if (type === 8) awayByLine.set(line, cf);
  }
  const out: HandicapLine[] = [];
  for (const [line, home] of homeByLine) {
    const away = awayByLine.get(-line);
    if (away != null) out.push({ line, home, away });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** 1x2 (types 1 / 2 / 3) d'un jeu de groupes. */
function resultFromEvents(events: RawEvent[]): { home: number; draw: number; away: number } | null {
  const home = oddOf(events, 1);
  const draw = oddOf(events, 2);
  const away = oddOf(events, 3);
  return home != null && draw != null && away != null ? { home, draw, away } : null;
}

/**
 * Handicaps signés (famille 2 : type 7 = équipe 1, type 8 = équipe 2, `parameter` = ligne vue
 * depuis l'équipe 1). Le bookmaker cote parfois la même ligne des deux côtés avec des signes
 * opposés : on accepte la ligne jumelle pour retrouver la cote manquante.
 */
function parseHandicaps(game: Rec, flat: GroupEvent[] | null): HandicapLine[] {
  const events = flat
    ? flat.filter((ge) => ge.groupId === 2).map((ge) => ge.event)
    : groupEventsAny(game, 2);
  const homeByLine = new Map<number, number>();
  const awayByLine = new Map<number, number>();
  for (const e of events) {
    if (e.blocked === true) continue;
    const cf = asNum(e.cf);
    if (cf == null || cf <= 1.01) continue;
    const line = asNum(e.parameter);
    if (line == null) continue;
    const type = asNum(e.type);
    if (type === 7) homeByLine.set(line, cf);
    else if (type === 8) awayByLine.set(line, cf);
  }
  const out: HandicapLine[] = [];
  for (const [line, home] of homeByLine) {
    const away = awayByLine.get(-line) ?? awayByLine.get(line);
    if (away == null) continue;
    out.push({ line, home, away });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** Issue à plat : le `groupId` de sa famille accompagné de l'événement brut. */
type GroupEvent = { groupId: number; event: RawEvent };

/**
 * Parseur du flux « à plat » (`topGamesByStat`) : chaque issue porte son `groupId` et son `type`,
 * au lieu d'être regroupée. On ne lit que les familles certaines : 1 (1x2), 8 (double chance),
 * 17 (total de buts, `parameter` = ligne), 2 (handicap signé).
 */
export function parseFlatFeed(payload: unknown): ProviderQuote[] {
  const games = Array.isArray(payload) ? payload : [];
  const out: ProviderQuote[] = [];
  for (const raw of games) {
    const game = asRec(raw);
    if (!game || game.blocked === true) continue;
    if (asNum(asRec(game.sport)?.id) !== 1) continue;
    const o1 = asRec(game.opponent1);
    const o2 = asRec(game.opponent2);
    const homeName = String(o1?.fullNameEng ?? o1?.fullName ?? "");
    const awayName = String(o2?.fullNameEng ?? o2?.fullName ?? "");
    if (!homeName || !awayName) continue;

    const flat = Array.isArray(game.events) ? (game.events as unknown[]) : [];
    const pickOdds = (groupId: number, type: number, line?: number) => {
      for (const rawEvent of flat) {
        const e = asRec(rawEvent);
        if (!e || e.blocked === true) continue;
        if (asNum(e.groupId) !== groupId || asNum(e.type) !== type) continue;
        if (line != null && asNum(e.parameter) !== line) continue;
        const cf = asNum(e.cf);
        if (cf == null || cf <= 1.01) continue;
        return cf;
      }
      return null;
    };

    const oddsHome = pickOdds(1, 1);
    const oddsDraw = pickOdds(1, 2);
    const oddsAway = pickOdds(1, 3);
    if (oddsHome == null || oddsDraw == null || oddsAway == null) continue;

    const totals = new Map<number, { over?: number; under?: number }>();
    for (const rawEvent of flat) {
      const e = asRec(rawEvent);
      if (!e || e.blocked === true) continue;
      if (asNum(e.groupId) !== 17) continue;
      const line = asNum(e.parameter);
      const cf = asNum(e.cf);
      if (line == null || cf == null || cf <= 1.01) continue;
      const entry = totals.get(line) ?? {};
      const type = asNum(e.type);
      if (type === 9) entry.over = cf;
      else if (type === 10) entry.under = cf;
      totals.set(line, entry);
    }
    const totalLines: TotalLine[] = [];
    for (const [line, t] of totals) {
      if (t.over != null && t.under != null)
        totalLines.push({ line, over: t.over, under: t.under });
    }
    totalLines.sort((a, b) => a.line - b.line);

    const dc1X = pickOdds(8, 4);
    const dc12 = pickOdds(8, 5);
    const dcX2 = pickOdds(8, 6);

    const flatEvents: GroupEvent[] = flat.flatMap((rawEvent) => {
      const e = asRec(rawEvent);
      const groupId = asNum(e?.groupId);
      if (!e || groupId == null) return [];
      return [{ groupId, event: e as RawEvent }];
    });
    const eventsOf = (groupId: number) =>
      flatEvents.filter((ge) => ge.groupId === groupId).map((ge) => ge.event);

    out.push({
      isLive: false,
      gameId: asNum(game.id),
      homeKey: teamKey(homeName),
      awayKey: teamKey(awayName),
      homeName,
      awayName,
      league: null,
      startTs: asNum(game.startTs),
      homeScore: null,
      awayScore: null,
      timeSec: null,
      oddsHome,
      oddsDraw,
      oddsAway,
      doubleChance:
        dc1X != null && dc12 != null && dcX2 != null
          ? { "1X": dc1X, "12": dc12, X2: dcX2 }
          : null,
      totals: totalLines,
      teamTotals: {
        home: parseSideTotals(eventsOf(15), 11, 12),
        away: parseSideTotals(eventsOf(62), 13, 14),
      },
      handicaps: parseHandicaps(game, flatEvents),
      blocked: false,
      fetchedAt: Date.now(),
    });
  }
  return out;
}

function explicitMarketSuspensions(game: Rec): {
  groups: number[];
  lines: Array<{ groupId: number; line: number }>;
} {
  const groups = new Set<number>();
  const lines: Array<{ groupId: number; line: number }> = [];
  for (const key of ["eventGroups", "centralBlockEventGroups"]) {
    const rawGroups = Array.isArray(game[key]) ? game[key] as unknown[] : [];
    for (const raw of rawGroups) {
      const group = asRec(raw);
      const id = asNum(group?.groupId);
      if (id == null) continue;
      if (group?.blocked === true) { groups.add(id); continue; }
      const rows = Array.isArray(group?.events) ? group.events as unknown[] : [];
      for (const item of rows.flatMap(row => Array.isArray(row) ? row : [row])) {
        const event = asRec(item);
        if (event?.blocked !== true) continue;
        const line = asNum(event.parameter);
        if ([2, 15, 17, 62].includes(id) && line != null) lines.push({groupId:id,line});
        else groups.add(id);
      }
    }
  }
  return {groups:[...groups], lines};
}

/** Transforme une réponse brute (live ou avant-match) en cotation exploitable. */
export function parseFeed(
  payload: unknown,
  isLive: boolean,
  now = Date.now(),
): ProviderQuote[] {
  const games = Array.isArray(payload) ? payload : [];
  const out: ProviderQuote[] = [];
  for (const raw of games) {
    const game = asRec(raw);
    if (!game || game.blocked === true) continue;
    const sport = asRec(game.sport);
    if (asNum(sport?.id) !== 1) continue; // football uniquement

    const o1 = asRec(game.opponent1);
    const o2 = asRec(game.opponent2);
    const homeName = String(o1?.fullNameEng ?? o1?.fullName ?? "");
    const awayName = String(o2?.fullNameEng ?? o2?.fullName ?? "");
    if (!homeName || !awayName) continue;

    const { groups: blockedGroupIds, lines: blockedLines } = explicitMarketSuspensions(game);
    const lineBlocked = (groupId: number, line: number) => blockedLines.some(b => b.groupId === groupId &&
      (groupId === 2 ? Math.abs(b.line) === Math.abs(line) : b.line === line));
    if (blockedGroupIds.includes(1)) continue;
    const x1 = groupEvents(game, "eventGroups", 1);
    const oddsHome = oddOf(x1, 1);
    const oddsDraw = oddOf(x1, 2);
    const oddsAway = oddOf(x1, 3);
    if (oddsHome == null || oddsDraw == null || oddsAway == null) continue;

    const dcEvents = groupEvents(game, "eventGroups", 8);
    const dc1X = oddOf(dcEvents, 4);
    const dc12 = oddOf(dcEvents, 5);
    const dcX2 = oddOf(dcEvents, 6);

    const scores = asRec(game.scores);
    const liga = asRec(game.liga);
    const startTs = asNum(game.startTs);

    out.push({
      isLive,
      gameId: asNum(game.id),
      homeKey: teamKey(homeName),
      awayKey: teamKey(awayName),
      homeName,
      awayName,
      league: liga ? String(liga.name ?? liga.nameEng ?? "") || null : null,
      startTs,
      homeScore: asNum(scores?.scoreOpp1),
      awayScore: asNum(scores?.scoreOpp2),
      timeSec: asNum(asRec(scores?.timer)?.timeSec),
      oddsHome,
      oddsDraw,
      oddsAway,
      doubleChance:
        !blockedGroupIds.includes(8) && dc1X != null && dc12 != null && dcX2 != null
          ? { "1X": dc1X, "12": dc12, X2: dcX2 }
          : null,
      totals: blockedGroupIds.includes(17) ? [] : parseTotals(game).filter(t => !lineBlocked(17, t.line)),
      teamTotals: {
        home: blockedGroupIds.includes(15) ? [] : parseSideTotals(groupEventsAny(game, 15), 11, 12).filter(t => !lineBlocked(15, t.line)),
        away: blockedGroupIds.includes(62) ? [] : parseSideTotals(groupEventsAny(game, 62), 13, 14).filter(t => !lineBlocked(62, t.line)),
      },
      handicaps: blockedGroupIds.includes(2) ? [] : parseHandicaps(game, null).filter(h => !lineBlocked(2, h.line)),
      blockedGroupIds, blockedLines,
      blocked: x1.some((e) => e.blocked === true),
      fetchedAt: now,
    });
  }
  return out;
}

async function fetchFeed(
  url: string,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<unknown> {
  const res = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      accept: "application/json, text/plain, */*",
      "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      referer: "https://1xbet.com/fr/",
    },
  });
  if (!res.ok) throw new Error(`1xbet feed ${res.status}`);
  // Corps vide : `res.json()` lèverait « Unexpected end of JSON input » (message
  // trompeur constaté en prod sur gameLines). Erreur explicite + JSON.parse sûr.
  const text = await res.text();
  if (!text.trim()) throw new Error(`1xbet feed: corps vide (HTTP ${res.status})`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`1xbet feed: JSON invalide (${text.slice(0, 80)})`);
  }
}

async function refresh(
  cacheKey: string,
  kind: FeedKind,
  isLive: boolean,
  ttl: number,
  force: boolean,
): Promise<void> {
  if (!isOddsProviderEnabled()) return;
  const c = cacheFor(cacheKey);
  const wait = c.lastError
    ? Math.min(30_000 * 2 ** Math.min((c.fails ?? 1) - 1, 4), 300_000)
    : c.quotes.length > 0
      ? ttl
      : EMPTY_CACHE_RETRY_MS;
  if (!force && Date.now() - c.at < wait) return;
  if (c.inFlight) return c.inFlight;
  c.inFlight = (async () => {
    try {
      const wide = feedCount();
      try {
        const payload = await fetchFeed(
          feedUrl(kind, wide),
          wide > MIN_COUNT ? FETCH_TIMEOUT_WIDE_MS : FETCH_TIMEOUT_MS,
        );
        c.quotes = parseFeed(payload, isLive);
        c.count = wide;
        c.countError = null;
      } catch (wideErr) {
        if (wide <= MIN_COUNT) throw wideErr;
        // Repli silencieux : la couverture standard reste servie, l'élargissement réessaiera
        // au prochain cycle (pas de martèlement).
        c.quotes = parseFeed(
          await fetchFeed(feedUrl(kind, MIN_COUNT), FETCH_TIMEOUT_MS),
          isLive,
        );
        c.count = MIN_COUNT;
        c.countError = `${wide}: ${wideErr instanceof Error ? wideErr.message : String(wideErr)}`;
      }
      c.lastError = null;
      c.fails = 0;
    } catch (err) {
      c.lastError = err instanceof Error ? err.message : String(err);
      c.fails = (c.fails ?? 0) + 1;
    } finally {
      c.at = Date.now();
      c.inFlight = null;
      oddsMutationVersion++;
    }
  })();
  return c.inFlight;
}

/** Rafraîchit le flux complémentaire d'avant-match (même TTL que le flux line). */
async function refreshLineExtra(force = false): Promise<void> {
  if (!isOddsProviderEnabled()) return;
  const c = cacheFor(lineExtraKey);
  const wait = c.lastError
    ? Math.min(60_000 * 2 ** Math.min((c.fails ?? 1) - 1, 4), 600_000)
    : c.quotes.length > 0
      ? LINE_TTL_MS
      : EMPTY_CACHE_RETRY_MS;
  if (!force && Date.now() - c.at < wait) return;
  if (c.inFlight) return c.inFlight;
  c.inFlight = (async () => {
    try {
      c.quotes = parseFlatFeed(
        await fetchFeed(LINE_EXTRA_URL, FETCH_TIMEOUT_WIDE_MS),
      );
      c.count = 0;
      c.lastError = null;
      c.fails = 0;
    } catch (err) {
      c.lastError = err instanceof Error ? err.message : String(err);
      c.fails = (c.fails ?? 0) + 1;
    } finally {
      c.at = Date.now();
      c.inFlight = null;
      oddsMutationVersion++;
    }
  })();
  return c.inFlight;
}

/** Rafraîchit les deux flux (chacun selon son propre TTL). Ne lève jamais. */
export async function refreshOddsProvider(force = false): Promise<void> {
  await Promise.all([
    refresh(liveKey, "live", true, LIVE_TTL_MS, force),
    refresh(lineKey, "line", false, LINE_TTL_MS, force),
    refreshLineExtra(force),
  ]);
  // Catalogue complet des matchs live ouverts : quelques appels seulement, jamais bloquants
  // pour le pricage (en cas d'échec le modèle interne reprend la main).
  await refreshGameMarkets(cacheFor(liveKey).quotes, force);
  // Lignes complètes du book (échelle des totaux, handicaps, totaux par équipe) : préchauffage
  // en arrière-plan uniquement, jamais attendu par la requête en cours.
  warmGameLines(
    [...cacheFor(liveKey).quotes, ...cacheFor(lineKey).quotes, ...cacheFor(lineExtraKey).quotes],
    force,
  );
}

/** Attend brièvement le flux avant de publier une cote, sans bloquer indéfiniment. */
export async function refreshOddsProviderForRead(): Promise<void> {
  const task = refreshOddsProvider().catch(() => undefined);
  try { waitUntil(task); } catch { /* hors Vercel (tests/dev) */ }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([task, new Promise<void>((resolve) => { timer = setTimeout(resolve, 4_000); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function oddsProviderStats() {
  const live = cacheFor(liveKey);
  const line = cacheFor(lineKey);
  const games = gameCache();
  let gamesFresh = 0;
  let exactScoreGames = 0;
  const nowMs = Date.now();
  for (const entry of games.values()) {
    if (entry.quote && entry.quote.exactScore.length > 0) exactScoreGames++;
    if (
      entry.quote &&
      !entry.quote.preMatch &&
      nowMs - entry.at <= GAME_TTL_MS * 4
    )
      gamesFresh++;
  }
  return {
    gameMarkets: {
      tracked: games.size,
      fresh: gamesFresh,
      exactScoreGames,
    },
    gameLines: (() => {
      const lines = gameLinesCache();
      let withTotals = 0;
      let withHandicaps = 0;
      let withTeamTotals = 0;
      let withSubGames = 0;
      // Familles de sous-jeux réellement cotées (diagnostic : corners, cartons, fautes…).
      const families: Record<string, number> = {};
      for (const entry of lines.values()) {
        const q = entry.quote;
        if (!q) continue;
        if (q.totals.length > 0) withTotals++;
        if (q.handicaps.length > 0) withHandicaps++;
        if (q.teamTotals.home.length > 0 || q.teamTotals.away.length > 0) withTeamTotals++;
        if ((q.subGames?.length ?? 0) > 0) withSubGames++;
        for (const sg of q.subGames ?? []) {
          families[sg.kind] = (families[sg.kind] ?? 0) + 1;
        }
      }
      const lastError =
        [...lines.values()].reverse().find((e) => e.lastError)?.lastError ?? null;
      return {
        tracked: lines.size,
        withTotals,
        withHandicaps,
        withTeamTotals,
        withSubGames,
        families,
        lastError,
      };
    })(),
    enabled: isOddsProviderEnabled(),
    live: {
      quotes: live.quotes.length,
      count: live.count,
      countError: live.countError,
      ageMs: live.at ? Date.now() - live.at : null,
      lastError: live.lastError,
    },
    line: {
      quotes: line.quotes.length + cacheFor(lineExtraKey).quotes.length,
      // Couverture des familles ajoutées aux marchés réels (totaux par équipe, handicap).
      families: (() => {
        const all = line.quotes.concat(cacheFor(lineExtraKey).quotes);
        return {
          quotes: all.length,
          withTotals: all.filter((q) => q.totals.length > 0).length,
          withTeamTotals: all.filter(
            (q) => q.teamTotals.home.length > 0 || q.teamTotals.away.length > 0,
          ).length,
          withHandicaps: all.filter((q) => q.handicaps.length > 0).length,
        };
      })(),
      count: line.count,
      countError: line.countError,
      ageMs: line.at ? Date.now() - line.at : null,
      lastError: line.lastError,
      extra: {
        quotes: cacheFor(lineExtraKey).quotes.length,
        lastError: cacheFor(lineExtraKey).lastError,
        sample: cacheFor(lineExtraKey)
          .quotes.slice(0, 5)
          .map((q) => `${q.homeKey}|${q.awayKey}`),
      },
    },
  };
}

/**
 * Mesure de couverture : combien de matchs réels reçoivent réellement une cote du bookmaker.
 * Sert de voyant (health) et de garde-fou quand on élargit la page demandée au flux.
 */
export type CoverageRow = {
  homeTeam: string;
  awayTeam: string;
  status: string;
  homeScore?: number | null;
  awayScore?: number | null;
  startsAt?: Date | string | null;
};

export function oddsCoverage(rows: CoverageRow[]) {
  let live = 0;
  let preMatch = 0;
  const uncoveredSample: string[] = [];
  for (const r of rows) {
    const isLive = r.status === "live";
    const coveredRow = isLive
      ? Boolean(
          getLiveQuote(r.homeTeam, r.awayTeam, r.homeScore, r.awayScore),
        )
      : Boolean(getPreMatchQuote(r.homeTeam, r.awayTeam, r.startsAt));
    if (coveredRow) {
      if (isLive) live++;
      else preMatch++;
    } else if (uncoveredSample.length < 5) {
      // Diagnostic « monter la couverture » : premières affiches non cotées par le
      // book — à rapprocher de la normalisation d'équipes (teamKey/tokensMatch).
      uncoveredSample.push(`${r.homeTeam} – ${r.awayTeam}`);
    }
  }
  const covered = live + preMatch;
  return {
    total: rows.length,
    covered,
    live,
    preMatch,
    uncovered: rows.length - covered,
    uncoveredSample,
    pct: rows.length ? Math.round((covered / rows.length) * 100) : null,
  };
}

/* ---------------------------------------------------------------------------------------- *
 * Catalogue complet d'un match (`gameEvents`)
 *
 * Le flux de liste ne porte que quelques familles de marchés. Une fois le match identifié, son
 * `id` (gameId) donne accès au catalogue complet du bookmaker pour **cette** rencontre.
 * On interroge la famille « Goals » (`marketType=6`) : c'est là que le bookmaker publie le
 * **score exact** (groupe 136, type 731, `eventParams.params` = [buts domicile, buts extérieur]).
 * Les autres familles du catalogue ne sont pas mappées : on n'attribue une cote à un marché que
 * si son identifiant est certain.
 *
 * Coût maîtrisé : uniquement les matchs live dont le marché est ouvert, cache court par gameId,
 * concurrence limitée et repli silencieux (le modèle reprend la main si l'appel échoue).
 * ---------------------------------------------------------------------------------------- */

const GAME_URL = "https://1xbet.com/service-api/main-live-feed/v3/gameEvents";
const GAME_TTL_MS = 15_000;
const GAME_TIMEOUT_MS = 2_500;
const GAME_MAX_PER_CYCLE = 8;
const GAME_PREMATCH_TTL_MS = 300_000;
const GAME_PREMATCH_MAX = 8;
/** On ne précharge l'avant-match que pour les rencontres proches (36 h). */
const GAME_PREMATCH_HORIZON_MS = 36 * 3600_000;
const GAME_CONCURRENCY = 4;
const GAME_CACHE_MAX = 200;

export type ExactScoreLine = { home: number; away: number; odds: number };

/** Paire d'issues exclusives cotées par le book (« … – Oui » / « … – Non »). */
export type TwoWayOdds = { yes: number; no: number };

export type GameMarketQuote = {
  gameId: number;
  at: number;
  /** `true` pour un match à venir (cotes stables, cache long). */
  preMatch: boolean;
  exactScore: ExactScoreLine[];
  /** Cote « score exact : autre score » (type 3786 du groupe 136), si publiée. */
  otherScoreOdds: number | null;
};

type GameCacheEntry = {
  at: number;
  quote: GameMarketQuote | null;
  inFlight: Promise<void> | null;
  lastError: string | null;
};

const GAME_CACHE_KEY = "__pulse1xbetGameMarkets";

/* ---------------------------------------------------------------------------------------- *
 * Catalogue complet des lignes d'un match (`marketType=1`)
 *
 * `marketType=6` ne porte que la famille « Goals ». Le reste des lignes cotées par le book
 * (échelle des totaux 0.5 → 5.5, handicaps signés −1.5 → +1.5, totaux par équipe) vit dans la
 * famille principale. Le sous-jeu principal (`subGamesForMainGame` dont l'`id` est le gameId)
 * est le seul retenu : les sous-jeux mi-temps réutilisent les mêmes `groupId` avec un autre sens.
 *
 * Le flux est volumineux : rafraîchissement en arrière-plan, TTL longs, peu de matchs par cycle,
 * et repli silencieux sur les flux de liste quand il n'est pas encore chaud.
 * ---------------------------------------------------------------------------------------- */

const GAME_LINES_URL =
  process.env.ODDS_GAME_LINES_URL?.trim() ||
  "https://1xbet.com/service-api/main-line-feed/v3/gameEvents";
const GAME_LINES_LIVE_TTL_MS = 60_000;
const GAME_LINES_PREMATCH_TTL_MS = 300_000;
const GAME_LINES_TIMEOUT_MS = 9_000;
const GAME_LINES_LIVE_MAX = 2;
const GAME_LINES_PREMATCH_MAX = 2;
const GAME_LINES_CACHE_MAX = 60;
/** Délai minimal entre deux tentatives quand le flux n'a encore rien renvoyé. */
const EMPTY_CACHE_RETRY_MS = 3_000;

/** Familles publiées par le book pour un sous-jeu (mi-temps, corners, cartons, tirs…). */
export type SubGameKind =
  | "h1"
  | "h2"
  | "corners"
  | "cards"
  | "shots"
  | "shots_total"
  | "fouls"
  | "offsides"
  | "exact_score"
  | "other";

export type SubGameLines = {
  /** Nom exact publié par le bookmaker, en français (« 2ème mi-temps », « Corners »…). */
  name: string;
  kind: SubGameKind;
  /** 1x2 du sous-jeu (type 1 / 2 / 3). */
  result: { home: number; draw: number; away: number } | null;
  totals: TotalLine[];
  handicaps: HandicapLine[];
};

export type GameLinesQuote = {
  gameId: number;
  at: number;
  preMatch: boolean;
  totals: TotalLine[];
  handicaps: HandicapLine[];
  teamTotals: { home: TotalLine[]; away: TotalLine[] };
  exactScore: ExactScoreLine[];
  otherScoreOdds: number | null;
  /** Sous-jeux (périodes et familles annexes), nommés par le book. */
  subGames: SubGameLines[];
  /** « Les deux équipes vont marquer » (groupe 19 : type 180 = Oui, 181 = Non). */
  btts: { yes: number; no: number } | null;
  /** « 1X2 + Chaque équipe va marquer » (groupe 11212), une paire Oui/Non par issue. */
  resultBtts: {
    home: TwoWayOdds | null;
    draw: TwoWayOdds | null;
    away: TwoWayOdds | null;
  };
  /** « Double chance + Les deux équipes vont marquer » (groupe 11412). */
  dcBtts: {
    "1X": TwoWayOdds | null;
    "12": TwoWayOdds | null;
    "X2": TwoWayOdds | null;
  };
};

type GameLinesEntry = {
  at: number;
  quote: GameLinesQuote | null;
  inFlight: Promise<void> | null;
  lastError: string | null;
  /** Nombre consécutif d'échecs — pilote le backoff de re-tentative. */
  fails?: number;
  /** Le catalogue live est rattaché au score du flux au moment de sa demande. */
  liveContext?: { home: string; away: string; homeScore: number; awayScore: number } | null;
};

const GAME_LINES_CACHE_KEY = "__pulse1xbetGameLines";

function gameLinesCache(): Map<number, GameLinesEntry> {
  const g = globalThis as unknown as Record<
    string,
    Map<number, GameLinesEntry> | undefined
  >;
  if (!g[GAME_LINES_CACHE_KEY]) g[GAME_LINES_CACHE_KEY] = new Map();
  return g[GAME_LINES_CACHE_KEY]!;
}

/**
 * Le flux `gameEvents` répond selon la famille : objet simple pour `marketType=6`, tableau
 * d'un seul élément pour `marketType=1`. On normalise avant lecture.
 */
function gamePayloadRecord(payload: unknown): Rec | null {
  if (Array.isArray(payload)) return asRec(payload[0]);
  return asRec(payload);
}

/** Sélectionne le sous-jeu du match principal (jamais une mi-temps, jamais une période). */
function mainSubGame(payload: unknown, gameId: number): Rec | null {
  const rec = gamePayloadRecord(payload);
  const subs = Array.isArray(rec?.subGamesForMainGame)
    ? (rec!.subGamesForMainGame as unknown[])
    : [];
  const candidates = subs.map(asRec).filter((x): x is Rec => x != null);
  if (candidates.length === 0) return null;
  const exact = candidates.find(
    (sg) => asNum(sg.id) === gameId || asNum(sg.mainGameId) === gameId,
  );
  if (exact) return exact;
  if (candidates.length === 1) return candidates[0];
  // Repli : le sous-jeu du temps réglementaire est le plus riche en familles de marchés
  // (les périodes n'en publient qu'une poignée). On refuse l'ambiguïté si le plus riche
  // n'est pas nettement au-dessus des autres.
  const sizes = candidates
    .map((sg) => (Array.isArray(sg.eventGroups) ? (sg.eventGroups as unknown[]).length : 0))
    .sort((a, b) => b - a);
  if (sizes.length >= 2 && sizes[0] >= Math.max(6, sizes[1] * 2)) {
    const richest = candidates.find(
      (sg) => (Array.isArray(sg.eventGroups) ? (sg.eventGroups as unknown[]).length : 0) === sizes[0],
    );
    return richest ?? null;
  }
  return null;
}

/** Diagnostic compact quand le catalogue ne peut pas être identifié (voyant health). */
function describeGamePayload(payload: unknown, gameId: number): string {
  const rec = gamePayloadRecord(payload);
  const subs = Array.isArray(rec?.subGamesForMainGame)
    ? (rec!.subGamesForMainGame as unknown[])
    : null;
  const keys = rec ? Object.keys(rec).slice(0, 8).join(",") : "no-record";
  const ids = subs
    ? subs.map((sg) => String(asNum(asRec(sg)?.id) ?? "?")).join("|")
    : "none";
  const shape = Array.isArray(payload) ? `array(${payload.length})` : typeof payload;
  const top = Array.isArray(rec?.eventGroups) ? (rec!.eventGroups as unknown[]).length : 0;
  return `groupes introuvables (gameId=${gameId}; shape=${shape}; keys=${keys}; top=${top}; subs=${subs?.length ?? 0}; ids=${ids})`;
}

/**
 * Noms constatés à exclure avant toute autre règle : sous-jeux d'un autre type
 * (statistiques, combinés, joueurs, événements divers) sans marché réglable.
 */
const EXCLUDED_SUB_GAME_NAMES = [
  "statistique",
  "résultats",
  "resultats",
  "combiné",
  "combine",
  "duel de joueurs",
  "remplacement",
  "médicale",
  "medicale",
  "var",
  "première chose",
  "premiere chose",
] as const;

/** Classification d'un sous-jeu à partir du nom publié par le book (jamais d'identifiant deviné). */
function classifySubGame(name: string): SubGameKind {
  const n = name.toLowerCase();
  if (EXCLUDED_SUB_GAME_NAMES.some((w) => n.includes(w))) return "other";
  if (n.includes("corner")) return "corners";
  // « Cartons jaunes » uniquement : le sous-jeu « Cartons » mélange jaunes et rouges et ne
  // peut pas être réglé avec la seule statistique de cartons jaunes.
  if (/cartons? jaunes?/.test(n) || n.includes("yellow")) return "cards";
  if (n.includes("carton") || n.includes("card")) return "other";
  if (n.includes("cadr") || n.includes("on target")) return "shots";
  if (n.includes("tir") || n.includes("shot")) return "shots_total";
  if (n.includes("faute") || n.includes("foul")) return "fouls";
  if (n.includes("hors-jeu") || n.includes("offsid")) return "offsides";
  if (n.includes("score") || n.includes("compte")) return "exact_score";
  if (n.includes("2ème") || n.includes("2eme") || n.includes("2e mi") || n.includes("deuxième"))
    return "h2";
  if (n.includes("1ère") || n.includes("1ere") || n.includes("1re") || n.includes("première"))
    return "h1";
  return "other";
}

/**
 * Familles vérifiées sur le flux du book (nom français ↔ `gameTypeId` observés ensemble sur le
 * même sous-jeu, match 773342392). Sert uniquement de repli quand le nom n'est pas publié :
 * on ne devine jamais une famille, on réutilise la paire constatée.
 */
const SUB_GAME_TYPE_IDS: Record<number, Exclude<SubGameKind, "h1" | "h2" | "exact_score" | "other">> =
  {
    2: "corners",
    8: "cards", // « Cartons jaunes » uniquement
    12: "shots", // « Tirs Cadrés »
    13: "offsides", // « Hors-jeu »
    14: "fouls", // « Fautes »
    95: "shots_total", // « Tirs vers le but »
  };

/** Nom français d'un sous-jeu (le book le publie dans un des champs suivants). */
function subGameNameOf(sg: Rec): string {
  for (const candidate of [sg.subGameName, sg.name, sg.gameTypeName, sg.periodName]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return "";
}

/** Groupes du temps réglementaire : ceux du jeu principal, sinon ceux du sous-jeu identifié. */
function mainGameGroups(payload: unknown, gameId: number): unknown[] | null {
  const rec = gamePayloadRecord(payload);
  if (!rec) return null;
  const topLevel = Array.isArray(rec.eventGroups) ? (rec.eventGroups as unknown[]) : [];
  const hasFamilies = (groups: unknown[]) =>
    groups.some((raw) => {
      const g = asRec(raw);
      const id = asNum(g?.groupId);
      return id === 17 || id === 136;
    });
  // Réponse de `marketType=1` : le jeu principal expose ses groupes à la racine, et
  // `subGamesForMainGame` liste les périodes (mi-temps, corners, joueurs…) avec des `id` distincts.
  if (topLevel.length > 0 && hasFamilies(topLevel)) return topLevel;
  const sub = mainSubGame(rec, gameId);
  const subGroups = Array.isArray(sub?.eventGroups) ? (sub!.eventGroups as unknown[]) : [];
  if (subGroups.length > 0) return subGroups;
  return topLevel.length > 0 ? topLevel : null;
}

/** Transforme le catalogue complet d'un match en lignes exploitables (familles 17, 2, 15, 62, 136). */
export function parseGameLines(
  payload: unknown,
  gameId: number,
  now = Date.now(),
  preMatch = false,
): GameLinesQuote | null {
  const record = gamePayloadRecord(payload);
  const responseId = asNum(record?.id);
  if (record?.blocked === true || (responseId != null && responseId !== gameId)) return null;
  const groupsFound = mainGameGroups(payload, gameId);
  if (!groupsFound) return null;
  const groups = groupsFound;
  const subGames: SubGameLines[] = [];
  {
    const rec = gamePayloadRecord(payload);
    const subs = Array.isArray(rec?.subGamesForMainGame)
      ? (rec!.subGamesForMainGame as unknown[])
      : [];
    for (const rawSub of subs) {
      const sg = asRec(rawSub);
      if (!sg || sg.blocked === true) continue;
      const name = subGameNameOf(sg);
      // Replis structurels (aucun nom publié) : `gameTypeId` constaté, ou `period: 2` sans
      // `gameTypeId` — c'est alors la seconde mi-temps du jeu principal, nommée par nous.
      let kind: SubGameKind | null = name ? classifySubGame(name) : null;
      if (!kind) {
        const typeId = asNum(sg.gameTypeId);
        const period = asNum(sg.period);
        if (typeId != null && SUB_GAME_TYPE_IDS[typeId]) kind = SUB_GAME_TYPE_IDS[typeId];
        else if (period === 2 && typeId == null) kind = "h2";
        else if (period === 1 && typeId == null) kind = "h1";
      }
      if (!kind) continue;
      // Noms français constatés dans le flux du book pour chaque famille.
      const FALLBACK_NAMES: Record<string, string> = {
        h1: "1ère mi-temps",
        h2: "2ème mi-temps",
        corners: "Corners",
        cards: "Cartons jaunes",
        shots: "Tirs cadrés",
        shots_total: "Tirs vers le but",
        fouls: "Fautes",
        offsides: "Hors-jeu",
      };
      const displayName = name || FALLBACK_NAMES[kind] || "";
      const subGroups = Array.isArray(sg.eventGroups) ? (sg.eventGroups as unknown[]) : [];
      if (subGroups.length === 0) continue;
      const totals = totalsFromEvents(eventsInGroups(subGroups, 17));
      const handicaps = handicapsFromEvents(eventsInGroups(subGroups, 2));
      const result = resultFromEvents(eventsInGroups(subGroups, 1));
      if (totals.length === 0 && handicaps.length === 0 && !result) continue;
      // Une seule citation par famille : le sous-jeu « match entier » (period absent) prime
      // sur ses variantes mi-temps, sinon on garderait des doublons de clés de marché.
      const period = asNum(sg.period);
      const existingIdx = subGames.findIndex((x) => x.kind === kind);
      if (period == null) {
        if (existingIdx >= 0) subGames.splice(existingIdx, 1);
      } else if (existingIdx >= 0) {
        continue;
      }
      subGames.push({ name: displayName, kind, result, totals, handicaps });
    }
  }
  const eventsOf = (groupId: number): RawEvent[] => {
    for (const raw of groups) {
      const g = asRec(raw);
      if (!g || asNum(g.groupId) !== groupId) continue;
      const events = Array.isArray(g.events) ? (g.events as unknown[]) : [];
      const parsed = events.flatMap((pair) =>
        Array.isArray(pair) ? pair.map((e) => (asRec(e) ?? {}) as RawEvent) : [],
      );
      return g.blocked === true ? (parsed.length ? parsed.map((e) => ({ ...e, blocked: true })) : [{ blocked: true }]) : parsed;
    }
    return [];
  };

  const totals = totalsFromEvents(eventsOf(17));
  const handicaps = handicapsFromEvents(eventsOf(2));

  // Groupe 19 : « Les deux équipes vont marquer » (180 = Oui, 181 = Non). Les types
  // 11273 / 11274 du même groupe portent une autre question (paramétrée) : ignorés.
  const oddOfType = (events: RawEvent[], type: number): number | null => {
    for (const e of events) {
      if (e.blocked === true) continue;
      if (asNum(e.type) !== type) continue;
      const cf = asNum(e.cf);
      return cf != null && cf > 1.01 ? cf : null;
    }
    return null;
  };
  const bttsEvents = eventsOf(19);
  const bttsYes = oddOfType(bttsEvents, 180);
  const bttsNo = oddOfType(bttsEvents, 181);
  const btts = bttsYes != null && bttsNo != null ? { yes: bttsYes, no: bttsNo } : null;

  // Combinés « … et les deux équipes vont marquer » : le book cote chaque combinaison en
  // deux issues exclusives (Oui = la combinaison se réalise, Non = sa négation), ce que les
  // cotes confirment (1/y + 1/n ≈ 1,05–1,10). Types relevés dans le dictionnaire officiel :
  // groupe 11212 (1X2 + BTTS) → V1 15770/15773, X 15772/15775, V2 15771/15774 ;
  // groupe 11412 (double chance + BTTS) → 12 16258/16261, 1X 16259/16262, 2X 16260/16263.
  // Les variantes paramétrées « () ou plus » (15776–15778, 16264–16269) ne sont pas reprises :
  // leur ligne par défaut (2 buts par équipe) n'est pas publiée dans le flux.
  const twoWay = (groupId: number, yesType: number, noType: number): TwoWayOdds | null => {
    const events = eventsOf(groupId);
    const yes = oddOfType(events, yesType);
    const no = oddOfType(events, noType);
    return yes != null && no != null ? { yes, no } : null;
  };
  const resultBtts = {
    home: twoWay(11212, 15770, 15773),
    draw: twoWay(11212, 15772, 15775),
    away: twoWay(11212, 15771, 15774),
  };
  const dcBtts = {
    "1X": twoWay(11412, 16259, 16262),
    "12": twoWay(11412, 16258, 16261),
    "X2": twoWay(11412, 16260, 16263),
  };

  const exactScore: ExactScoreLine[] = [];
  let otherScoreOdds: number | null = null;
  for (const e of eventsOf(136)) {
    if (e.blocked === true) continue;
    const cf = asNum(e.cf);
    if (cf == null || cf <= 1.01) continue;
    const type = asNum(e.type);
    if (type === 3786) {
      otherScoreOdds = cf;
      continue;
    }
    if (type !== 731) continue;
    const params = asRec(e.eventParams)?.params;
    if (!Array.isArray(params) || params.length < 2) continue;
    const home = asNum(params[0]);
    const away = asNum(params[1]);
    if (home == null || away == null) continue;
    exactScore.push({ home, away, odds: cf });
  }

  return {
    gameId,
    at: now,
    preMatch,
    totals,
    handicaps,
    teamTotals: {
      home: parseSideTotals(eventsOf(15), 11, 12),
      away: parseSideTotals(eventsOf(62), 13, 14),
    },
    exactScore,
    otherScoreOdds,
    subGames,
    btts,
    resultBtts,
    dcBtts,
  };
}

async function loadGameLines(
  cache: Map<number, GameLinesEntry>,
  gameId: number,
  preMatch: boolean,
): Promise<void> {
  let entry = cache.get(gameId);
  if (!entry) {
    entry = { at: 0, quote: null, inFlight: null, lastError: null };
    cache.set(gameId, entry);
  }
  if (entry.inFlight) return entry.inFlight;
  // Limite le trafic pendant une panne, sans maintenir une fiche live vide
  // pendant cinq minutes après le retour du fournisseur.
  if (entry.lastError) {
    const cooldownMs = preMatch
      ? Math.min(30_000 * 2 ** Math.min((entry.fails ?? 1) - 1, 5), 300_000)
      : Math.min(20_000 * 2 ** Math.min((entry.fails ?? 1) - 1, 2), 60_000);
    if (Date.now() - entry.at < cooldownMs) return;
  }
  entry.inFlight = (async () => {
    try {
      const buildUrl = (base: string) =>
        `${base}?cfView=3&countEvents=250&fcountry=25&gameId=${gameId}` +
        `&gr=285&grMode=4&lng=fr&marketType=1&ref=1&supportedSpecialType=1`;
      // Résiduel (4) : `main-line-feed` renvoie parfois un corps vide (HTTP 204) → backoff
      // et `rich=null` (repli modèle non reproductible, ex. Kairat). Repli immédiat sur
      // `main-live-feed` (même parser) quand la ligne principale est vide ou illisible.
      // Ne jamais réutiliser les lignes live après un changement de score ou une
      // indisponibilité du 1X2 de référence, y compris si la requête finit en retard.
      const reference = preMatch ? null : cacheFor(liveKey).quotes.find((q) =>
        q.gameId === gameId && q.homeScore != null && q.awayScore != null &&
        getLiveQuote(q.homeName, q.awayName, q.homeScore, q.awayScore)?.gameId === gameId,
      );
      const liveContext = reference && reference.homeScore != null && reference.awayScore != null
        ? { home: reference.homeName, away: reference.awayName, homeScore: reference.homeScore, awayScore: reference.awayScore }
        : null;
      if (!preMatch && !liveContext) throw new Error("Citation live de référence indisponible");
      const matchesLiveScore = (data: unknown) => {
        if (!liveContext) return true;
        const scores = asRec(gamePayloadRecord(data)?.scores);
        const home = asNum(scores?.scoreOpp1);
        const away = asNum(scores?.scoreOpp2);
        return (home == null || home === liveContext.homeScore) &&
          (away == null || away === liveContext.awayScore);
      };
      let payload: unknown = null;
      let quote: GameLinesQuote | null = null;
      let primaryError: unknown;
      try {
        payload = await fetchFeed(buildUrl(GAME_LINES_URL), GAME_LINES_TIMEOUT_MS);
        quote = matchesLiveScore(payload) ? parseGameLines(payload, gameId, Date.now(), preMatch) : null;
      } catch (err) {
        primaryError = err;
      }
      if (!quote) {
        try {
          const fb = await fetchFeed(buildUrl(GAME_URL), GAME_LINES_TIMEOUT_MS);
          const fbQuote = matchesLiveScore(fb) ? parseGameLines(fb, gameId, Date.now(), preMatch) : null;
          if (fbQuote) {
            payload = fb;
            quote = fbQuote;
          }
        } catch (err) {
          if (primaryError) throw primaryError;
          throw err;
        }
      }
      if (liveContext && getLiveQuote(liveContext.home, liveContext.away, liveContext.homeScore, liveContext.awayScore)?.gameId !== gameId) {
        throw new Error("Score ou citation live changé pendant le chargement");
      }
      if (quote) {
        entry!.quote = quote;
        entry!.liveContext = liveContext;
      }
      entry!.lastError = quote ? null : describeGamePayload(payload, gameId);
      entry!.fails = quote ? 0 : (entry!.fails ?? 0) + 1;
      oddsMutationVersion++;
    } catch (err) {
      entry!.lastError = err instanceof Error ? err.message : String(err);
      entry!.fails = (entry!.fails ?? 0) + 1;
    } finally {
      entry!.at = Date.now();
      entry!.inFlight = null;
      if (cache.size > GAME_LINES_CACHE_MAX) {
        const cutoff = Date.now() - 15 * 60_000;
        for (const [id, e] of cache) {
          if (!e.inFlight && e.at < cutoff) cache.delete(id);
        }
      }
    }
  })();
  return entry.inFlight;
}

/**
 * Préchauffe le catalogue complet en **arrière-plan** (jamais attendu par une requête) :
 * deux matchs live et deux matchs à venir par cycle, TTL longs. Les cotes déjà cotées par le
 * book sur ces familles remplacent ensuite celles du modèle.
 */
export function warmGameLines(quotes: ProviderQuote[], force = false): void {
  if (!isOddsProviderEnabled()) return;
  const cache = gameLinesCache();
  const now = Date.now();
  const candidates = quotes.filter((q) => q.gameId != null && !q.blocked);

  const pick = (
    list: ProviderQuote[],
    max: number,
    ttl: number,
    preMatch: boolean,
  ) => {
    const seen = new Set<number>();
    const out: Array<{ id: number; preMatch: boolean }> = [];
    for (const q of list) {
      const id = q.gameId as number;
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = cache.get(id);
      if (!force && entry && now - entry.at < ttl) continue;
      out.push({ id, preMatch });
      if (out.length >= max) break;
    }
    return out;
  };

  const live = pick(
    candidates.filter((q) => q.isLive),
    GAME_LINES_LIVE_MAX,
    GAME_LINES_LIVE_TTL_MS,
    false,
  );
  const soon = candidates
    .filter(
      (q) =>
        !q.isLive &&
        q.startTs != null &&
        q.startTs * 1000 > now &&
        q.startTs * 1000 - now < GAME_PREMATCH_HORIZON_MS,
    )
    .sort((a, b) => (a.startTs as number) - (b.startTs as number));
  const pre = pick(soon, GAME_LINES_PREMATCH_MAX, GAME_LINES_PREMATCH_TTL_MS, true);

  const targets = [...live, ...pre];
  if (targets.length === 0) return;
  const task = Promise.all(
    targets.map((t) => loadGameLines(cache, t.id, t.preMatch)),
  ).then(() => undefined);
  // Traité après la réponse via `waitUntil` (Vercel) : le pricage ne dépend jamais de ce flux,
  // mais le rafraîchissement survit bien à la fin de la requête.
  try {
    waitUntil(task);
  } catch {
    void task;
  }
}

/**
 * Garantit les lignes complètes du book pour **une** affiche (fiche match) : une requête au
 * plus toutes les 20 s, budget court, jamais d'échec remonté. Appelée avant la sérialisation
 * de la fiche pour que la première vue soit déjà alignée sur le bookmaker.
 */
export async function ensureGameLinesForMatch(
  homeTeam: string,
  awayTeam: string,
  budgetMs: number,
  context: { status: string; homeScore: number | null; awayScore: number | null; startsAt: Date | string },
): Promise<void> {
  if (!isOddsProviderEnabled()) return;
  const quote = context.status === "live"
    ? context.homeScore == null || context.awayScore == null
      ? null
      : getLiveQuote(homeTeam, awayTeam, context.homeScore, context.awayScore)
    : context.status === "upcoming"
      ? getPreMatchQuote(homeTeam, awayTeam, context.startsAt)
      : null;
  if (!quote) return;
  const gameId = quote.gameId;
  if (gameId == null) return;
  if (getGameLines(gameId)) return;
  const cache = gameLinesCache();
  const entry = cache.get(gameId);
  if (entry && Date.now() - entry.at < 20_000) return;
  const task = loadGameLines(cache, gameId, !quote.isLive);
  // Le téléchargement du catalogue (plusieurs centaines de Ko) survit à la réponse : la fiche
  // suivante est alors complète même si celle-ci a dépassé son budget.
  try {
    waitUntil(task);
  } catch {
    void task;
  }
  await Promise.race([
    task,
    new Promise<void>((resolve) => setTimeout(resolve, budgetMs)),
  ]);
}

/** Lignes du book pour un match (lecture synchrone, cache en mémoire). */
export function getGameLines(gameId: number | null | undefined): GameLinesQuote | null {
  if (gameId == null) return null;
  const entry = gameLinesCache().get(gameId);
  if (!entry?.quote || entry.lastError) return null;
  // Une grille pré-match ne doit jamais être servie comme une grille live.
  if (entry.quote.preMatch && cacheFor(liveKey).quotes.some((q) => q.gameId === gameId)) return null;
  if (!entry.quote.preMatch) {
    const context = entry.liveContext;
    if (!context || getLiveQuote(context.home, context.away, context.homeScore, context.awayScore)?.gameId !== gameId) return null;
  }
  // La date du dernier succès, et non celle de la dernière tentative, fait foi.
  const ttl = entry.quote.preMatch ? GAME_LINES_PREMATCH_TTL_MS * 2 : GAME_LINES_LIVE_TTL_MS;
  const age = Date.now() - entry.quote.at;
  return age >= 0 && age <= ttl ? entry.quote : null;
}



function gameCache(): Map<number, GameCacheEntry> {
  const g = globalThis as unknown as Record<
    string,
    Map<number, GameCacheEntry> | undefined
  >;
  if (!g[GAME_CACHE_KEY]) g[GAME_CACHE_KEY] = new Map();
  return g[GAME_CACHE_KEY]!;
}

/** Transforme une réponse `gameEvents` en cotation exploitable (score exact uniquement). */
export function parseGameEvents(
  payload: unknown,
  gameId: number,
  now = Date.now(),
  preMatch = false,
): GameMarketQuote {
  const rec = gamePayloadRecord(payload);
  const groups = Array.isArray(rec?.eventGroups)
    ? (rec!.eventGroups as unknown[])
    : [];
  const exactScore: ExactScoreLine[] = [];
  let otherScoreOdds: number | null = null;
  for (const rawGroup of groups) {
    const group = asRec(rawGroup);
    if (!group || group.blocked === true || rec?.blocked === true || asNum(group.groupId) !== 136) continue;
    const rows = Array.isArray(group.events) ? (group.events as unknown[]) : [];
    for (const row of rows) {
      const list = Array.isArray(row) ? row : [row];
      for (const rawEvent of list) {
        const e = asRec(rawEvent);
        if (!e || e.blocked === true) continue;
        const type = asNum(e.type);
        const cf = asNum(e.cf);
        if (cf == null || cf <= 1.01) continue;
        // Type 3786 : « tout autre score » (les scores publiés un par un utilisent le type 731).
        if (type === 3786) {
          otherScoreOdds = cf;
          continue;
        }
        if (type !== 731) continue;
        const params = asRec(e.eventParams)?.params;
        if (!Array.isArray(params) || params.length < 2) continue;
        const home = asNum(params[0]);
        const away = asNum(params[1]);
        if (home == null || away == null) continue;
        exactScore.push({ home, away, odds: cf });
      }
    }
  }
  return { gameId, at: now, preMatch, exactScore, otherScoreOdds };
}

async function loadGameMarkets(
  cache: Map<number, GameCacheEntry>,
  gameId: number,
  preMatch = false,
): Promise<void> {
  let entry = cache.get(gameId);
  if (!entry) {
    entry = { at: 0, quote: null, inFlight: null, lastError: null };
    cache.set(gameId, entry);
  }
  if (entry.inFlight) return entry.inFlight;
  entry.inFlight = (async () => {
    try {
      const url =
        `${GAME_URL}?cfView=3&countEvents=250&fcountry=25&gameId=${gameId}` +
        `&gr=285&grMode=4&lng=fr&marketType=6&ref=1&supportedSpecialType=1`;
      entry!.quote = parseGameEvents(
        await fetchFeed(url, GAME_TIMEOUT_MS),
        gameId,
        Date.now(),
        preMatch,
      );
      entry!.lastError = null;
    } catch (err) {
      entry!.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      entry!.at = Date.now();
      entry!.inFlight = null;
      if (cache.size > GAME_CACHE_MAX) {
        const cutoff = Date.now() - 10 * 60_000;
        for (const [id, e] of cache) {
          if (!e.inFlight && e.at < cutoff) cache.delete(id);
        }
      }
    }
  })();
  return entry.inFlight;
}

/**
 * Rafraîchit le catalogue des matchs live dont le marché est **ouvert** (TTL 15 s, 8 matchs max
 * par cycle, 4 appels en parallèle). Ne lève jamais.
 */
export async function refreshGameMarkets(
  quotes: ProviderQuote[],
  force = false,
): Promise<void> {
  if (!isOddsProviderEnabled()) return;
  const cache = gameCache();
  const now = Date.now();

  const pick = (
    list: ProviderQuote[],
    max: number,
    ttl: number,
    preMatch: boolean,
  ): Array<{ id: number; preMatch: boolean }> =>
    list
      .map((q) => q.gameId as number)
      .filter((id, i, arr) => arr.indexOf(id) === i)
      .slice(0, max)
      .filter((id) => {
        const entry = cache.get(id);
        return force || !entry || now - entry.at >= ttl;
      })
      .map((id) => ({ id, preMatch }));

  const liveTargets = pick(
    quotes.filter((q) => q.isLive && q.gameId != null && !q.blocked),
    GAME_MAX_PER_CYCLE,
    GAME_TTL_MS,
    false,
  );
  // Avant-match : les rencontres les plus proches d'abord, sur un horizon de 36 h.
  const soon = quotes
    .filter(
      (q) =>
        !q.isLive &&
        q.gameId != null &&
        !q.blocked &&
        q.startTs != null &&
        q.startTs * 1000 > now &&
        q.startTs * 1000 - now < GAME_PREMATCH_HORIZON_MS,
    )
    .sort((a, b) => (a.startTs as number) - (b.startTs as number));
  const preTargets = pick(soon, GAME_PREMATCH_MAX, GAME_PREMATCH_TTL_MS, true);

  const targets = [...liveTargets, ...preTargets];
  for (let i = 0; i < targets.length; i += GAME_CONCURRENCY) {
    await Promise.all(
      targets
        .slice(i, i + GAME_CONCURRENCY)
        .map((t) => loadGameMarkets(cache, t.id, t.preMatch)),
    );
  }
}

/** Catalogue en cache pour ce gameId (lecture synchrone, 60 s de fraîcheur). */
export function getGameMarkets(
  gameId: number | null | undefined,
): GameMarketQuote | null {
  if (gameId == null || !isOddsProviderEnabled()) return null;
  const entry = gameCache().get(gameId);
  if (!entry?.quote || entry.lastError) return null;
  const maxAge = entry.quote.preMatch ? GAME_PREMATCH_TTL_MS : 60_000;
  if (Date.now() - entry.quote.at > maxAge || Date.now() < entry.quote.at) return null;
  return entry.quote;
}

/** Distance d'édition bornée : sert uniquement aux translittérations (Seville / Sevilla). */
function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

const WOMENS_MARKERS = new Set(["w", "women", "woman", "ladies", "femmes", "feminine", "femenino", "femenina", "feminino"]);

function tokenMatches(a: string, b: string): boolean {
  if (a === b || (WOMENS_MARKERS.has(a) && WOMENS_MARKERS.has(b))) return true;
  // Préfixe partagé (« lyon »/« lyonnais », « paris »/« parisien ») : rapproche les noms
  // dérivés ou tronqués que l'édition seule ne relie pas (couverture book ~29 % → plus).
  if (a.length >= 4 && b.length >= 4 && (b.startsWith(a) || a.startsWith(b))) return true;
  if (a.length >= 5 && b.length >= 5) return editDistanceAtMostOne(a, b);
  return false;
}

function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const at = a.split(" ");
  const bt = b.split(" ");
  // Fuzzy subset matching must not merge a senior team with a women's,
  // reserve or age-restricted side, nor discard a meaningful numeric name.
  const qualifiers = (tokens: string[]) => {
    const result = new Set<string>();
    for (const t of tokens) {
      if (WOMENS_MARKERS.has(t)) result.add("women");
      if (["b", "ii", "iii", "reserve", "reserves"].includes(t)) result.add(`reserve:${t}`);
      if (/^u\d{1,2}$/.test(t)) result.add(`age:${t}`);
      if (/^\d+$/.test(t)) result.add(`number:${t}`);
    }
    return [...result].sort().join("|");
  };
  if (qualifiers(at) !== qualifiers(bt)) return false;
  // Sous-ensemble strict (« real betis » ⊂ « real betis balompie »)…
  const subset = (small: string[], big: string[]) =>
    small.length > 0 && small.every((t) => big.some((x) => tokenMatches(t, x)));
  if (subset(at, bt) || subset(bt, at)) return true;
  // …ou même nombre de mots avec une seule translittération près.
  return at.length === bt.length && at.every((t, i) => tokenMatches(t, bt[i]));
}

function findQuote(
  quotes: ProviderQuote[],
  home: string,
  away: string,
  opts: {
    homeScore?: number | null;
    awayScore?: number | null;
    startsAt?: number | null;
  },
): ProviderQuote | null {
  const hk = teamKey(home);
  const ak = teamKey(away);
  if (!hk || !ak) return null;

  const candidates = quotes.filter(
    (q) => tokensMatch(hk, q.homeKey) && tokensMatch(ak, q.awayKey),
  );
  if (!candidates.length) return null;

  const scored = candidates
    .map((q) => {
      let score = 0;
      if (opts.homeScore != null && q.homeScore != null) {
        if (q.homeScore !== opts.homeScore) score -= 100;
        else score += 5;
      }
      if (opts.awayScore != null && q.awayScore != null) {
        if (q.awayScore !== opts.awayScore) score -= 100;
        else score += 5;
      }
      if (opts.startsAt != null && q.startTs != null) {
        const delta = Math.abs(q.startTs - opts.startsAt / 1000);
        score += delta <= START_TS_TOLERANCE_SEC ? 10 : -50;
      }
      return { q, score };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  // Do not price a match against an arbitrary fixture when two candidates are
  // equally plausible (for example simultaneous fixtures with similar names).
  if (best && scored[1]?.score === best.score) return null;
  return best && best.score > 0 ? best.q : null;
}

/** Cote live du bookmaker pour ce match (score contrôlé), ou `null`. */
export function getLiveQuote(
  home: string,
  away: string,
  homeScore: number | null | undefined,
  awayScore: number | null | undefined,
): ProviderQuote | null {
  if (!isOddsProviderEnabled()) return null;
  // Do not match a live price to a guessed or malformed local match score.
  if (homeScore == null || awayScore == null ||
      !Number.isSafeInteger(homeScore) || !Number.isSafeInteger(awayScore) ||
      homeScore < 0 || awayScore < 0) return null;
  const c = cacheFor(liveKey);
  if (!c.quotes.length || c.lastError) return null;
  const q = findQuote(c.quotes, home, away, { homeScore, awayScore });
  // `c.at` est l'heure de la dernière tentative, y compris en cas d'échec.
  // Seule la date de la citation elle-même permet de juger sa fraîcheur.
  if (!q || q.blocked || !Number.isFinite(q.fetchedAt)) return null;
  const age = Date.now() - q.fetchedAt;
  if (age < 0 || age > 30_000) return null;
  if (q.homeScore !== homeScore || q.awayScore !== awayScore) return null;
  return q;
}

/** Cote avant-match du bookmaker pour ce match (heure de coup d'envoi contrôlée), ou `null`. */
export function getPreMatchQuote(
  home: string,
  away: string,
  startsAt: Date | string | null | undefined,
): ProviderQuote | null {
  if (!isOddsProviderEnabled()) return null;
  const ms =
    startsAt == null
      ? null
      : typeof startsAt === "string"
        ? Date.parse(startsAt)
        : startsAt.getTime();
  const opts = {
    startsAt: Number.isFinite(ms as number) ? (ms as number) : null,
  };
  const now = Date.now();
  // Flux principal puis flux complémentaire : le premier qui reconnaît le match gagne.
  for (const key of [lineKey, lineExtraKey]) {
    const c = cacheFor(key);
    if (!c.quotes.length || c.lastError || now - c.at > 3_600_000) continue;
    const quote = findQuote(c.quotes, home, away, opts);
    if (!quote || quote.blocked) continue;
    if (Number.isFinite(quote.fetchedAt)) {
      const age = now - quote.fetchedAt;
      if (age < 0 || age > 3_600_000) continue;
    }
    return quote;
  }
  return null;
}

/**
 * Couverture book d'une affiche, même sans quote exploitable :
 * - `covered`   : une citation existe dans l'un des trois caches (live, ligne, ligne extra) ;
 * - `uncovered` : les flux ont chargé au moins une fois sans cette affiche (hors book) ;
 * - `unknown`   : isolate frais ou flux en erreur — on ne peut rien conclure.
 * `unknown` pilote le repli prudentiel : sur un match tracé (`externalId`), les marchés
 * d'état sont masqués tant que le book n'a pas prouvé son avis, plutôt que d'afficher
 * les cotes du modèle (fenêtre « isolate frais » de la faille Kairat–Craiova).
 */
export type ProviderCoverageState = "covered" | "uncovered" | "unknown";

export function providerCoverage(
  home: string,
  away: string,
): ProviderCoverageState {
  if (!isOddsProviderEnabled()) return "uncovered";
  const hk = teamKey(home);
  const ak = teamKey(away);
  if (!hk || !ak) return "uncovered";
  let loaded = false;
  // Les trois caches du book : flux live (cotes live), flux de ligne et ligne complémentaire.
  for (const key of [liveKey, lineKey, lineExtraKey]) {
    const c = cacheFor(key);
    if (c.at > 0 && c.lastError == null && c.quotes.length > 0) loaded = true;
    if (
      c.quotes.some(
        (q) => tokensMatch(hk, q.homeKey) && tokensMatch(ak, q.awayKey),
      )
    ) {
      return "covered";
    }
  }
  return loaded ? "uncovered" : "unknown";
}

/** État du catalogue complet pour un gameId — diagnostic fiche (`oddsDebug`). */
export function gameLinesStatus(
  gameId: number | null | undefined,
): { loaded: boolean; lastError: string | null; fails: number } | null {
  if (gameId == null) return null;
  const entry = gameLinesCache().get(gameId);
  if (!entry) return null;
  return {
    loaded: entry.quote != null,
    lastError: entry.lastError,
    fails: entry.fails ?? 0,
  };
}

/** Probabilités 1x2 dévigorisées du bookmaker (live), pour piloter la cotation interne. */
export function getProviderLiveProbs(
  home: string,
  away: string,
  homeScore: number,
  awayScore: number,
): ProviderProbs | null {
  const q = getLiveQuote(home, away, homeScore, awayScore);
  if (!q) return null;
  const rawH = 1 / q.oddsHome;
  const rawD = 1 / q.oddsDraw;
  const rawA = 1 / q.oddsAway;
  const sum = rawH + rawD + rawA;
  if (!(sum > 0.9 && sum < 1.25)) return null;
  return { pH: rawH / sum, pD: rawD / sum, pA: rawA / sum };
}
