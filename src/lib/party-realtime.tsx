"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import PartySocket from "partysocket";
import {
  ApiRequestError,
  api,
  type ClientMatch,
  type ClientMatchHistoryItem,
  type ClientPrediction,
} from "@/lib/api";
import { rememberMatches } from "@/lib/client-entity-cache";
import {
  calibrateServerClockOffset,
  registerLiveClockMatches,
} from "@/lib/live-clock";
import { getAdaptiveIntervalMs, useNetworkQuality } from "@/lib/network-saver";
import {
  mergeSingleSlimIntoFullMatch,
  mergeSlimIntoFullMatches,
  preferFresherDetailCaches,
  preferNewerServerTime,
  pulseQueryKeys,
  writeMatchEverywhere,
} from "@/lib/query-client";

interface RealtimeContextValue {
  /** `true` dès que la connexion WebSocket PartyKit `live-matches` est ouverte */
  wsConnected: boolean;
  /** `true` dès que le salon privé `user-<id>` du joueur est ouvert */
  userWsConnected: boolean;
  /** Indique si PartyKit est activé sur le serveur */
  partyEnabled: boolean;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  wsConnected: false,
  userWsConnected: false,
  partyEnabled: false,
});

export function useRealtimeStatus(): RealtimeContextValue {
  return useContext(RealtimeContext);
}

/**
 * Pont temps réel PartyKit + TanStack Query (Web Next.js) :
 * - Découvre dynamiquement l'hôte PartyKit et le jeton HMAC du joueur via `/api/realtime`.
 * - Maintient le WebSocket `live-matches` (scores, cotes, Cash Out, chronos) et le salon
 *   privé `user-<id>` (solde, paris gagnés/vendus/remboursés) synchronisés avec `QueryClient`.
 * - Coupe automatiquement le polling rapide dès que le WebSocket est actif (`wsConnected = true`),
 *   et bascule sans coupure sur `TanStack Query` en cas d'absence de configuration ou de réseau 3G filtré.
 */
export function PartyRealtimeBridge({
  userId,
  disabled = false,
  onMatchesUpdated,
  children,
}: {
  userId: number | null;
  disabled?: boolean;
  onMatchesUpdated?: (matches: ClientMatch[]) => void;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [wsConnected, setWsConnected] = useState(false);
  const [userWsConnected, setUserWsConnected] = useState(false);
  const lastFullHydrateAtRef = useRef<number>(0);
  const hydratingFullRef = useRef<boolean>(false);
  const onMatchesUpdatedRef = useRef(onMatchesUpdated);
  useEffect(() => {
    onMatchesUpdatedRef.current = onMatchesUpdated;
  }, [onMatchesUpdated]);

  const realtimeQuery = useQuery({
    queryKey: pulseQueryKeys.realtime(userId),
    queryFn: () => api.realtime(),
    enabled: !disabled,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const cfg = realtimeQuery.data;
  const partyHost =
    (cfg?.enabled && cfg.host ? cfg.host : null) ||
    (process.env.NEXT_PUBLIC_PARTYKIT_HOST?.trim() || null);
  const partyProtocol =
    cfg?.protocol ??
    (partyHost &&
    (partyHost.startsWith("localhost") || partyHost.startsWith("127.0.0.1"))
      ? "ws"
      : "wss");
  const partyEnabled = Boolean(!disabled && partyHost);

  // 1) Salon public `live-matches`
  useEffect(() => {
    if (!partyEnabled || !partyHost) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWsConnected(false);
      return;
    }

    const socket = new PartySocket({
      host: partyHost,
      room: cfg?.publicRoom || "live-matches",
      protocol: partyProtocol,
    });

    const WS_SNAPSHOT_LIVENESS_MS = 9_000;
    let lastSnapshotAt = 0;
    let deltaSnapshot: ClientMatch[] | null = null;
    let deltaSequence: number | null = null;
    const requestResync = () => {
      deltaSnapshot = null;
      deltaSequence = null;
      setWsConnected(false);
      try { socket.send(JSON.stringify({ type: "LIVE_RESYNC_V1" })); } catch { /* HTTP reste disponible */ }
    };

    const handleOpen = () => {
      deltaSnapshot = null;
      deltaSequence = null;
      // Les anciens Workers ignorent ce message et continuent leurs snapshots.
      try { socket.send(JSON.stringify({ type: "LIVE_DELTA_V1" })); } catch { /* repli HTTP */ }
    };
    const handleClose = () => {
      deltaSnapshot = null;
      deltaSequence = null;
      lastSnapshotAt = 0;
      setWsConnected(false);
    };

    const livenessTimer = setInterval(() => {
      if (lastSnapshotAt === 0 || Date.now() - lastSnapshotAt > WS_SNAPSHOT_LIVENESS_MS) {
        setWsConnected(false);
      }
    }, 3_000);

    const handleMessage = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") return;
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          matches?: ClientMatch[];
          matchIds?: number[];
          serverTime?: string;
          base?: number;
          seq?: number;
          order?: number[];
        };
        if (msg.type === "MATCHES_DELTA") {
          if (!deltaSnapshot || !Number.isSafeInteger(msg.base) || msg.base !== deltaSequence ||
              !Number.isSafeInteger(msg.seq) || msg.seq !== msg.base! + 1 ||
              !Array.isArray(msg.matches) || !Array.isArray(msg.order)) {
            requestResync();
            return;
          }
          const byId = new Map(deltaSnapshot.map((match) => [match.id, match]));
          for (const match of msg.matches) {
            if (!match || !Number.isSafeInteger(match.id)) { requestResync(); return; }
            byId.set(match.id, match);
          }
          const ids = new Set(msg.order);
          if (ids.size !== msg.order.length || msg.order.some((id) => !byId.has(id))) {
            requestResync();
            return;
          }
          msg.matches = msg.order.map((id) => byId.get(id)!);
          msg.type = "MATCHES_SNAPSHOT";
        }
        if (msg.type === "MATCHES_SNAPSHOT" && Array.isArray(msg.matches) && Number.isSafeInteger(msg.seq)) {
          deltaSnapshot = msg.matches;
          deltaSequence = msg.seq!;
        }

        if (msg.type === "MATCHES_SNAPSHOT" && Array.isArray(msg.matches)) {
          lastSnapshotAt = Date.now();
          setWsConnected(true);
          if (msg.serverTime) {
            calibrateServerClockOffset({ serverTimeIso: msg.serverTime });
          }
          registerLiveClockMatches(msg.matches);

          // Garde de fraîcheur anti-flash : ce snapshot est construit depuis le
          // response-cache (TTL 4 s) et peut arriver APRÈS une réponse HTTP plus
          // récente. On n'écrase jamais une donnée plus neuve (score qui régresse
          // → but qui disparaît 1 s), et on n'applique jamais une liste vide ou
          // réduite par-dessus une liste peuplée (cartes qui disparaissent).
          const snapMs = msg.serverTime ? Date.parse(msg.serverTime) : NaN;
          const isOlderThanCache = (cachedServerTime?: string): boolean => {
            if (!Number.isFinite(snapMs) || !cachedServerTime) return false;
            const cachedMs = Date.parse(cachedServerTime);
            return Number.isFinite(cachedMs) && cachedMs > snapMs;
          };

          const prevSlim = queryClient.getQueryData<{
            matches: ClientMatch[];
            serverTime?: string;
          }>(pulseQueryKeys.matchesSlim);
          const emptyWipe =
            msg.matches.length === 0 && (prevSlim?.matches.length ?? 0) > 0;

          if (!emptyWipe && !isOlderThanCache(prevSlim?.serverTime)) {
            queryClient.setQueryData(pulseQueryKeys.matchesSlim, {
              matches: msg.matches,
              serverTime: msg.serverTime,
            });
          }

          const prevData = queryClient.getQueryData<{
            matches: ClientMatch[];
            serverTime?: string;
          }>(pulseQueryKeys.matches);
          const listFresh =
            !emptyWipe && !isOlderThanCache(prevData?.serverTime);

          const hasActiveMatchesObserver =
            (queryClient
              .getQueryCache()
              .find({ queryKey: pulseQueryKeys.matches })
              ?.getObserversCount() ?? 0) > 0;

          const { merged, hasNewMatch, needsFullMarkets, newlyFinishedIds } =
            mergeSlimIntoFullMatches(prevData?.matches, msg.matches);

          if ((prevData || hasActiveMatchesObserver) && listFresh) {
            queryClient.setQueryData<{
              matches: ClientMatch[];
              serverTime?: string;
            }>(pulseQueryKeys.matches, {
              matches: merged,
              serverTime: msg.serverTime ?? prevData?.serverTime,
            });
          }

          // Synchronise toujours `feedMatches` (mobile `< lg` et desktop `>= lg`) pour les modales,
          // le panier `/betslip`, le tiroir combiné et la feuille de marchés.
          if (listFresh) {
            onMatchesUpdatedRef.current?.(merged);
            rememberMatches(merged);
          }

          let anyLiveSignalChanged = listFresh && newlyFinishedIds.length > 0;

          // Met aussi à jour instantanément toute fiche détail `/matchs/[id]` en cache
          // et relance immédiatement `/api/matches/[id]` si une cote/score bouge pendant qu'elle est ouverte
          for (const slim of msg.matches) {
            const detailKey = pulseQueryKeys.matchDetail(slim.id);
            const prevDetail = queryClient.getQueryData<{
              match: ClientMatch;
              serverTime?: string;
            }>(detailKey);

            if (!prevDetail) continue;
            // Snapshot plus ancien que la fiche détail (HTTP fraîche) : ne pas écraser.
            if (isOlderThanCache(prevDetail.serverTime)) continue;
            const prevM = prevDetail.match;
            const detailChanged =
              prevM.status !== slim.status ||
              prevM.homeScore !== slim.homeScore ||
              prevM.awayScore !== slim.awayScore ||
              prevM.redHome !== slim.redHome ||
              prevM.redAway !== slim.redAway ||
              prevM.suspended !== slim.suspended ||
              prevM.oddsHome !== slim.oddsHome ||
              prevM.oddsDraw !== slim.oddsDraw ||
              prevM.oddsAway !== slim.oddsAway;

            if (
              prevM.status !== slim.status ||
              prevM.homeScore !== slim.homeScore ||
              prevM.awayScore !== slim.awayScore ||
              prevM.suspended !== slim.suspended
            ) {
              anyLiveSignalChanged = true;
            }

            queryClient.setQueryData<{
              match: ClientMatch;
              serverTime?: string;
            }>(detailKey, {
              match: mergeSingleSlimIntoFullMatch(prevM, slim),
              serverTime: msg.serverTime ?? prevDetail.serverTime,
            });

            if (detailChanged) {
              const hasDetailObserver =
                (queryClient
                  .getQueryCache()
                  .find({ queryKey: detailKey })
                  ?.getObserversCount() ?? 0) > 0;
              if (hasDetailObserver) {
                void queryClient.invalidateQueries({ queryKey: detailKey });
              }
            }
          }

          if (anyLiveSignalChanged && userId) {
            void queryClient.invalidateQueries({
              queryKey: ["bets", userId],
            });
          }

          if (
            hasActiveMatchesObserver &&
            listFresh &&
            (!prevData || hasNewMatch || needsFullMarkets)
          ) {
            void queryClient.invalidateQueries({
              queryKey: pulseQueryKeys.matches,
            });
            const now = Date.now();
            if (
              !hydratingFullRef.current &&
              now - lastFullHydrateAtRef.current >= 4_000
            ) {
              hydratingFullRef.current = true;
              lastFullHydrateAtRef.current = now;
              void queryClient
                .fetchQuery({
                  queryKey: pulseQueryKeys.matches,
                  queryFn: async () =>
                    preferNewerServerTime(
                      queryClient.getQueryData<{
                        matches: ClientMatch[];
                        serverTime?: string;
                      }>(pulseQueryKeys.matches),
                      await api.matches(),
                    ),
                  staleTime: 2_000,
                })
                .then((fullRes) => {
                  if (fullRes?.matches) {
                    rememberMatches(fullRes.matches);
                    onMatchesUpdatedRef.current?.(fullRes.matches);
                  }
                })
                .catch(() => undefined)
                .finally(() => {
                  hydratingFullRef.current = false;
                });
            }
          }
          if (newlyFinishedIds.length > 0) {
            void queryClient.invalidateQueries({
              queryKey: pulseQueryKeys.matchHistory,
            });
          }
          return;
        }

        if (msg.type === "MATCHES_INVALIDATE") {
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.matches,
          });
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.matchesSlim,
          });
          if (Array.isArray(msg.matchIds)) {
            for (const mid of msg.matchIds) {
              void queryClient.invalidateQueries({
                queryKey: pulseQueryKeys.matchDetail(mid),
              });
            }
          } else {
            void queryClient.invalidateQueries({
              queryKey: ["matches", "detail"],
            });
          }
          return;
        }

        if (msg.type === "PREDICTIONS_INVALIDATE") {
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.predictionsCatalog,
          });
          return;
        }

        if (msg.type === "USER_PULSE_INVALIDATE" && userId) {
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.userPulse(userId),
          });
          void queryClient.invalidateQueries({
            queryKey: ["bets", userId],
          });
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    socket.addEventListener("open", handleOpen);
    socket.addEventListener("close", handleClose);
    socket.addEventListener("error", handleClose);
    socket.addEventListener("message", handleMessage);

    return () => {
      clearInterval(livenessTimer);
      setWsConnected(false);
      socket.removeEventListener("open", handleOpen);
      socket.removeEventListener("close", handleClose);
      socket.removeEventListener("error", handleClose);
      socket.removeEventListener("message", handleMessage);
      socket.close();
    };
  }, [
    cfg?.publicRoom,
    partyEnabled,
    partyHost,
    partyProtocol,
    queryClient,
    userId,
  ]);

  // 2) Salon privé authentifié `user-<id>`
  useEffect(() => {
    if (
      !partyEnabled ||
      !partyHost ||
      !userId ||
      !cfg?.userRoom ||
      !cfg?.userToken
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUserWsConnected(false);
      return;
    }

    const userSocket = new PartySocket({
      host: partyHost,
      room: cfg.userRoom,
      protocol: partyProtocol,
      query: { token: cfg.userToken },
    });

    const handleOpen = () => setUserWsConnected(true);
    const handleClose = () => setUserWsConnected(false);
    const handleMessage = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === "USER_PULSE_INVALIDATE") {
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.userPulse(userId),
          });
          void queryClient.invalidateQueries({
            queryKey: ["bets", userId],
          });
          void queryClient.invalidateQueries({
            queryKey: pulseQueryKeys.myPredictionBets(userId),
          });
        }
      } catch {
        /* ignore */
      }
    };

    userSocket.addEventListener("open", handleOpen);
    userSocket.addEventListener("close", handleClose);
    userSocket.addEventListener("error", handleClose);
    userSocket.addEventListener("message", handleMessage);

    return () => {
      setUserWsConnected(false);
      userSocket.removeEventListener("open", handleOpen);
      userSocket.removeEventListener("close", handleClose);
      userSocket.removeEventListener("error", handleClose);
      userSocket.removeEventListener("message", handleMessage);
      userSocket.close();
    };
  }, [
    cfg?.userRoom,
    cfg?.userToken,
    partyEnabled,
    partyHost,
    partyProtocol,
    queryClient,
    userId,
  ]);

  const ctxValue = useMemo<RealtimeContextValue>(
    () => ({
      wsConnected,
      userWsConnected,
      partyEnabled,
    }),
    [partyEnabled, userWsConnected, wsConnected]
  );

  return (
    <RealtimeContext.Provider value={ctxValue}>
      {children}
    </RealtimeContext.Provider>
  );
}

/* ============================================================================
 *  HOOKS TANSTACK QUERY PARTAGÉS (AVEC BASCULE AUTOMATIQUE WEBSOCKET / POLLING)
 * ============================================================================ */

export async function forceRefreshMatchesFeed(
  queryClient: QueryClient
): Promise<{ matches: ClientMatch[]; serverTime?: string }> {
  const res = await api.matches({ forceRefresh: true });
  const fresh = preferFresherDetailCaches(queryClient, res);
  queryClient.setQueryData(pulseQueryKeys.matches, fresh);
  queryClient.setQueryData(pulseQueryKeys.matchesSlim, fresh);
  return fresh;
}

export async function forceRefreshMatchesSlimFeed(
  queryClient: QueryClient
): Promise<{ matches: ClientMatch[]; serverTime?: string }> {
  const res = await api.matchesSlim({ forceRefresh: true });
  const fresh = preferNewerServerTime(
    queryClient.getQueryData<{
      matches: ClientMatch[];
      serverTime?: string;
    }>(pulseQueryKeys.matchesSlim),
    res
  );
  queryClient.setQueryData(pulseQueryKeys.matchesSlim, fresh);
  return fresh;
}

export async function forceRefreshMatchDetail(
  queryClient: QueryClient,
  matchId: number
): Promise<{ match: ClientMatch; serverTime?: string }> {
  const res = await api.matchById(matchId, { forceRefresh: true });
  queryClient.setQueryData(pulseQueryKeys.matchDetail(matchId), res);
  if (res?.match) writeMatchEverywhere(queryClient, res);
  return res;
}

export async function forceRefreshMatchHistory(
  queryClient: QueryClient,
  focusedMatchId?: number
): Promise<{
  matches: ClientMatchHistoryItem[];
  focusedMatch: ClientMatchHistoryItem | null;
  serverTime?: string;
}> {
  const base = await api.matchHistory(undefined, { forceRefresh: true });
  queryClient.setQueryData(pulseQueryKeys.matchHistory, base);
  if (focusedMatchId && focusedMatchId > 0) {
    const inBase = base.matches.find((m) => m.id === focusedMatchId) ?? null;
    if (!inBase) {
      const focused = await api.matchHistory(focusedMatchId, {
        forceRefresh: true,
      });
      queryClient.setQueryData(
        pulseQueryKeys.matchHistoryFocused(focusedMatchId),
        focused
      );
      return focused;
    }
  }
  return base;
}

export async function forceRefreshPredictionsCatalog(
  queryClient: QueryClient
): Promise<{ questions: ClientPrediction[]; serverTime?: string }> {
  const res = await api.predictionsCatalog({ forceRefresh: true });
  queryClient.setQueryData(pulseQueryKeys.predictionsCatalog, res);
  return res;
}

export function useMatchesFeedQuery(options?: {
  enabled?: boolean;
  baseFallbackIntervalMs?: number;
  initialMatches?: ClientMatch[];
}) {
  const { wsConnected } = useRealtimeStatus();
  const { isConstrained, isOffline } = useNetworkQuality();
  const queryClient = useQueryClient();
  const baseMs = options?.baseFallbackIntervalMs ?? 5_000;
  const fallbackMs = getAdaptiveIntervalMs(baseMs, isConstrained);
  const wsFullSyncMs = getAdaptiveIntervalMs(12_000, isConstrained);

  return useQuery({
    queryKey: pulseQueryKeys.matches,
    // Garde `serverTime` : une réponse plus ancienne résolue après un snapshot WS
    // plus récent ne doit pas écraser le cache (course → flash de score).
    queryFn: async () =>
      preferFresherDetailCaches(
        queryClient,
        preferNewerServerTime(
          queryClient.getQueryData<{
            matches: ClientMatch[];
            serverTime?: string;
          }>(pulseQueryKeys.matches),
          await api.matches(),
        ),
      ),
    enabled: (options?.enabled ?? true) && !isOffline,
    initialData:
      options?.initialMatches && options.initialMatches.length > 0
        ? { matches: options.initialMatches }
        : undefined,
    initialDataUpdatedAt:
      options?.initialMatches && options.initialMatches.length > 0
        ? () => Date.now() - 2_000
        : undefined,
    // Même quand le flux WebSocket slim (1X2/score/minute) est actif, resynchronise
    // les 18 marchés secondaires toutes les 12 s (et bascule à 5 s hors WS).
    refetchInterval: (q) => {
      const base = wsConnected ? wsFullSyncMs : fallbackMs;
      const failures = q.state.fetchFailureCount;
      // Backoff exponentiel sur erreurs (idem Providers) : ×2 par échec,30 s max.
      if (failures <= 0) return base;
      return Math.min(base * 2 ** Math.min(failures, 5), 30_000);
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * Variante légère du flux liste : `/api/matches/slim` ne transporte que le
 * groupe 1X2 + `marketCount`, au lieu des 18–19 marchés de chaque match.
 * La fiche `/matchs/[id]` et la feuille de marchés chargent le détail complet.
 */
export function useMatchesSlimFeedQuery(options?: {
  enabled?: boolean;
  baseFallbackIntervalMs?: number;
  initialMatches?: ClientMatch[];
}) {
  const { wsConnected } = useRealtimeStatus();
  const { isConstrained, isOffline } = useNetworkQuality();
  const queryClient = useQueryClient();
  const baseMs = options?.baseFallbackIntervalMs ?? 5_000;
  const fallbackMs = getAdaptiveIntervalMs(baseMs, isConstrained);
  const wsSlimSyncMs = getAdaptiveIntervalMs(10_000, isConstrained);

  return useQuery({
    queryKey: pulseQueryKeys.matchesSlim,
    queryFn: async () =>
      preferNewerServerTime(
        queryClient.getQueryData<{
          matches: ClientMatch[];
          serverTime?: string;
        }>(pulseQueryKeys.matchesSlim),
        await api.matchesSlim(),
      ),
    enabled: (options?.enabled ?? true) && !isOffline,
    initialData:
      options?.initialMatches && options.initialMatches.length > 0
        ? { matches: options.initialMatches }
        : undefined,
    initialDataUpdatedAt:
      options?.initialMatches && options.initialMatches.length > 0
        ? () => Date.now() - 2_000
        : undefined,
    refetchInterval: (q) => {
      const base = wsConnected ? wsSlimSyncMs : fallbackMs;
      const failures = q.state.fetchFailureCount;
      if (failures <= 0) return base;
      return Math.min(base * 2 ** Math.min(failures, 5), 30_000);
    },
    refetchIntervalInBackground: false,
  });
}

export function useMatchDetailQuery(
  matchId: number,
  options?: {
    enabled?: boolean;
    initialMatch?: ClientMatch | null;
    isFinished?: boolean;
  }
) {
  const { isConstrained, isOffline } = useNetworkQuality();
  const queryClient = useQueryClient();
  const detailIntervalMs = getAdaptiveIntervalMs(5_000, isConstrained);
  const initialIsSlim =
    Boolean(options?.initialMatch) &&
    options?.initialMatch?.status !== "finished" &&
    (options?.initialMatch?.markets?.length ?? 0) <= 1;

  return useQuery({
    queryKey: pulseQueryKeys.matchDetail(matchId),
    // Garde `serverTime` : ne jamais écraser une fiche plus récente (anti-flash but).
    queryFn: async () => {
      const payload = preferNewerServerTime(
        queryClient.getQueryData<{
          match: ClientMatch;
          serverTime?: string;
        }>(pulseQueryKeys.matchDetail(matchId)),
        await api.matchById(matchId),
      );
      // Source unique : la fiche fraîche est propagée à la liste pour que la
      // même sélection affiche la même valeur sur toutes les pages.
      if (payload?.match) writeMatchEverywhere(queryClient, payload);
      return payload;
    },
    enabled:
      (options?.enabled ?? true) &&
      Number.isInteger(matchId) &&
      matchId > 0 &&
      !isOffline,
    initialData: options?.initialMatch
      ? { match: options.initialMatch }
      : undefined,
    initialDataUpdatedAt: options?.initialMatch
      ? initialIsSlim
        ? 0
        : () => Date.now() - 2_000
      : undefined,
    retry: (failureCount, err) => {
      if (
        err instanceof ApiRequestError &&
        (err.status === 404 || err.status === 400)
      ) {
        return false;
      }
      return failureCount < 2;
    },
    // Rafraîchit toujours `/api/matches/[id]` (~3 Ko) toutes les 5 s pour maintenir
    // les 19 marchés complets, les stats réelles et la télémétrie 2D en direct.
    refetchInterval: options?.isFinished ? false : detailIntervalMs,
    refetchIntervalInBackground: false,
  });
}

export function usePredictionsCatalogQuery(options?: {
  enabled?: boolean;
  initialQuestions?: ClientPrediction[];
}) {
  const { isConstrained, isOffline } = useNetworkQuality();
  const intervalMs = getAdaptiveIntervalMs(15_000, isConstrained);

  return useQuery({
    queryKey: pulseQueryKeys.predictionsCatalog,
    queryFn: () => api.predictionsCatalog(),
    enabled: (options?.enabled ?? true) && !isOffline,
    initialData:
      options?.initialQuestions && options.initialQuestions.length > 0
        ? { questions: options.initialQuestions }
        : undefined,
    initialDataUpdatedAt:
      options?.initialQuestions && options.initialQuestions.length > 0
        ? () => Date.now() - 3_000
        : undefined,
    refetchInterval: intervalMs,
    refetchIntervalInBackground: false,
  });
}

export function useMatchHistoryQuery(options?: {
  enabled?: boolean;
  initialHistory?: ClientMatchHistoryItem[];
}) {
  const { isConstrained, isOffline } = useNetworkQuality();
  const intervalMs = getAdaptiveIntervalMs(10_000, isConstrained);

  return useQuery({
    queryKey: pulseQueryKeys.matchHistory,
    queryFn: () => api.matchHistory(),
    enabled: (options?.enabled ?? true) && !isOffline,
    initialData:
      options?.initialHistory && options.initialHistory.length > 0
        ? { matches: options.initialHistory, focusedMatch: null }
        : undefined,
    initialDataUpdatedAt:
      options?.initialHistory && options.initialHistory.length > 0
        ? () => Date.now() - 3_000
        : undefined,
    refetchInterval: intervalMs,
    refetchIntervalInBackground: false,
  });
}
