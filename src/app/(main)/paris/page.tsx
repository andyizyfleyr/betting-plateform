"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, RefreshCw, Search, TicketX, X } from "lucide-react";
import { api, type ClientBet } from "@/lib/api";
import { BetTicket } from "@/components/bet-ticket";
import { ShareTicketModal } from "@/components/share-ticket-modal";
import { SwipeToDelete } from "@/components/swipe-to-delete";
import { FilterDropdownRow } from "@/components/filter-dropdown-row";
import {
  InfiniteScrollSentinel,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { TicketSkeleton } from "@/components/pulse-skeleton";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "@/components/providers";
import { pulseQueryKeys } from "@/lib/query-client";
import { getAdaptiveIntervalMs, useNetworkQuality } from "@/lib/network-saver";
import { cn, eur } from "@/lib/format";

type Tab = "ongoing" | "finished";
type OutcomeFilter = "all" | "won" | "lost" | "void";
type KindFilter = "all" | "simple" | "combo";

const POLL_LIVE_MS = 2_500;
const POLL_PENDING_MS = 5_000;
const POLL_IDLE_MS = 15_000;

function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const sod = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((sod(now) - sod(d)) / 86_400_000);
  if (diff === 0) return "Aujourd'hui";
  if (diff === 1) return "Hier";
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" as const } : {}),
  }).format(d);
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function settledOrPlacedIso(b: ClientBet): string {
  return b.status !== "pending" && b.settledAt ? b.settledAt : b.placedAt;
}

export default function ParisPage() {
  const queryClient = useQueryClient();
  const { betsVersion, user, setBalance, toast } = useApp();
  const { isOffline, isConstrained } = useNetworkQuality();
  const livePollMs = getAdaptiveIntervalMs(POLL_LIVE_MS, isConstrained);
  const pendingPollMs = getAdaptiveIntervalMs(POLL_PENDING_MS, isConstrained);
  const idlePollMs = getAdaptiveIntervalMs(POLL_IDLE_MS, isConstrained);
  const [sharingBet, setSharingBet] = useState<ClientBet | null>(null);

  // Les paris actifs restent réactifs sans retransférer l'historique à chaque tick.
  // Maintient un rafraîchissement continu (3.5 s en live pour le Cash Out, 6 s en avant-match, 18 s au repos).
  const allBetsQuery = useQuery({
    queryKey: [...pulseQueryKeys.userBets(user?.id, "ongoing"), betsVersion],
    queryFn: () => api.bets("ongoing"),
    enabled: !isOffline,
    staleTime: 1_500,
    refetchInterval: (q) => {
      if (isOffline) return false;
      const currentBets = q.state.data?.bets;
      const anyPending = Boolean(
        currentBets?.some((b) => b.status === "pending")
      );
      if (!anyPending) return idlePollMs;
      const livePending = Boolean(
        currentBets?.some(
          (b) =>
            b.status === "pending" &&
            (b.matchStatus === "live" ||
              b.legs?.some((l) => l.matchStatus === "live"))
        )
      );
      return livePending ? livePollMs : pendingPollMs;
    },
    refetchIntervalInBackground: false,
  });

  const finishedQuery = useInfiniteQuery({
    queryKey: [...pulseQueryKeys.userBets(user?.id, "finished"), betsVersion, "paged"],
    queryFn: ({ pageParam }) => api.finishedBetsPage(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !isOffline,
    staleTime: 30_000,
    refetchIntervalInBackground: false,
  });
  const previousPending = useRef<{ user: number | undefined; ids: Set<string> } | null>(null);
  const refetchFinished = finishedQuery.refetch;
  useEffect(() => {
    if (!allBetsQuery.data) return;
    const ids = new Set(allBetsQuery.data.bets.map(b => `${b.kind}:${b.id}`));
    const previous = previousPending.current;
    previousPending.current = { user: user?.id, ids };
    if (previous && previous.user === user?.id && [...previous.ids].some(id => !ids.has(id))) {
      void refetchFinished();
    }
  }, [allBetsQuery.data, user?.id, refetchFinished]);

  useEffect(() => {
    if (typeof allBetsQuery.data?.balance === "number") {
      setBalance(allBetsQuery.data.balance);
    }
  }, [allBetsQuery.data?.balance, setBalance]);

  const bets = useMemo(() => {
    if ((!allBetsQuery.data && !allBetsQuery.isError) || (!finishedQuery.data && !finishedQuery.isError)) return null;
    if (!allBetsQuery.data && !finishedQuery.data) return [];
    const byId = new Map<string, ClientBet>();
    const sources = [
      { at: allBetsQuery.dataUpdatedAt, bets: allBetsQuery.data?.bets ?? [] },
      { at: finishedQuery.dataUpdatedAt, bets: finishedQuery.data?.pages.flatMap(page => page.bets) ?? [] },
    ].sort((a, b) => a.at - b.at);
    // En cas de réouverture ou de règlement simultané, le snapshot le plus récent gagne.
    for (const source of sources) for (const b of source.bets) byId.set(`${b.kind}:${b.id}`, b);
    return [...byId.values()];
  }, [allBetsQuery.data, allBetsQuery.dataUpdatedAt, allBetsQuery.isError, finishedQuery.data, finishedQuery.dataUpdatedAt, finishedQuery.isError]);

  const loadError =
    (!allBetsQuery.data && allBetsQuery.isError) || (!finishedQuery.data && finishedQuery.isError) || finishedQuery.isFetchNextPageError
      ? "Impossible de charger tous vos paris pour le moment."
      : null;

  const currentUserId = user?.id;
  const handlePullRefresh = useCallback(async () => {
    const [active, finished] = await Promise.allSettled([
      api.bets("ongoing", { forceRefresh: true }),
      api.finishedBetsPage(null, { forceRefresh: true }),
    ]);
    if (active.status === "fulfilled") {
      queryClient.setQueryData([...pulseQueryKeys.userBets(currentUserId, "ongoing"), betsVersion], active.value);
      if (typeof active.value.balance === "number") setBalance(active.value.balance);
    }
    if (finished.status === "fulfilled") {
      queryClient.setQueryData([...pulseQueryKeys.userBets(currentUserId, "finished"), betsVersion, "paged"], { pages: [finished.value], pageParams: [null] });
    }
  }, [betsVersion, currentUserId, queryClient, setBalance]);

  const allBets = useMemo(() => bets ?? [], [bets]);

  // Si aucun pari n'est en cours mais qu'il existe des paris terminés,
  // on bascule automatiquement sur « Terminés » par défaut.
  // Liste fusionnée : les paris en cours d'abord (les plus récents en haut),
  // puis l'historique terminé — une seule liste, aucun onglet.
  const ongoingAll = useMemo(
    () =>
      allBets
        .filter((b) => b.status === "pending")
        .sort(
          (a, b) =>
            new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime() ||
            b.id - a.id
        ),
    [allBets]
  );
  // Les pages API sont déjà ordonnées avec les microsecondes PostgreSQL.
  const finishedAll = useMemo(
    () => allBets.filter((b) => b.status !== "pending"),
    [allBets]
  );
  const mergedBets = useMemo(
    () => [...ongoingAll, ...finishedAll],
    [ongoingAll, finishedAll]
  );

  const handleDeleteBet = useCallback(
    async (id: number) => {
      // Retrait optimiste : la carte disparaît immédiatement (façon grandes plateformes).
      if (user?.id != null) {
        queryClient.setQueriesData(
          { queryKey: pulseQueryKeys.userBets(user.id, "finished") },
          (old: unknown) => {
            if (!old || typeof old !== "object" || !("pages" in old)) return old;
            const q = old as { pages: Array<{ bets?: ClientBet[] } | null> };
            return {
              ...q,
              pages: q.pages.map((p) =>
                p && Array.isArray(p.bets)
                  ? { ...p, bets: p.bets.filter((b) => b.id !== id) }
                  : p
              ),
            };
          }
        );
        queryClient.setQueriesData(
          { queryKey: pulseQueryKeys.userBets(user.id, "ongoing") },
          (old: unknown) => {
            if (!old || typeof old !== "object" || !("bets" in old)) return old;
            const q = old as { bets: ClientBet[] };
            if (!Array.isArray(q.bets)) return old;
            return { ...q, bets: q.bets.filter((b) => b.id !== id) };
          }
        );
      }
      try {
        await api.deleteBet(id);
      } catch {
        toast({
          kind: "error",
          title: "Suppression impossible",
          description: "Le coupon n'a pas pu être supprimé. Réessayez.",
        });
      } finally {
        // rafraîchir toutes les listes de paris de l'utilisateur
        if (user?.id != null) {
          for (const filter of ["ongoing", "finished", "all"] as const) {
            void queryClient.invalidateQueries({
              queryKey: pulseQueryKeys.userBets(user.id, filter),
            });
          }
        }
      }
    },
    [queryClient, user?.id, toast]
  );

  const betsBatch = useInfiniteBatch(mergedBets.length, "all");
  const pagedBets = useMemo(
    () => mergedBets.slice(0, betsBatch.visibleCount),
    [mergedBets, betsBatch.visibleCount]
  );

  // Paris en cours d'abord, puis l'historique groupé par jour.
  const pagedOngoing = useMemo(
    () => pagedBets.filter((b) => b.status === "pending"),
    [pagedBets]
  );
  const finishedGroups = useMemo(() => {
    const map = new Map<string, ClientBet[]>();
    for (const b of pagedBets) {
      if (b.status === "pending") continue;
      const key = dayKey(settledOrPlacedIso(b));
      map.set(key, [...(map.get(key) ?? []), b]);
    }
    return [...map.entries()];
  }, [pagedBets]);

  if (bets === null && !loadError) {
    return <TicketSkeleton />;
  }

  return (
    <PullToRefresh onRefresh={handlePullRefresh} haptics={user?.haptics} skeleton={<TicketSkeleton />}>
    <div className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-1.5 lg:px-0 lg:py-0">
      {/* Liste des tickets */}
      {bets === null ? (
        <TicketSkeleton count={1} />
      ) : loadError ? (
        <div className="mt-8 flex flex-col items-center rounded-2xl border border-amber-500/30 bg-white p-5 text-center shadow-xs">
          <div className="grid h-12 w-12 place-items-center rounded-full bg-amber-500/12 text-amber-600">
            <AlertTriangle className="h-5 w-5" strokeWidth={2.1} />
          </div>
          <p className="mt-3 font-display text-[12px] font-medium text-ink">
            Connexion au serveur interrompue
          </p>
          <p className="mt-1 max-w-[330px] text-[11px] leading-relaxed text-mist">
            {loadError}
          </p>
          <button
            type="button"
            onClick={() => {
              void allBetsQuery.refetch();
              if (finishedQuery.isFetchNextPageError) void finishedQuery.fetchNextPage();
              else void finishedQuery.refetch();
            }}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-full bg-betclic-red px-4 font-display text-[11px] font-medium text-white shadow-xs active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.3} />
            Réessayer
          </button>
        </div>
      ) : mergedBets.length === 0 ? (
        <div className="mt-10 flex flex-col items-center text-center">
          <div className="glass-card grid h-14 w-14 place-items-center rounded-full text-dim">
            <TicketX className="h-6 w-6" strokeWidth={1.8} />
          </div>
          <p className="mt-3 font-display text-[12.5px] font-medium text-ink">
            Aucun pari pour le moment
          </p>
          <p className="mt-1 max-w-[240px] text-[11px] text-dim">
            Choisissez une prédiction ou un match pour placer une mise.
          </p>
        </div>
      ) : (
        <div>
          {pagedOngoing.length > 0 && (
            <div
              className={cn(
                "grid grid-cols-1 items-start gap-3",
                finishedGroups.length > 0 && "mb-4"
              )}
            >
              {pagedOngoing.map((b) => (
                <BetTicket key={`${b.kind}-${b.id}`} bet={b} onShare={setSharingBet} />
              ))}
            </div>
          )}
          {finishedGroups.map(([key, group]) => (
            <div key={key} className="mb-5 last:mb-0">
              <div className="mb-2 flex items-center gap-1.5 px-0.5">
                <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
                <p className="text-[10.5px] font-semibold capitalize text-outer-space">
                  {dayLabel(settledOrPlacedIso(group[0]))}
                </p>
              </div>
              <div className="grid grid-cols-1 items-start gap-3">
                {group.map((b) => (
                  <SwipeToDelete key={`${b.kind}-${b.id}`} onDelete={() => void handleDeleteBet(b.id)}>
                    <BetTicket bet={b} />
                  </SwipeToDelete>
                ))}
              </div>
            </div>
          ))}
          <InfiniteScrollSentinel
            hasMore={betsBatch.hasMore || Boolean(finishedQuery.hasNextPage)}
            isLoadingMore={betsBatch.isLoadingMore || finishedQuery.isFetchingNextPage}
            onLoadMore={() => {
              if (betsBatch.hasMore) betsBatch.loadMore();
              else if (finishedQuery.hasNextPage && !finishedQuery.isFetching) void finishedQuery.fetchNextPage();
            }}
          />
        </div>
      )}

      <ShareTicketModal bet={sharingBet} onClose={() => setSharingBet(null)} />
    </div>
    </PullToRefresh>
  );
}
