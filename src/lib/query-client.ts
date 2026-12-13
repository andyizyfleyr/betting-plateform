"use client";

import {
  focusManager,
  isServer,
  onlineManager,
  QueryClient,
} from "@tanstack/react-query";
import type { ClientMatch } from "@/lib/api";

export const pulseQueryKeys = {
  realtime: (userId: number | null | undefined) =>
    ["realtime", userId ?? "guest"] as const,
  matches: ["matches", "full"] as const,
  matchesSlim: ["matches", "slim"] as const,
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
 * (ou l'inverse — snapshot WS en décalage vs fiche détail fraîche) d'écraser un
 * score déjà à jour : c'est la course qui faisait « flasher » un but 1 s.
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

function makeQueryClient(): QueryClient {
  return new QueryClient({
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
}

let browserQueryClient: QueryClient | undefined;
let managersInitialized = false;

export function getBrowserQueryClient(): QueryClient {
  if (isServer) {
    return makeQueryClient();
  }
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient();
  }
  if (!managersInitialized && typeof window !== "undefined") {
    managersInitialized = true;
    focusManager.setEventListener((handleFocus) => {
      const onVisibilityChange = () => {
        handleFocus(document.visibilityState === "visible");
      };
      const onWindowFocus = () => handleFocus(true);
      document.addEventListener("visibilitychange", onVisibilityChange, false);
      window.addEventListener("focus", onWindowFocus, false);
      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        window.removeEventListener("focus", onWindowFocus);
      };
    });
    onlineManager.setEventListener((setOnline) => {
      const onOnline = () => setOnline(true);
      const onOffline = () => setOnline(false);
      window.addEventListener("online", onOnline, false);
      window.addEventListener("offline", onOffline, false);
      return () => {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
      };
    });
  }
  return browserQueryClient;
}

/**
 * Fusionne un match léger `MATCHES_SNAPSHOT` dans un `ClientMatch` complet existant
 * sans jamais écraser les 18–19 groupes de marchés (`markets`), `realStats` ni `telemetry`
 * par le tableau réduit `[result]` (longueur 1) du snapshot slim.
 */
export interface MergeAges {
  /** Horodatage (ms) de la fiche complète existante, si connu. */
  existingAtMs?: number;
  /** Horodatage (ms) du snapshot léger, si connu. */
  slimAtMs?: number;
}

/** Comparaison structurelle (les objets match sont JSON-friendly). */
function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export function mergeSingleSlimIntoFullMatch(
  existing: ClientMatch,
  slim: ClientMatch,
  ages?: MergeAges
): ClientMatch {
  // Réponse plus ancienne que la fiche complète déjà en main : on l'ignore
  // intégralement (« une réponse API ancienne ne peut pas écraser une valeur
  // plus récente »).
  if (
    ages?.existingAtMs != null &&
    ages?.slimAtMs != null &&
    ages.existingAtMs >= ages.slimAtMs
  ) {
    return existing;
  }

  if (slim.status === "finished" || slim.marketCount === 0) {
    const finished = {
      ...existing,
      ...slim,
      markets: [],
      marketCount: 0,
      realStats: slim.realStats ?? existing.realStats,
    };
    // Idempotence : rien ne change réellement → même référence (aucun re-render).
    return deepEqualJson(finished.markets, existing.markets) &&
      finished.status === existing.status &&
      finished.marketCount === existing.marketCount
      ? existing
      : finished;
  }

  const slimHasFullMarkets =
    Array.isArray(slim.markets) && slim.markets.length > 1;
  const existingHasFullMarkets =
    Array.isArray(existing.markets) && existing.markets.length > 1;

  let nextMarkets = slimHasFullMarkets
    ? slim.markets
    : existingHasFullMarkets
      ? existing.markets
      : (slim.markets ?? existing.markets);

  if (!slimHasFullMarkets && existingHasFullMarkets) {
    const slimResGroup = slim.markets?.find(
      (g) => g.key === "result" || g.key === "1x2"
    );
    if (slimResGroup) {
      nextMarkets = existing.markets.map((group) =>
        group.key === "result" || group.key === "1x2" ? slimResGroup : group
      );
    } else if (slim.status === "live" && Array.isArray(slim.markets)) {
      nextMarkets = existing.markets.filter(
        (group) => group.key !== "result" && group.key !== "1x2"
      );
    } else if (
      existing.oddsHome !== slim.oddsHome ||
      existing.oddsDraw !== slim.oddsDraw ||
      existing.oddsAway !== slim.oddsAway
    ) {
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

  const merged: ClientMatch = {
    ...existing,
    ...slim,
    markets: nextMarkets,
    marketCount:
      slim.marketCount ??
      existing.marketCount ??
      (Array.isArray(nextMarkets) ? nextMarkets.length : 0),
    realStats: slim.realStats ?? existing.realStats,
    ...(slim.telemetry
      ? { telemetry: slim.telemetry }
      : existing.telemetry && slim.status === "live"
        ? { telemetry: existing.telemetry }
        : {}),
  };

  // Idempotence : si le résultat est structurellement identique à la fiche
  // existante, on retourne la même référence → aucun re-render inutile.
  if (
    merged.status === existing.status &&
    merged.homeScore === existing.homeScore &&
    merged.awayScore === existing.awayScore &&
    merged.minute === existing.minute &&
    merged.oddsHome === existing.oddsHome &&
    merged.oddsDraw === existing.oddsDraw &&
    merged.oddsAway === existing.oddsAway &&
    merged.suspended === existing.suspended &&
    deepEqualJson(merged.markets, existing.markets) &&
    deepEqualJson(merged.realStats ?? null, existing.realStats ?? null)
  ) {
    return existing;
  }
  return merged;
}

/**
 * Fusionne un snapshot léger `MATCHES_SNAPSHOT` (PartyKit) dans le cache `matches` complet
 * en préservant les groupes de marchés détaillés (`markets`) déjà chargés pour chaque match.
 */
export function mergeSlimIntoFullMatches(
  prevMatches: ClientMatch[] | undefined,
  slimList: ClientMatch[]
): {
  merged: ClientMatch[];
  hasNewMatch: boolean;
  needsFullMarkets: boolean;
  newlyFinishedIds: number[];
} {
  if (!prevMatches || prevMatches.length === 0) {
    const needsFullMarkets = slimList.some(
      (m) =>
        m.status !== "finished" &&
        (m.marketCount ?? 0) > 1 &&
        (m.markets?.length ?? 0) <= 1
    );
    return {
      merged: slimList,
      hasNewMatch: slimList.length > 0,
      needsFullMarkets: slimList.length > 0 || needsFullMarkets,
      newlyFinishedIds: [],
    };
  }

  const prevById = new Map<number, ClientMatch>();
  for (const m of prevMatches) {
    prevById.set(m.id, m);
  }

  let hasNewMatch = false;
  let needsFullMarkets = false;
  const newlyFinishedIds: number[] = [];

  const merged = slimList.map((slim) => {
    const existing = prevById.get(slim.id);
    if (!existing) {
      hasNewMatch = true;
      if (
        slim.status !== "finished" &&
        (slim.marketCount ?? 0) > 1 &&
        (slim.markets?.length ?? 0) <= 1
      ) {
        needsFullMarkets = true;
      }
      return slim;
    }
    if (existing.status !== "finished" && slim.status === "finished") {
      newlyFinishedIds.push(slim.id);
    }

    const combined = mergeSingleSlimIntoFullMatch(existing, slim);
    if (
      combined.status !== "finished" &&
      (combined.marketCount ?? 0) > 1 &&
      (combined.markets?.length ?? 0) <= 1
    ) {
      needsFullMarkets = true;
    }
    return combined;
  });

  return { merged, hasNewMatch, needsFullMarkets, newlyFinishedIds };
}

/* ============================================================================
 *  SOURCE DE VÉRITÉ UNIQUE PAR SÉLECTION
 *  Toute écriture d'une fiche match passe par ces deux helpers : la valeur
 *  d'une sélection est la même sur la liste, le détail, le betslip et les
 *  pages qui l'affichent — et aucune réponse plus ancienne n'écrase une
 *  valeur plus récente.
 * ========================================================================== */

interface MatchPayload {
  match: ClientMatch;
  serverTime?: string;
}

interface MatchesPayload {
  matches: ClientMatch[];
  serverTime?: string;
}

function newerOrEqual(a?: string, b?: string): boolean {
  if (!a) return true; // sans horodatage : on suppose récent
  if (!b) return true;
  const am = Date.parse(a);
  const bm = Date.parse(b);
  if (!Number.isFinite(am)) return true;
  if (!Number.isFinite(bm)) return false;
  return am >= bm;
}

/**
 * Écrit une fiche match dans les DEUX caches (`matchDetail(id)` et l'entrée
 * correspondante de `matches`) en respectant la fraîcheur `serverTime`.
 * N'écrase jamais une valeur plus récente déjà en cache.
 */
export function writeMatchEverywhere(
  queryClient: QueryClient,
  incoming: MatchPayload
): void {
  const { match, serverTime } = incoming;
  if (!match || typeof match.id !== "number") return;

  // --- Fiche détail ---
  const detailKey = pulseQueryKeys.matchDetail(match.id);
  const prevDetail = queryClient.getQueryData<MatchPayload>(detailKey);
  if (prevDetail) {
    if (newerOrEqual(serverTime, prevDetail.serverTime)) {
      const next: MatchPayload = { match, serverTime: serverTime ?? prevDetail.serverTime };
      // setQueryData = structural sharing (TanStack) : référence stable si identique.
      if (!deepEqualJson(next.match, prevDetail.match)) {
        queryClient.setQueryData(detailKey, next);
      }
    }
  }

  // --- Entrée de la liste ---
  const listKey = pulseQueryKeys.matches;
  const prevList = queryClient.getQueryData<MatchesPayload>(listKey);
  if (prevList?.matches) {
    const idx = prevList.matches.findIndex((m) => m.id === match.id);
    if (idx >= 0) {
      const prevEntry = prevList.matches[idx];
      const listAt = prevList.serverTime;
      if (newerOrEqual(serverTime, listAt) && !deepEqualJson(prevEntry, match)) {
        const matches = prevList.matches.slice();
        matches[idx] = match;
        queryClient.setQueryData<MatchesPayload>(listKey, {
          ...prevList,
          matches,
          serverTime: newerOrEqual(serverTime, listAt) ? (serverTime ?? listAt) : listAt,
        });
      }
    }
  }

  // --- Slim partagé (même structure que la liste) ---
  const slimKey = pulseQueryKeys.matchesSlim;
  const prevSlim = queryClient.getQueryData<MatchesPayload>(slimKey);
  if (prevSlim?.matches) {
    const idx = prevSlim.matches.findIndex((m) => m.id === match.id);
    if (idx >= 0 && newerOrEqual(serverTime, prevSlim.serverTime)) {
      const prevEntry = prevSlim.matches[idx];
      if (!deepEqualJson(prevEntry, match)) {
        const matches = prevSlim.matches.slice();
        matches[idx] = match;
        queryClient.setQueryData<MatchesPayload>(slimKey, {
          ...prevSlim,
          matches,
          serverTime: serverTime ?? prevSlim.serverTime,
        });
      }
    }
  }
}

/**
 * À l'arrivée d'une réponse de liste : pour chaque match qui possède une fiche
 * détail AU MOINS aussi récente que la réponse, on conserve l'entrée du détail
 * (la liste ne doit jamais régresser vers une valeur plus ancienne).
 */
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
      pulseQueryKeys.matchDetail(m.id)
    );
    if (!detail?.match) return m;
    if (!newerOrEqual(detail.serverTime, payload.serverTime)) return m;
    if (deepEqualJson(detail.match, m)) return m;
    changed = true;
    return detail.match;
  });
  return changed ? { ...payload, matches } : payload;
}
