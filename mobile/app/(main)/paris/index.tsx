import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  AlertTriangle,
  ArrowRight,
  Lock,
  RefreshCw,
  Search,
  TicketX,
  X,
} from "lucide-react-native";
import { BetTicket } from "@/components/bet-ticket";
import { SwipeToDelete } from "@/components/swipe-to-delete";
import { FilterDropdownRow } from "@/components/filter-dropdown-row";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { TicketSkeleton } from "@/components/pulse-skeleton";
import {
  InfiniteScrollLoader,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShareTicketModal } from "@/components/share-ticket-modal";
import { useApp } from "@/context/app-context";
import { api, type UnifiedBet } from "@/lib/api";
import { eur, formatDayHeading } from "@/lib/format";
import { mobileQueryKeys } from "@/lib/query-client";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

const POLL_LIVE = 9_000;
const POLL_PENDING = 25_000;
const POLL_IDLE = 45_000;

type Tab = "ongoing" | "finished";
type KindFilter = "all" | "simple" | "combo";
type OutcomeFilter = "all" | "won" | "lost" | "void";

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const label = formatDayHeading(iso);
  return date.getFullYear() !== new Date().getFullYear() ? `${label} ${date.getFullYear()}` : label;
}

function betDecisionTimestamp(b: UnifiedBet): number {
  const iso = b.status === "pending" ? b.placedAt : (b.settledAt ?? b.placedAt);
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}

function matchesSearch(b: UnifiedBet, qNorm: string): boolean {
  if (!qNorm) return true;
  if (
    b.title.toLowerCase().includes(qNorm) ||
    b.subtitle.toLowerCase().includes(qNorm) ||
    b.selectionLabel.toLowerCase().includes(qNorm)
  ) {
    return true;
  }
  if (
    b.kind === "combo" &&
    b.legs?.some(
      (l) =>
        l.title.toLowerCase().includes(qNorm) ||
        l.league.toLowerCase().includes(qNorm) ||
        l.selectionLabel.toLowerCase().includes(qNorm)
    )
  ) {
    return true;
  }
  return false;
}

export default function ParisScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { authReady, sessionRestoring, user, betsVersion, setBalance, dataSaverMode, toast } =
    useApp();

  const [refreshing, setRefreshing] = useState(false);

  const [tabChoice, setTabChoice] = useState<Tab | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>("all");
  const [query, setQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<TextInput | null>(null);

  const betsQuery = useQuery({
    queryKey: [...mobileQueryKeys.userBets(user?.id, "ongoing"), betsVersion],
    queryFn: () => api.bets.list("ongoing"),
    enabled: Boolean(user) || sessionRestoring,
    staleTime: 1_500,
    refetchInterval: (q) => {
      const currentBets = q.state.data?.bets;
      const livePending = Boolean(
        currentBets?.some(
          (b) =>
            b.status === "pending" &&
            (b.matchStatus === "live" ||
              b.legs?.some((l) => l.matchStatus === "live"))
        )
      );
      const anyPending = Boolean(
        currentBets?.some((b) => b.status === "pending")
      );
      const base = livePending
        ? POLL_LIVE
        : anyPending
          ? POLL_PENDING
          : POLL_IDLE;
      return Math.round(base * (dataSaverMode ? 2.2 : 1));
    },
    refetchIntervalInBackground: false,
  });

  const finishedQuery = useInfiniteQuery({
    queryKey: [...mobileQueryKeys.userBets(user?.id, "finished"), betsVersion, "paged"],
    queryFn: ({ pageParam }) => api.bets.finishedPage(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(user) || sessionRestoring,
    staleTime: 30_000,
    refetchIntervalInBackground: false,
  });
  const previousPending = useRef<{ user: number | undefined; ids: Set<string> } | null>(null);
  const refetchFinished = finishedQuery.refetch;
  useEffect(() => {
    if (!betsQuery.data) return;
    const ids = new Set(betsQuery.data.bets.map(b => `${b.kind}:${b.id}`));
    const previous = previousPending.current;
    previousPending.current = { user: user?.id, ids };
    if (previous && previous.user === user?.id && [...previous.ids].some(id => !ids.has(id))) {
      void refetchFinished();
    }
  }, [betsQuery.data, user?.id, refetchFinished]);

  useEffect(() => {
    if (betsQuery.data?.balance != null) {
      setBalance(betsQuery.data.balance);
    }
  }, [betsQuery.data?.balance, setBalance]);

  const bets = useMemo(() => {
    if ((!betsQuery.data && !betsQuery.isError) || (!finishedQuery.data && !finishedQuery.isError)) return null;
    if (!betsQuery.data && !finishedQuery.data) return [];
    const byId = new Map<string, UnifiedBet>();
    const sources = [
      { at: betsQuery.dataUpdatedAt, bets: betsQuery.data?.bets ?? [] },
      { at: finishedQuery.dataUpdatedAt, bets: finishedQuery.data?.pages.flatMap(page => page.bets) ?? [] },
    ].sort((a, b) => a.at - b.at);
    for (const source of sources) for (const b of source.bets) byId.set(`${b.kind}:${b.id}`, b);
    return [...byId.values()];
  }, [betsQuery.data, betsQuery.dataUpdatedAt, betsQuery.isError, finishedQuery.data, finishedQuery.dataUpdatedAt, finishedQuery.isError]);

  const loadError =
    (!betsQuery.data && betsQuery.isError) || (!finishedQuery.data && finishedQuery.isError) || finishedQuery.isFetchNextPageError
      ? "Impossible de charger tous vos paris."
      : null;

  const onRefresh = useCallback(async () => {
    // Refresh manuel : purge des ghosts (le serveur fait foi).
    ongoingGhostRef.current = [];
    ongoingPrevRef.current = [];
    setRefreshing(true);
    try {
      const [active, finished] = await Promise.allSettled([
        api.bets.list("ongoing", { forceRefresh: true }),
        api.bets.finishedPage(null, { forceRefresh: true }),
      ]);
      if (active.status === "fulfilled") {
        queryClient.setQueryData([...mobileQueryKeys.userBets(user?.id, "ongoing"), betsVersion], active.value);
        if (active.value.balance != null) setBalance(active.value.balance);
      }
      if (finished.status === "fulfilled") {
        queryClient.setQueryData([...mobileQueryKeys.userBets(user?.id, "finished"), betsVersion, "paged"], { pages: [finished.value], pageParams: [null] });
      }
      if (active.status === "fulfilled" || finished.status === "fulfilled") {
        toast({ kind: "success", title: "Actualisé" });
      }
    } finally {
      setRefreshing(false);
    }
  }, [betsVersion, queryClient, setBalance, toast, user?.id]);

  const handleDeleteBet = useCallback(
    async (id: number) => {
      // Retrait optimiste : la carte disparaît immédiatement (façon grandes plateformes).
      if (user?.id != null) {
        queryClient.setQueriesData(
          { queryKey: mobileQueryKeys.userBets(user.id, "finished") },
          (old: unknown) => {
            if (!old || typeof old !== "object" || !("pages" in old)) return old;
            const q = old as { pages: Array<{ bets?: UnifiedBet[] } | null> };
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
          { queryKey: mobileQueryKeys.userBets(user.id, "ongoing") },
          (old: unknown) => {
            if (!old || typeof old !== "object" || !("bets" in old)) return old;
            const q = old as { bets: UnifiedBet[] };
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
        if (user?.id != null) {
          for (const filter of ["ongoing", "finished", "all"] as const) {
            void queryClient.invalidateQueries({
              queryKey: mobileQueryKeys.userBets(user.id, filter),
            });
          }
        }
      }
    },
    [queryClient, user?.id, toast]
  );


  const qNorm = query.trim().toLowerCase();

  const searchedBets = useMemo(
    () => (bets ?? []).filter((b) => matchesSearch(b, qNorm)),
    [bets, qNorm]
  );

  // Ghost-keep : un ticket réglé reste affiché sur l'onglet « En cours »
  // jusqu'au changement d'onglet ou au rafraîchissement manuel.
  const ongoingGhostRef = useRef<UnifiedBet[]>([]);
  const ongoingPrevRef = useRef<UnifiedBet[]>([]);
  const ongoingAll = useMemo(
    () =>
      [...searchedBets.filter((b) => b.status === "pending")].sort(
        (a, b) =>
          new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime() ||
          b.id - a.id
      ),
    [searchedBets]
  );

  // Conserver l'ordre fourni par le curseur serveur (microsecondes incluses).
  const finishedAll = useMemo(
    () => searchedBets.filter((b) => b.status !== "pending"),
    [searchedBets]
  );

  const smartDefaultTab: Tab =
    bets !== null && !bets.some((b) => b.status === "pending") && bets.some((b) => b.status !== "pending")
      ? "finished"
      : "ongoing";
  const tab: Tab = tabChoice ?? smartDefaultTab;

  const statusPool = useMemo(() => {
    if (tab !== "ongoing") {
      ongoingGhostRef.current = [];
      ongoingPrevRef.current = [];
      return finishedAll;
    }
    const key = (b: UnifiedBet) => `${b.kind}:${b.id}`;
    const currentIds = new Set(ongoingAll.map(key));
    ongoingGhostRef.current = ongoingGhostRef.current.filter(
      (g) => !currentIds.has(key(g)),
    );
    for (const b of ongoingPrevRef.current) {
      if (
        !currentIds.has(key(b)) &&
        !ongoingGhostRef.current.some((g) => key(g) === key(b))
      ) {
        ongoingGhostRef.current.push(b);
      }
    }
    ongoingPrevRef.current = ongoingAll;
    return ongoingGhostRef.current.length > 0
      ? [...ongoingAll, ...ongoingGhostRef.current]
      : ongoingAll;
  }, [tab, ongoingAll, finishedAll]);

  const kindCounts = useMemo(
    () => ({
      all: statusPool.length,
      combo: statusPool.filter((b) => b.kind === "combo").length,
      simple: statusPool.filter((b) => b.kind !== "combo").length,
    }),
    [statusPool]
  );

  const kindFiltered = useMemo(
    () =>
      kindFilter === "all"
        ? statusPool
        : statusPool.filter((b) => kindFilter === "simple" ? b.kind !== "combo" : b.kind === "combo"),
    [statusPool, kindFilter]
  );

  const finishedKindPool = useMemo(
    () =>
      kindFilter === "all"
        ? finishedAll
        : finishedAll.filter((b) => kindFilter === "simple" ? b.kind !== "combo" : b.kind === "combo"),
    [finishedAll, kindFilter]
  );

  const outcomeCounts = useMemo(
    () => ({
      all: finishedKindPool.length,
      won: finishedKindPool.filter((b) => b.status === "won").length,
      lost: finishedKindPool.filter((b) => b.status === "lost").length,
      void: finishedKindPool.filter((b) => b.status === "void").length,
    }),
    [finishedKindPool]
  );

  const visibleBets = useMemo(() => {
    if (tab === "ongoing" || outcomeFilter === "all") return kindFiltered;
    return kindFiltered.filter((b) => b.status === outcomeFilter);
  }, [tab, kindFiltered, outcomeFilter]);

  const filteredHistory = tab === "finished" && (Boolean(qNorm) || kindFilter !== "all" || outcomeFilter !== "all");
  useEffect(() => {
    if (filteredHistory && finishedQuery.hasNextPage && !finishedQuery.isFetching && !finishedQuery.isFetchNextPageError) {
      void finishedQuery.fetchNextPage();
    }
  }, [filteredHistory, finishedQuery.hasNextPage, finishedQuery.isFetching, finishedQuery.isFetchNextPageError, finishedQuery.fetchNextPage]);

  const resetKey = `${tab}|${kindFilter}|${outcomeFilter}|${qNorm}`;
  const { visibleItems: pagedBets, hasMore, onScrollCheck } = useInfiniteBatch(
    visibleBets,
    10,
    resetKey
  );

  const onPageScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onScrollCheck(event);
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    if (!hasMore && tab === "finished" && finishedQuery.hasNextPage && !finishedQuery.isFetching && !finishedQuery.isFetchNextPageError &&
        layoutMeasurement.height + contentOffset.y >= contentSize.height - 260) {
      void finishedQuery.fetchNextPage();
    }
  }, [onScrollCheck, hasMore, tab, finishedQuery.hasNextPage, finishedQuery.isFetching, finishedQuery.isFetchNextPageError, finishedQuery.fetchNextPage]);

  const dayTotalCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (tab !== "finished") return counts;
    for (const b of visibleBets) {
      const label = dayKey(b.settledAt ?? b.placedAt);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return counts;
  }, [tab, visibleBets]);

  const finishedGroups = useMemo(() => {
    const groups = new Map<string, UnifiedBet[]>();
    if (tab !== "finished") return [];
    for (const b of pagedBets) {
      const label = dayKey(b.settledAt ?? b.placedAt);
      const list = groups.get(label) ?? [];
      list.push(b);
      groups.set(label, list);
    }
    return Array.from(groups.entries());
  }, [tab, pagedBets]);

  const toggleMobileSearch = () => {
    if (mobileSearchOpen) {
      setQuery("");
      setMobileSearchOpen(false);
    } else {
      setMobileSearchOpen(true);
      setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  };

  if ((!authReady || sessionRestoring) && !user) {
    return (
      <View style={styles.page}>
        <TicketSkeleton />
      </View>
    );
  }

  if (!user) {
    return (
      <View style={[styles.page, styles.guestCenter]}>
        <View style={styles.guestCard}>
          <View style={styles.guestIconCircle}>
            <Lock size={22} color={COLORS.betclicRed} strokeWidth={2.2} />
          </View>
          <Text style={styles.guestTitle}>Connectez-vous pour suivre vos paris</Text>
          <Text style={styles.guestSub}>
            Retrouvez vos coupons simples et combinés, vendez vos paris en
            direct et partagez vos codes coupons.
          </Text>
          <Pressable
            onPress={() => router.push("/auth")}
            style={styles.guestBtn}
          >
            <Text style={styles.guestBtnText}>Se connecter</Text>
            <ArrowRight size={15} color="#ffffff" strokeWidth={2.4} />
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <>
      <ScrollView
        style={styles.page}
        contentContainerStyle={styles.content}
        stickyHeaderIndices={[1]}
        showsVerticalScrollIndicator={false}
        onScroll={onPageScroll}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[COLORS.betclicRed]}
            tintColor={COLORS.betclicRed}
          />
        }
      >
        {/* 0 : Barre de recherche dépliable */}
        <View>
          {mobileSearchOpen || query ? (
            <View style={styles.searchBar}>
              <Search size={16} color={COLORS.dim} strokeWidth={2.1} />
              <TextInput
                ref={searchInputRef}
                value={query}
                onChangeText={setQuery}
                placeholder="Rechercher un match, un coupon, un combiné…"
                placeholderTextColor={COLORS.dim}
                style={styles.searchInput}
              />
              <Pressable
                hitSlop={8}
                onPress={() => {
                  setQuery("");
                  setMobileSearchOpen(false);
                }}
              >
                <X size={16} color={COLORS.dim} strokeWidth={2.2} />
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* 1 : Onglets et filtres + loupe */}
        <View style={styles.stickyFilterWrap}>
          <FilterDropdownRow compact
            trailing={
              <Pressable
                onPress={toggleMobileSearch}
                style={[
                  styles.roundSearchBtn,
                  (mobileSearchOpen || Boolean(query)) &&
                    styles.roundSearchBtnActive,
                ]}
              >
                {mobileSearchOpen ? (
                  <X size={16} color="#ffffff" strokeWidth={2.3} />
                ) : (
                  <Search
                    size={16}
                    color={query ? "#ffffff" : COLORS.ink}
                    strokeWidth={2.2}
                  />
                )}
              </Pressable>
            }
            leading={<View style={styles.tabRow} accessibilityRole="tablist">
              {([['ongoing', 'En cours'], ['finished', 'Terminés']] as const).map(([value, label]) => (
                <Pressable key={value} hitSlop={4} accessibilityRole="tab" accessibilityState={{ selected: tab === value }}
                  onPress={() => { setTabChoice(value); if (value === "ongoing") setOutcomeFilter("all"); }}
                  style={[styles.tab, tab === value && styles.tabSelected]}>
                  <Text style={[styles.tabText, tab === value && styles.tabTextSelected]}>
                    {label}{bets !== null && (value === "ongoing" || !finishedQuery.hasNextPage) ? ` (${value === "ongoing" ? ongoingAll.length : finishedAll.length})` : ""}
                  </Text>
                </Pressable>
              ))}
            </View>}
            filters={[
              {
                id: "kind",
                placeholder: "Type",
                value: kindFilter,
                defaultValue: "all",
                onChange: setKindFilter,
                options: [
                  {
                    value: "all",
                    label: "Tous",
                    count: bets !== null && (tab === "ongoing" || !finishedQuery.hasNextPage) ? kindCounts.all : undefined,
                  },
                  {
                    value: "simple",
                    label: "Simple",
                    count: bets !== null && (tab === "ongoing" || !finishedQuery.hasNextPage) ? kindCounts.simple : undefined,
                  },
                  {
                    value: "combo",
                    label: "Combiné",
                    count: bets !== null && (tab === "ongoing" || !finishedQuery.hasNextPage) ? kindCounts.combo : undefined,
                  },
                ],
              },
              ...(tab === "finished" ? [{
                id: "outcome",
                placeholder: "Résultat",
                value: outcomeFilter,
                defaultValue: "all",
                onChange: setOutcomeFilter,
                options: [
                  {
                    value: "all",
                    label: "Tous résultats",
                    count: bets !== null && !finishedQuery.hasNextPage ? outcomeCounts.all : undefined,
                  },
                  {
                    value: "won",
                    label: "Gagnés",
                    count: bets !== null && !finishedQuery.hasNextPage ? outcomeCounts.won : undefined,
                  },
                  {
                    value: "lost",
                    label: "Perdus",
                    count: bets !== null && !finishedQuery.hasNextPage ? outcomeCounts.lost : undefined,
                  },
                  {
                    value: "void",
                    label: "Remboursés",
                    count: bets !== null && !finishedQuery.hasNextPage ? outcomeCounts.void : undefined,
                  },
                ],
              }] : []),
            ]}
              />
        </View>

        {/* 2 : Liste des tickets */}
        {bets === null ? (
          <TicketSkeleton />
        ) : loadError ? (
          <View style={styles.errorCard}>
            <View style={styles.errorIconCircle}>
              <AlertTriangle size={20} color="#d97706" strokeWidth={2.1} />
            </View>
            <Text style={styles.errorTitle}>
              Connexion au serveur interrompue
            </Text>
            <Text style={styles.errorSub}>{loadError}</Text>
            <Pressable
              onPress={() => {
                if (finishedQuery.isFetchNextPageError) void finishedQuery.fetchNextPage();
                else void onRefresh();
              }}
              style={styles.retryBtn}
            >
              <RefreshCw size={14} color="#ffffff" strokeWidth={2.3} />
              <Text style={styles.retryBtnText}>Réessayer</Text>
            </Pressable>
          </View>
        ) : visibleBets.length === 0 && filteredHistory && finishedQuery.hasNextPage && !finishedQuery.isFetchNextPageError ? (
          <TicketSkeleton count={1} />
        ) : visibleBets.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyCircle}>
              <TicketX size={24} color={COLORS.dim} strokeWidth={1.8} />
            </View>
            <Text style={styles.emptyTitle}>
              {tab === "ongoing" ? "Aucun pari en cours" : "Aucun pari terminé"}
            </Text>
            <Text style={styles.emptySub}>
              {tab === "ongoing"
                ? "Choisissez une prédiction ou un match pour placer une mise."
                : "Modifiez vos filtres ou consultez vos coupons en cours."}
            </Text>
          </View>
        ) : (
          <View>
            {tab === "ongoing" ? (
              <View style={styles.ticketStack}>
                {pagedBets.map((b) => (
                  <BetTicket
                    key={`${b.kind}-${b.id}`}
                    bet={b}
                  />
                ))}
              </View>
            ) : (
              <View style={{ gap: 20 }}>
                {finishedGroups.map(([key, group]) => (
                  <View key={key}>
                    <Text style={styles.dayHeading}>
                      {dayLabel(group[0].settledAt ?? group[0].placedAt)}
                      {!finishedQuery.hasNextPage && <Text style={styles.dayCount}>
                        {" "}
                        
                      </Text>}
                    </Text>
                    <View style={styles.ticketStack}>
                      {group.map((b) => (
                        <SwipeToDelete
                          key={`${b.kind}-${b.id}`}
                          onDelete={() => void handleDeleteBet(b.id)}
                        >
                          <BetTicket bet={b} />
                        </SwipeToDelete>
                      ))}
                    </View>
                  </View>
                ))}
              </View>
            )}
            <InfiniteScrollLoader hasMore={hasMore || (tab === "finished" && Boolean(finishedQuery.hasNextPage))} />
          </View>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  content: {
    paddingHorizontal: 8,
    paddingTop: 14,
    paddingBottom: 32,
  },
  roundSearchBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  roundSearchBtnActive: {
    backgroundColor: COLORS.betclicRed,
  },
  searchBar: {
    marginTop: 10,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 11.5,
    color: COLORS.ink,
    paddingVertical: 0,
  },
  stickyFilterWrap: {
    backgroundColor: COLORS.deep,
  },
  tabRow: { flexDirection: "row", gap: 6, alignItems: "center" },
  tab: { height: 32, paddingHorizontal: 12, borderRadius: 999, alignItems: "center", justifyContent: "center", backgroundColor: "#e7e9ed" },
  tabSelected: { backgroundColor: COLORS.betclicRed },
  tabText: { fontSize: 11.5, fontWeight: "500", color: "#374151" },
  tabTextSelected: { color: "#ffffff" },
  loaderBox: {
    paddingVertical: 48,
    alignItems: "center",
  },
  errorCard: {
    marginTop: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(245,158,11,0.3)",
    backgroundColor: "#ffffff",
    padding: 20,
    alignItems: "center",
  },
  errorIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "rgba(245,158,11,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  errorTitle: {
    marginTop: 12,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
  },
  errorSub: {
    marginTop: 4,
    textAlign: "center",
    fontSize: 11,
    color: COLORS.mist,
    lineHeight: 18,
  },
  retryBtn: {
    marginTop: 16,
    height: 40,
    borderRadius: 999,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  retryBtnText: {
    fontSize: 11,
    fontWeight: "500",
    color: "#ffffff",
  },
  emptyState: {
    marginTop: 40,
    alignItems: "center",
  },
  emptyCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyTitle: {
    marginTop: 12,
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.ink,
  },
  emptySub: {
    marginTop: 4,
    maxWidth: 240,
    textAlign: "center",
    fontSize: 11,
    color: COLORS.dim,
    lineHeight: 18,
  },
  ticketStack: {
    gap: 12,
  },
  dayHeading: {
    marginBottom: 8,
    paddingHorizontal: 2,
    fontSize: 10.5,
    fontWeight: "600",
    textTransform: "capitalize",
    color: COLORS.mist,
  },
  dayCount: {
    color: COLORS.dim,
  },
  guestCenter: {
    paddingHorizontal: 8,
    justifyContent: "center",
  },
  guestCard: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    padding: 24,
    alignItems: "center",
  },
  guestIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "rgba(225,0,20,0.10)",
    alignItems: "center",
    justifyContent: "center",
  },
  guestTitle: {
    marginTop: 12,
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.ink,
    textAlign: "center",
  },
  guestSub: {
    marginTop: 6,
    fontSize: 11,
    color: COLORS.mist,
    textAlign: "center",
    lineHeight: 18,
  },
  guestBtn: {
    marginTop: 18,
    height: 44,
    borderRadius: 999,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  guestBtnText: {
    fontSize: 11.5,
    fontWeight: "500",
    color: "#ffffff",
  },
});
