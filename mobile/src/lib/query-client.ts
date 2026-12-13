import { AppState, type AppStateStatus } from "react-native";
import { focusManager, QueryClient } from "@tanstack/react-query";
import type { ClientMatch } from "@/lib/api";

// Synchronise nativement TanStack Query avec l'état de l'application Android (`AppState`) :
// - Coupe 100 % des requêtes périodiques dès que l'écran est verrouillé ou que l'app passe en arrière-plan.
// - Déclenche une revalidation immédiate au retour au premier plan (`active`).
let appStateBound = false;

export function ensureMobileFocusManagerBound(): void {
  if (appStateBound) return;
  appStateBound = true;
  focusManager.setEventListener((handleFocus) => {
    const onChange = (status: AppStateStatus) => {
      handleFocus(status === "active");
    };
    const sub = AppState.addEventListener("change", onChange);
    return () => {
      sub.remove();
    };
  });
}

export const mobileQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1_200,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      refetchIntervalInBackground: false,
      retry: 1,
    },
  },
});

export const mobileQueryKeys = {
  realtime: (userId: number | null | undefined) =>
    ["realtime", userId ?? "guest"] as const,
  matchesSlim: ["matches", "slim"] as const,
  matchesFull: ["matches", "full"] as const,
  matchDetail: (matchId: number) => ["matches", "detail", matchId] as const,
  matchHistory: ["matches", "history"] as const,
  matchHistoryFocused: (matchId: number) =>
    ["matches", "history", "focused", matchId] as const,
  predictionsCatalog: ["predictions", "catalog"] as const,
  myPredictionBets: (userId: number | null | undefined) =>
    ["predictions", "my-bets", userId ?? "guest"] as const,
  userPulse: (userId: number | null | undefined) =>
    ["pulse", userId ?? "guest"] as const,
  userBets: (
    userId: number | null | undefined,
    filter: "all" | "ongoing" | "finished"
  ) => ["bets", userId ?? "guest", filter] as const,
};

/**
 * Garde de fraîcheur `serverTime` (ISO UTC) : conserve la donnée la plus récente.
 * Empêche une réponse HTTP ancienne résolue après un snapshot WS plus récent
 * (ou l'inverse) d'écraser un score déjà à jour — source du « flash » de but.
 */
export function preferNewerServerTime<
  T extends { serverTime?: string | null },
>(cached: T | undefined, incoming: T): T {
  if (!cached?.serverTime || !incoming.serverTime) return incoming;
  const cachedMs = Date.parse(cached.serverTime);
  const incomingMs = Date.parse(incoming.serverTime);
  return Number.isFinite(cachedMs) &&
    Number.isFinite(incomingMs) &&
    cachedMs > incomingMs
    ? cached
    : incoming;
}

export function mergeSlimIntoMobileMatch(
  existing: ClientMatch,
  slim: ClientMatch
): ClientMatch {
  if (slim.status === "finished" || slim.marketCount === 0) {
    return {
      ...existing,
      ...slim,
      markets: [],
      marketCount: 0,
      realStats: slim.realStats ?? existing.realStats,
      telemetry: slim.telemetry ?? existing.telemetry,
    };
  }

  const existingHasFullMarkets = (existing.markets?.length ?? 0) > 1;
  const incomingIsSlim = (slim.markets?.length ?? 0) <= 1;

  let nextMarkets = slim.markets ?? existing.markets;
  if (existingHasFullMarkets && incomingIsSlim) {
    const slimResultGroup = slim.markets?.find(
      (g) => g.key === "result" || g.key === "1x2"
    );
    if (slimResultGroup) {
      nextMarkets = existing.markets.map((group) => {
        if (group.key !== "result" && group.key !== "1x2") return group;
        return {
          ...group,
          outcomes: slimResultGroup.outcomes,
        };
      });
    } else if (slim.status === "live" && Array.isArray(slim.markets)) {
      nextMarkets = existing.markets.filter(
        (group) => group.key !== "result" && group.key !== "1x2"
      );
    } else {
      nextMarkets = existing.markets.map((group) => {
        if (group.key !== "result" && group.key !== "1x2") return group;
        return {
          ...group,
          outcomes: group.outcomes.map((o) => {
            if (o.key === "home") return { ...o, odds: slim.oddsHome };
            if (o.key === "draw" && slim.oddsDraw != null) {
              return { ...o, odds: slim.oddsDraw };
            }
            if (o.key === "away") return { ...o, odds: slim.oddsAway };
            return o;
          }),
        };
      });
    }
  }

  return {
    ...existing,
    ...slim,
    markets: nextMarkets,
    marketCount:
      slim.marketCount ??
      existing.marketCount ??
      Math.max(nextMarkets?.length ?? 0, existing.markets?.length ?? 0),
    realStats: slim.realStats ?? existing.realStats,
    telemetry: slim.telemetry ?? existing.telemetry,
  };
}

export function mergeSlimIntoMobileMatches(
  prevMatches: ClientMatch[] | undefined,
  incomingMatches: ClientMatch[]
): ClientMatch[] {
  if (!prevMatches || prevMatches.length === 0) return incomingMatches;
  const prevById = new Map(prevMatches.map((m) => [m.id, m]));
  return incomingMatches.map((incoming) => {
    const prev = prevById.get(incoming.id);
    if (!prev) return incoming;
    return mergeSlimIntoMobileMatch(prev, incoming);
  });
}

/* ============================================================================
 *  SOURCE DE VÉRITÉ UNIQUE PAR SÉLECTION (mobile)
 *  Mêmes garanties que le web : toute fiche fraîche est écrite dans les deux
 *  caches (`matchDetail` + `matchesSlim`) et aucune valeur plus ancienne
 *  n'écrase une valeur plus récente.
 * ========================================================================== */

interface MatchPayload {
  match: ClientMatch;
  serverTime?: string;
}
interface MatchesPayload {
  matches: ClientMatch[];
  serverTime?: string;
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function newerOrEqual(a?: string, b?: string): boolean {
  if (!a) return true;
  if (!b) return true;
  const am = Date.parse(a);
  const bm = Date.parse(b);
  if (!Number.isFinite(am)) return true;
  if (!Number.isFinite(bm)) return false;
  return am >= bm;
}

/** Écrit une fiche fraîche dans les DEUX caches, en respectant la fraîcheur. */
export function writeMatchEverywhere(
  queryClient: QueryClient,
  incoming: MatchPayload
): void {
  const { match, serverTime } = incoming;
  if (!match || typeof match.id !== "number") return;

  const detailKey = mobileQueryKeys.matchDetail(match.id);
  const prevDetail = queryClient.getQueryData<MatchPayload>(detailKey);
  if (prevDetail && newerOrEqual(serverTime, prevDetail.serverTime)) {
    if (!deepEqualJson(prevDetail.match, match)) {
      queryClient.setQueryData(detailKey, {
        match,
        serverTime: serverTime ?? prevDetail.serverTime,
      });
    }
  }

  const listKey = mobileQueryKeys.matchesSlim;
  const prevList = queryClient.getQueryData<MatchesPayload>(listKey);
  if (prevList?.matches) {
    const idx = prevList.matches.findIndex((m) => m.id === match.id);
    if (idx >= 0 && newerOrEqual(serverTime, prevList.serverTime)) {
      if (!deepEqualJson(prevList.matches[idx], match)) {
        const matches = prevList.matches.slice();
        matches[idx] = match;
        queryClient.setQueryData<MatchesPayload>(listKey, {
          ...prevList,
          matches,
          serverTime: serverTime ?? prevList.serverTime,
        });
      }
    }
  }
}

/** Réponse de liste : conserve l'entrée du détail quand elle est plus récente. */
export function preferFresherDetailCaches(
  queryClient: QueryClient,
  payload: MatchesPayload
): MatchesPayload {
  if (!Array.isArray(payload.matches) || payload.matches.length === 0) {
    return payload;
  }
  let changed = false;
  const matches = payload.matches.map((m) => {
    const detail = queryClient.getQueryData<MatchPayload>(
      mobileQueryKeys.matchDetail(m.id)
    );
    if (!detail?.match) return m;
    if (!newerOrEqual(detail.serverTime, payload.serverTime)) return m;
    if (deepEqualJson(detail.match, m)) return m;
    changed = true;
    return detail.match;
  });
  return changed ? { ...payload, matches } : payload;
}
