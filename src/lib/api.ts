import type { LiveMatchTelemetry } from "@/lib/live-telemetry";
import {
  calibrateServerClockOffset,
  registerLiveClockMatch,
  registerLiveClockMatches,
  type LiveClockAnchor,
  type LiveClockSource,
} from "@/lib/live-clock";
import { withoutPostponedMatches } from "@/lib/match-visibility";
import {
  rememberBets,
  rememberMatches,
  rememberMatchHistory,
  rememberPredictions,
  rememberSingleMatch,
  rememberWallet,
} from "@/lib/client-entity-cache";
import {
  CASHOUT_CHANGED_CODE,
  type CashoutChangedDetails,
  type OddsChangePolicy,
  type OddsChangedDetails,
} from "@/lib/odds-lock";

export type MatchStatus = "live" | "upcoming" | "finished";
export type BetStatus = "pending" | "won" | "lost" | "cashed" | "void";
export type Selection = "home" | "draw" | "away";
export type BetKind = "sport" | "prediction" | "combo";

export interface ClientComboLeg {
  kind: "sport" | "prediction";
  matchId?: number | null;
  questionId?: number | null;
  sport: string;
  league: string;
  title: string;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  status: "pending" | "won" | "lost" | "void";
  matchStatus?: MatchStatus | null;
  matchHomeScore?: number | null;
  matchAwayScore?: number | null;
  matchMinute?: string | null;
  matchStartsAt?: string | null;
  matchSource?: "virtual" | "manual" | null;
  matchClockAnchor?: LiveClockAnchor | null;
}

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
  category?: "main" | "halftime" | "secondhalf" | "goals" | "teams" | "scores";
  outcomes: MarketOutcome[];
  rows?: MarketRow[];
}

export interface ClientMatchEvent {
  type: string;
  team: string;
  minute: number;
  player?: string;
  /** Matchs virtuels : seconde réelle du fait de match (0 → 299). */
  atSecond?: number;
}

export interface ClientRealMatchStats {
  possessionHome: number | null;
  possessionAway: number | null;
  shotsTotalHome: number | null;
  shotsTotalAway: number | null;
  shotsOnTargetHome: number | null;
  shotsOnTargetAway: number | null;
  cornersHome: number | null;
  cornersAway: number | null;
  foulsHome: number | null;
  foulsAway: number | null;
  offsidesHome: number | null;
  offsidesAway: number | null;
  savesHome: number | null;
  savesAway: number | null;
  yellowCardsHome: number | null;
  yellowCardsAway: number | null;
  htHomeScore: number | null;
  htAwayScore: number | null;
  clockSeconds?: number | null;
  clockPeriod?: number | null;
  statSnapshots?: Array<{
    sec: number;
    sotH: number;
    sotA: number;
    shH: number;
    shA: number;
    corH: number;
    corA: number;
  }>;
  liveFeedProbs?: {
    pHome: number;
    pDraw: number;
    pAway: number;
    source: "bookmaker_live" | "espn_live" | "blended";
    updatedAtSec: number | null;
  } | null;
  feedTotalGoalsExpected?: number | null;
  updatedAt: string;
}

export interface ClientMatch {
  id: number;
  sport: string;
  league: string;
  /** Pays de la compétition (« Espagne », « Angleterre »…), déduit du code ligue. */
  country?: string | null;
  source: "virtual" | "manual";
  homeTeam: string;
  awayTeam: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  homeScore: number | null;
  awayScore: number | null;
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  status: MatchStatus;
  minute: string | null;
  startsAt: string;
  /** Duration of this virtual match; omitted on older API responses. */
  virtualDurationSeconds?: number;
  finishedAt?: string | null;
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
  suspended: boolean;
  /** Motif de la suspension (diagnostic) : admin, kickoff_reached, post_incident, feed_stale, provider_unavailable. */
  suspendReason?: string | null;
  kickoffReached?: boolean;
  /** Match officiellement reporté / interrompu (jamais « coup d'envoi atteint »). */
  postponed?: boolean;
  externalId?: string | null;
  autoSync?: boolean;
  redHome?: number;
  redAway?: number;
  events?: ClientMatchEvent[];
  telemetry?: LiveMatchTelemetry;
  realStats?: ClientRealMatchStats | null;
  clockAnchor?: LiveClockAnchor | null;
  marketCount?: number;
  markets: MarketGroup[];
}

export interface ClientBet {
  id: number;
  kind: BetKind;
  matchId: number | null;
  sport: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  question?: string | null;
  questionId?: number | null;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  baseOdds?: number;
  boostPct?: number;
  legs?: ClientComboLeg[];
  stake: number;
  potentialWin: number;
  status: BetStatus;
  cashOutAmount: number | null;
  cashOut: number | null;
  placedAt: string;
  settledAt?: string | null;
  // État actuel du match lié (score live / final)
  matchStatus: MatchStatus | null;
  matchHomeScore: number | null;
  matchAwayScore: number | null;
  matchMinute: string | null;
  matchStartsAt: string | null;
  matchSource?: "virtual" | "manual" | null;
  matchClockAnchor?: LiveClockAnchor | null;
  liveMatchId?: number | null;
  liveMatchStartsAt?: string | null;
  liveMatchSource?: "virtual" | "manual" | null;
}

export interface PredictionOptionClient {
  key: string;
  label: string;
  odds: number;
}

/** Question de prédiction (marché Oui/Non ou Choix multiples à cotes fixes). */
export interface ClientPrediction {
  id: number;
  question: string;
  category: string;
  status: "open" | "resolved";
  resolution: string | null;
  oddsYes: number;
  oddsNo: number;
  options?: PredictionOptionClient[] | null;
  volume: number;
  yesCount: number;
  noCount: number;
  /** Source d'autorité serveur (espn_match, binance_price…) si exposée. */
  source?: string | null;
  /** Coup d'envoi du match associé (questions espn_match), sinon null. */
  kickoffAt?: string | null;
  /** Vrai dès le coup d'envoi : les paris sont fermés (miroir serveur). */
  live?: boolean;
  resolvesAt: string;
  resolvedAt: string | null;
  evidence?: string | null;
  myBet?: {
    selection: string;
    selectionLabel?: string;
    status: string;
    stake: number;
    potentialWin: number;
    odds: number;
  } | null;
}

export interface ClientPredictionBet {
  id: number;
  questionId: number;
  question: string;
  category: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  stake: number;
  potentialWin: number;
  status: BetStatus;
  placedAt: string;
}

export interface ClientUser {
  id: number;
  name: string;
  balance: number;
  role: string;
  notifications: boolean;
  notifyMatches?: boolean;
  notifyBets?: boolean;
  notifyPayments?: boolean;
  notifyDisputes?: boolean;
  sound: boolean;
  haptics: boolean;
  oddsFormat: "decimal" | "fractional";
  language: string;
  countryCode?: string;
  currency?: string;
  liveSim: boolean;
  bonusLocked?: number;
  email?: string | null;
  createdAt?: string | null;
  /** Suspension/banniment admin. */
  suspended?: boolean;
  suspendedUntil?: string | null;
  /** Plafond de mise manuel admin (EUR, 0 = aucun plafond). */
  stakeLimit?: number;
}

export interface PaymentProvider {
  id: "stripe" | "paypal";
  name: string;
  enabled: boolean;
  live: boolean;
}

export interface ClientWithdrawal {
  id: number;
  userId: number;
  method: string;
  destination: string;
  amount: number;
  status: "pending" | "approved" | "rejected" | "cancelled";
  adminNote?: string | null;
  createdAt: string;
  processedAt?: string | null;
}

export interface ClientWalletEntry {
  id: string;
  type: "deposit" | "withdrawal" | "win" | "cashout" | "stake" | "adjustment";
  title: string;
  subtitle: string;
  amount: number;
  status: string;
  canCancel?: boolean;
  rawId?: number;
  createdAt: string;
}

export interface ClientWalletData {
  balance: number;
  summary: {
    totalDeposited: number;
    totalWithdrawn: number;
    pendingWithdrawals: number;
    pendingDeposits?: number;
    withdrawable?: number;
    wagerRequired?: number;
    wagerRemaining?: number;
    bonusLocked?: number;
    qualifiedWagered?: number;
    bonusRemaining?: number;
  };
  withdrawals?: ClientWithdrawal[];
  entries: ClientWalletEntry[];
}

let redirectingToAuth = false;

const CLIENT_ETAG_CACHE_MAX = 60;
const clientEtagCache = new Map<string, { etag: string; data: unknown }>();
const inFlightGetRequests = new Map<string, Promise<unknown>>();

const lastPublicServerTime: {
  matches: string | null;
  predictions: string | null;
} = {
  matches: null,
  predictions: null,
};

export function getLastPublicServerTime(
  kind: "matches" | "predictions",
): string | null {
  return lastPublicServerTime[kind];
}

export class ApiRequestError extends Error {
  status: number;
  code?: string;
  details?: OddsChangedDetails;
  cashoutDetails?: CashoutChangedDetails;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: OddsChangedDetails,
    cashoutDetails?: CashoutChangedDetails,
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.cashoutDetails = cashoutDetails;
  }
}

function stripRefreshParam(url: string): string {
  const qIdx = url.indexOf("?");
  if (qIdx === -1) return url;
  const base = url.slice(0, qIdx);
  const sp = new URLSearchParams(url.slice(qIdx + 1));
  sp.delete("refresh");
  const rest = sp.toString();
  return rest ? `${base}?${rest}` : base;
}

function appendRefreshParam(url: string): string {
  const clean = stripRefreshParam(url);
  return clean.includes("?") ? `${clean}&refresh=1` : `${clean}?refresh=1`;
}

const initialBrowserReloadAtMs: number = (() => {
  if (typeof window === "undefined" || typeof performance === "undefined") {
    return 0;
  }
  try {
    const entries = performance.getEntriesByType?.("navigation") as
      PerformanceNavigationTiming[] | undefined;
    if (entries && entries[0]?.type === "reload") {
      return Date.now();
    }
  } catch {
    /* ignore */
  }
  return 0;
})();

function shouldAutoForceOnBrowserReload(): boolean {
  return (
    initialBrowserReloadAtMs > 0 &&
    Date.now() - initialBrowserReloadAtMs < 4_500
  );
}

export function clearClientApiCaches(): void {
  clientEtagCache.clear();
  inFlightGetRequests.clear();
}

function isPublicEdgeGetUrl(url: string): boolean {
  const base = stripRefreshParam(url);
  return (
    base === "/api/matches" ||
    base === "/api/matches/slim" ||
    /^\/api\/matches\/[1-9]\d{0,9}$/.test(base) ||
    base === "/api/matches/history" ||
    base.startsWith("/api/matches/history?") ||
    base === "/api/predictions/catalog"
  );
}

interface RequestExtraOptions {
  forceRefresh?: boolean;
}

async function executeRequest<T>(
  rawUrl: string,
  init?: RequestInit,
  extra?: RequestExtraOptions,
): Promise<T> {
  const isGet = !init?.method || init.method.toUpperCase() === "GET";
  const forceRefresh =
    isGet && (Boolean(extra?.forceRefresh) || shouldAutoForceOnBrowserReload());
  const baseKeyUrl = stripRefreshParam(rawUrl);
  const url = forceRefresh ? appendRefreshParam(baseKeyUrl) : baseKeyUrl;
  const isPublicEdge = isGet && isPublicEdgeGetUrl(baseKeyUrl);
  if (forceRefresh) {
    clientEtagCache.delete(baseKeyUrl);
  }
  const cached =
    isGet && !forceRefresh ? clientEtagCache.get(baseKeyUrl) : undefined;

  const cacheMode: RequestCache = isPublicEdge ? "default" : "no-store";
  let mergedInit: RequestInit | undefined = isGet
    ? { ...init, cache: cacheMode }
    : init;
  if (isPublicEdge) {
    // Omet strictement les cookies sur les routes publiques afin que le CDN Edge Vercel
    // partage 1 seule réponse en cache entre des milliers de visiteurs connectés ou non.
    mergedInit = { ...mergedInit, credentials: "omit" };
  } else if (forceRefresh) {
    const hdrs = new Headers(mergedInit?.headers);
    hdrs.set("x-pulse-refresh", "1");
    mergedInit = { ...mergedInit, headers: hdrs };
  }
  if (isGet && !forceRefresh && cached?.etag) {
    const hdrs = new Headers(mergedInit?.headers);
    if (!hdrs.has("If-None-Match")) {
      hdrs.set("If-None-Match", cached.etag);
    }
    mergedInit = { ...mergedInit, headers: hdrs };
  } else if (!isGet) {
    // Toute mutation invalide les ETag clients afin de forcer une lecture fraîche immédiate
    clientEtagCache.clear();
  }

  const timeoutMs = isGet ? 12_000 : 18_000;
  const controller = new AbortController();
  const externalSignal = mergedInit?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const sentAtMs = Date.now();
  let res: Response;
  try {
    res = await fetch(url, { ...mergedInit, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted && !externalSignal?.aborted) {
      throw new ApiRequestError(
        "Délai de connexion dépassé — veuillez réessayer.",
        504,
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
  const rttMs = Math.max(0, Date.now() - sentAtMs);
  if (res.status === 304 && cached) {
    const nowIso = new Date().toISOString();
    if (baseKeyUrl === "/api/matches") lastPublicServerTime.matches = nowIso;
    if (baseKeyUrl === "/api/predictions/catalog") {
      lastPublicServerTime.predictions = nowIso;
    }
    return cached.data as T;
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    details?: OddsChangedDetails & CashoutChangedDetails;
    serverTime?: string;
    matches?: LiveClockSource[];
    match?: LiveClockSource;
  };
  if (!res.ok) {
    if (
      res.status === 401 &&
      !isPublicEdge &&
      typeof window !== "undefined" &&
      !url.startsWith("/api/auth/") &&
      !window.location.pathname.startsWith("/auth") &&
      !redirectingToAuth
    ) {
      const p = window.location.pathname;
      const isProtectedPage =
        p === "/paris" ||
        p.startsWith("/paris/") ||
        p === "/parametres" ||
        p.startsWith("/parametres/") ||
        p === "/admin" ||
        p.startsWith("/admin/");
      const hadSessionHint =
        Boolean(window.localStorage.getItem("pulsebet_cached_user_v1")) ||
        document.cookie.includes("__pulse_uid=");

      clientEtagCache.clear();
      try {
        window.localStorage.removeItem("pulsebet_cached_user_v1");
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new Event("pulsebet:auth-expired"));

      if (hadSessionHint) {
        void fetch("/api/auth/logout", { method: "POST" }).catch(
          () => undefined,
        );
      }

      if (isProtectedPage) {
        redirectingToAuth = true;
        const dest = `/auth/connexion?from=${encodeURIComponent(p)}`;
        window.location.replace(dest);
      }
    }
    const fallbackMsg =
      res.status === 504
        ? "Le serveur met trop de temps à répondre — veuillez réessayer."
        : "Service temporairement indisponible — veuillez réessayer.";
    const isCashoutChanged = data.code === CASHOUT_CHANGED_CODE;
    throw new ApiRequestError(
      data.error ?? fallbackMsg,
      res.status,
      data.code,
      isCashoutChanged ? undefined : data.details,
      isCashoutChanged ? data.details : undefined,
    );
  }

  if (typeof data.serverTime === "string" || res.headers.get("date")) {
    calibrateServerClockOffset({
      serverTimeIso: data.serverTime ?? null,
      ageHeader: res.headers.get("age"),
      dateHeader: res.headers.get("date"),
      rttMs,
    });
  }
  if (Array.isArray(data.matches)) {
    registerLiveClockMatches(data.matches);
  }
  if (data.match && typeof data.match === "object") {
    registerLiveClockMatch(data.match);
  }

  if (isGet) {
    if (baseKeyUrl === "/api/matches" && typeof data.serverTime === "string") {
      lastPublicServerTime.matches = data.serverTime;
    } else if (
      baseKeyUrl === "/api/predictions/catalog" &&
      typeof data.serverTime === "string"
    ) {
      lastPublicServerTime.predictions = data.serverTime;
    }
    const etag = res.headers.get("etag");
    if (etag) {
      if (clientEtagCache.size >= CLIENT_ETAG_CACHE_MAX) {
        const oldestKey = clientEtagCache.keys().next().value;
        if (oldestKey !== undefined) clientEtagCache.delete(oldestKey);
      }
      clientEtagCache.set(baseKeyUrl, { etag, data });
    }
  }

  return data as T;
}

async function request<T>(
  url: string,
  init?: RequestInit,
  extra?: RequestExtraOptions,
): Promise<T> {
  const isGet = !init?.method || init.method.toUpperCase() === "GET";
  if (!isGet || extra?.forceRefresh) {
    return executeRequest<T>(url, init, extra);
  }

  // Déduplique les appels GET simultanés vers la même URL (ex. montage concurrent Providers + page)
  const existing = inFlightGetRequests.get(url);
  if (existing) {
    return existing as Promise<T>;
  }

  const p = executeRequest<T>(url, init, extra).finally(() => {
    inFlightGetRequests.delete(url);
  });
  inFlightGetRequests.set(url, p);
  return p;
}

export interface ClientMatchHistoryItem {
  id: number;
  sport: string;
  league: string;
  source: "virtual" | "manual";
  homeTeam: string;
  awayTeam: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  homeScore: number | null;
  awayScore: number | null;
  htHome: number | null;
  htAway: number | null;
  status: MatchStatus;
  minute: string | null;
  startsAt: string;
  finishedAt?: string | null;
  oddsHome: number;
  oddsDraw: number | null;
  oddsAway: number;
  /** Cote d'ouverture archivée (prix au coup d'envoi). */
  openOddsHome?: number | null;
  openOddsDraw?: number | null;
  openOddsAway?: number | null;
  /** Cote de clôture archivée (dernier prix marché ouvert) — cote « bookmaker » affichée. */
  closeOddsHome?: number | null;
  closeOddsDraw?: number | null;
  closeOddsAway?: number | null;
  redHome: number;
  redAway: number;
  events: ClientMatchEvent[];
  telemetry?: LiveMatchTelemetry;
  realStats?: ClientRealMatchStats | null;
  clockAnchor?: LiveClockAnchor | null;
  winnerCode: "V1" | "X" | "V2" | null;
  htWinnerCode: "V1" | "X" | "V2" | null;
  totalGoals: number | null;
  btts: boolean | null;
}

export interface ClientSavedCouponLeg {
  uid: string;
  kind: "sport" | "prediction";
  matchId?: number;
  matchSource?: "virtual" | "manual";
  questionId?: number;
  title: string;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  league: string;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
}

export interface RealtimeConfigResponse {
  enabled: boolean;
  host: string | null;
  protocol: "ws" | "wss";
  publicRoom: string;
  userRoom: string | null;
  userToken: string | null;
}

export interface SmsPayment {
  ref: string;
  status:
    "awaiting_transfer" | "submitted" | "credited" | "rejected" | "expired";
  operator: string;
  payToNumber: string;
  ussdCode: string;
  amountLocal: number;
  currency: string;
  ussdHint: string;
  expiresAt: string;
  secondsLeft: number;
  attempts: number;
  failReason: string | null;
  credited: boolean;
  createdAt: string;
  reviewedNote: string | null;
}

export interface SmsPublicConfig {
  enabled: boolean;
  accounts: Array<{
    operator: "mtn" | "moov" | "celtiis";
    label: string;
    number: string;
    ussd: string;
  }>;
  windowMinutes: number;
  gatewayConfigured: boolean;
  payments?: SmsPayment[];
}

export type CryptoDepositStatus =
  | "awaiting_transfer"
  | "verifying"
  | "detected"
  | "credited"
  | "invalid"
  | "already_used"
  | "expired"
  | "failed";

export interface CryptoPayment {
  ref: string;
  status: CryptoDepositStatus;
  network: string;
  token: string;
  contractAddress: string;
  receivingAddress: string;
  amountUsdt: number;
  amountMicro: number;
  amountEur: number;
  creditedAmountEur: number | null;
  rateEurPerUsdt: number;
  txHash: string | null;
  fromAddress: string | null;
  blockNumber: number | null;
  confirmations: number | null;
  attempts: number;
  failCode: string | null;
  failReason: string | null;
  credited: boolean;
  expiresAt: string;
  secondsLeft: number;
  createdAt: string;
}

export interface CryptoPublicConfig {
  enabled: boolean;
  settingsEnabled?: boolean;
  addressConfigured?: boolean;
  network: string;
  token: string;
  contractAddress: string;
  receivingAddress: string | null;
  minUsdt: number;
  maxUsdt: number;
  usdtEurRate: number;
  requiredConfirmations: number;
  windowMinutes: number;
  payments?: CryptoPayment[];
}

export const api = {
  realtime: () => request<RealtimeConfigResponse>("/api/realtime"),
  matchesSlim: (opts?: RequestExtraOptions) =>
    request<{ matches: ClientMatch[]; serverTime?: string }>(
      "/api/matches/slim",
      undefined,
      opts,
    ).then((res) => ({
      // Ceinture et bretelles : même si un cache edge sert une liste ancienne,
      // un match reporté n'apparaît jamais dans l'interface.
      ...res,
      matches: withoutPostponedMatches(res.matches),
    })),
  matches: (opts?: RequestExtraOptions) =>
    request<{ matches: ClientMatch[]; serverTime?: string }>(
      "/api/matches",
      undefined,
      opts,
    ).then((res) => {
      const matches = withoutPostponedMatches(res.matches);
      rememberMatches(matches);
      return { ...res, matches };
    }),
  matchById: (id: number, opts?: RequestExtraOptions) =>
    request<{ match: ClientMatch; serverTime?: string }>(
      `/api/matches/${id}`,
      undefined,
      opts,
    ).then((res) => {
      rememberSingleMatch(res.match);
      return res;
    }),
  matchHistory: (matchId?: number, opts?: RequestExtraOptions) =>
    request<{
      matches: ClientMatchHistoryItem[];
      focusedMatch: ClientMatchHistoryItem | null;
      serverTime?: string;
    }>(
      typeof matchId === "number" && Number.isInteger(matchId) && matchId > 0
        ? `/api/matches/history?matchId=${matchId}`
        : "/api/matches/history",
      undefined,
      opts,
    ).then((res) => {
      rememberMatchHistory(res.matches, res.focusedMatch);
      return res;
    }),
  bets: (filter: "ongoing" | "finished", opts?: RequestExtraOptions) =>
    request<{ bets: ClientBet[]; balance: number | null }>(
      `/api/bets?filter=${filter}`,
      undefined,
      opts,
    ).then((res) => {
      rememberBets(res.bets);
      return res;
    }),
  finishedBetsPage: (cursor: string | null, opts?: RequestExtraOptions) =>
    request<{
      bets: ClientBet[];
      balance: number | null;
      nextCursor: string | null;
    }>(
      `/api/bets?filter=finished&pageSize=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      undefined,
      opts,
    ).then((res) => {
      rememberBets(res.bets);
      return res;
    }),
  allBets: (opts?: RequestExtraOptions) =>
    request<{ bets: ClientBet[]; balance: number | null }>(
      "/api/bets?filter=all",
      undefined,
      opts,
    ).then((res) => {
      rememberBets(res.bets);
      return res;
    }),
  betById: (
    kind: "sport" | "prediction" | "combo",
    id: number,
    opts?: RequestExtraOptions,
  ) =>
    request<{ bets: ClientBet[]; balance: number | null }>(
      `/api/bets?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(String(id))}`,
      undefined,
      opts,
    ).then((res) => {
      rememberBets(res.bets);
      return {
        bet:
          res.bets.find((b) => (b.kind ?? "sport") === kind && b.id === id) ??
          null,
        balance: res.balance,
      };
    }),
  deleteBet: (id: number, opts?: RequestExtraOptions) =>
    request<{ ok: boolean; id: number }>(
      `/api/bets/${id}`,
      {
        method: "DELETE",
      },
      opts,
    ),
  pulse: (opts?: RequestExtraOptions) =>
    request<{
      balance: number;
      pendingCount: number;
      tickets: Array<{
        id: number;
        kind: BetKind;
        status: string;
        stake: number;
        potentialWin: number;
        title: string;
        selectionLabel: string;
      }>;
    }>("/api/pulse"),
  placeBet: (payload: {
    expectedMaxPayoutXof?: number;
    matchId: number;
    selection: string;
    market?: string;
    stake: number;
    expectedOdds: number;
    oddsPolicy?: OddsChangePolicy;
    idempotencyKey: string;
  }) =>
    request<{ bet: ClientBet; balance: number; deduplicated?: boolean }>(
      "/api/bets",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  placeComboBet: (payload: {
    expectedMaxPayoutXof?: number;
    legs: Array<{
      kind: "sport" | "prediction";
      matchId?: number;
      questionId?: number;
      market?: string;
      selection: string;
      expectedOdds: number;
    }>;
    stake: number;
    expectedTotalOdds: number;
    oddsPolicy?: OddsChangePolicy;
    idempotencyKey: string;
  }) =>
    request<{
      bet: {
        id: number;
        totalOdds: number;
        stake: number;
        potentialWin: number;
        boostPct: number;
      };
      balance: number;
      deduplicated?: boolean;
    }>("/api/bets/combo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  cashOut: (payload: {
    betId: number;
    kind?: BetKind;
    expectedCashout: number;
    idempotencyKey: string;
  }) =>
    request<{ balance: number; value: number; deduplicated?: boolean }>(
      "/api/bets/cashout",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  saveCoupon: (legs: ClientSavedCouponLeg[]) =>
    request<{ code: string }>("/api/coupons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        legs: legs.map(({ kind, matchId, questionId, market, selection }) => ({
          kind,
          matchId,
          questionId,
          market,
          selection,
        })),
      }),
    }),
  loadCoupon: (code: string) =>
    request<{
      code: string;
      legs: ClientSavedCouponLeg[];
      skippedClosedCount: number;
      unavailable?: { title: string; reason: string }[];
    }>(`/api/coupons?code=${encodeURIComponent(code)}`),
  wallet: (opts?: RequestExtraOptions) =>
    request<ClientWalletData>("/api/wallet", undefined, opts).then((w) => {
      rememberWallet(w);
      return w;
    }),
  requestWithdrawal: (payload: {
    method: string;
    destination: string;
    amount: number;
    idempotencyKey: string;
    /** Accepte d'abandonner le bonus restant pour retirer tout le solde. */
    forfeitBonus?: boolean;
  }) =>
    request<{
      withdrawal: ClientWithdrawal;
      balance: number;
      deduplicated?: boolean;
    }>("/api/withdrawals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  cancelWithdrawal: (withdrawalId: number, idempotencyKey: string) =>
    request<{
      withdrawal: ClientWithdrawal;
      balance: number;
      deduplicated?: boolean;
    }>("/api/withdrawals", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ withdrawalId, idempotencyKey }),
    }),
  predictions: () =>
    request<{ questions: ClientPrediction[] }>(
      "/api/predictions?limit=100",
    ).then((res) => {
      rememberPredictions(res.questions);
      return res;
    }),
  predictionsCatalog: (opts?: RequestExtraOptions) =>
    request<{ questions: ClientPrediction[]; serverTime?: string }>(
      "/api/predictions/catalog",
      undefined,
      opts,
    ).then((res) => {
      rememberPredictions(res.questions);
      return res;
    }),
  myPredictionBets: (opts?: RequestExtraOptions) =>
    request<{
      myBets: Record<
        number,
        NonNullable<ClientPrediction["myBet"]> & { questionId: number }
      >;
    }>("/api/predictions/my-bets", undefined, opts),
  placePredictionBet: (payload: {
    expectedMaxPayoutXof?: number;
    questionId: number;
    selection: string;
    stake: number;
    expectedOdds: number;
    oddsPolicy?: OddsChangePolicy;
    idempotencyKey: string;
  }) =>
    request<{
      bet: ClientPredictionBet;
      balance: number;
      deduplicated?: boolean;
    }>("/api/predictions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  settings: () => request<{ user: ClientUser }>("/api/settings"),
  patchSettings: (patch: Partial<ClientUser>) =>
    request<{ user: ClientUser }>("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  config: {
    currency: () =>
      request<{
        currencyRates: Record<string, number>;
        currencyPresets: Record<string, unknown>;
        transferCodesEnabled?: boolean;
        branding?: {
          siteName: string;
          shortName: string;
          tagline: string;
          heroTitle: string;
          heroSubtitle: string;
          primaryColor: string;
          banners: Array<{
            title: string;
            subtitle: string;
            image: string;
            href: string;
          }>;
        };
        depositBonus?: {
          enabled: boolean;
          percents: number[];
          maxBonusEur: number;
        };
      }>("/api/config"),
  },
  payments: {
    providers: () =>
      request<{
        providers: PaymentProvider[];
        paypalClientId?: string | null;
        paypalMode?: "live" | "sandbox";
        stripePublishableKey?: string | null;
        manualMethods?: {
          mobile_money: boolean;
          sepa: boolean;
          gift_card: boolean;
          sms?: boolean;
          crypto?: boolean;
        };
        mobileMoneyAccounts?: Array<{
          country: string;
          label: string;
          number: string;
        }>;
      }>("/api/payments"),
    create: (
      provider: "stripe" | "paypal",
      amount: number,
      idempotencyKey: string,
      options?: { uiMode?: "embedded" | "hosted"; returnPath?: string },
    ) =>
      request<{
        url: string | null;
        providerRef?: string;
        clientSecret?: string;
        chargeCurrency?: string;
        deduplicated?: boolean;
      }>(`/api/payments/${provider}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, idempotencyKey, ...options }),
      }),
    manual: (payload: {
      method: "mobile_money" | "sepa" | "gift_card" | string;
      cardType?: string;
      code?: string;
      reference?: string;
      amount: number;
      idempotencyKey: string;
    }) =>
      request<{ ok: boolean; deduplicated?: boolean }>("/api/payments/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    capturePayPal: (orderId: string, idempotencyKey: string) =>
      request<{ user: ClientUser; deduplicated?: boolean }>(
        "/api/payments/paypal/capture",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId, idempotencyKey }),
        },
      ),
    status: (ref: string) =>
      request<{ status: string; credited: boolean }>(
        `/api/payments/status?ref=${encodeURIComponent(ref)}`,
      ),
    /** Paiement par SMS (Bénin) : Mobile Money USSD + confirmation SMS. */
    sms: {
      config: () => request<SmsPublicConfig>("/api/payments/sms"),
      create: (payload: {
        amountLocal: number;
        operator?: string | null;
        idempotencyKey: string;
      }) =>
        request<{ ok: boolean; payment: SmsPayment; deduplicated?: boolean }>(
          "/api/payments/sms",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        ),
      submit: (ref: string, payload: { txnRef: string; amountLocal: number }) =>
        request<{ ok: boolean; payment: SmsPayment; matched: boolean }>(
          `/api/payments/sms/${encodeURIComponent(ref)}/submit`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        ),
      status: (ref: string) =>
        request<{ ok: boolean; payment: SmsPayment }>(
          `/api/payments/sms/${encodeURIComponent(ref)}`,
        ),
    },
    /** Dépôt USDT (TRON/TRC20) : adresse de réception + vérification du TXID on-chain. */
    crypto: {
      config: () => request<CryptoPublicConfig>("/api/payments/crypto"),
      create: (payload: { amountUsdt: number; idempotencyKey: string }) =>
        request<{ ok: boolean; payment: CryptoPayment; deduplicated?: boolean }>(
          "/api/payments/crypto",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        ),
      submit: (ref: string, payload: { txHash: string }) =>
        request<{ ok: boolean; payment: CryptoPayment; matched: boolean }>(
          `/api/payments/crypto/${encodeURIComponent(ref)}/submit`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        ),
      status: (ref: string) =>
        request<{ ok: boolean; payment: CryptoPayment }>(
          `/api/payments/crypto/${encodeURIComponent(ref)}`,
        ),
    },
  },
  auth: {
    login: (payload: {
      email: string;
      password: string;
      rememberMe?: boolean;
    }) =>
      request<{ user: ClientUser }>("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    register: (payload: {
      name: string;
      email: string;
      password: string;
      countryCode: string;
      acceptedTerms: boolean;
    }) =>
      request<{ user: ClientUser }>("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    geo: () =>
      request<{
        detected: boolean;
        countryCode: string | null;
        currency: string | null;
      }>("/api/geo"),
    forgotPassword: (payload: { email: string }) =>
      request<{ ok: boolean; expiresInMinutes: number }>(
        "/api/auth/forgot-password",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      ),
    resetPassword: (payload: {
      email: string;
      code: string;
      password: string;
    }) =>
      request<{ user: ClientUser }>("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    logout: () =>
      request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
    me: () => request<{ user: ClientUser }>("/api/auth/me"),
    updateProfile: (payload: { name?: string; email?: string }) =>
      request<{ user: ClientUser }>("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
  },
  admin: {
    getSettings: () =>
      request<{
        settings: Record<string, Record<string, unknown>>;
        catalog?: Record<string, { label: string; description: string }>;
      }>("/api/admin/settings"),
    saveSetting: (key: string, value: Record<string, unknown>) =>
      request<{ ok: boolean; key: string; value: Record<string, unknown> }>(
        "/api/admin/settings",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, value }),
        },
      ),
  },
};
