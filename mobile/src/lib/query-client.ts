import { AppState, type AppStateStatus } from "react-native";
import { focusManager, QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import type { ClientMatch } from "@/lib/api";
import { shareNewestMatchPayload } from "@/lib/stable-match-cache";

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
for (const key of [["matches", "full"], ["matches", "slim"], ["matches", "detail"]]) {
  mobileQueryClient.setQueryDefaults(key, { structuralSharing: shareNewestMatchPayload });
}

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
  const cachedMs = cached?.serverTime ? Date.parse(cached.serverTime) : NaN;
  const incomingMs = incoming.serverTime ? Date.parse(incoming.serverTime) : NaN;
  // Une donnée sans version vérifiable ne remplace jamais une donnée versionnée.
  return cached && Number.isFinite(cachedMs) &&
    (!Number.isFinite(incomingMs) || cachedMs > incomingMs)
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
        return replaceEqualDeep(group, slimResultGroup);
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
