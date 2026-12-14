import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  AlertTriangle,
  ArrowLeft,
  History,
  RefreshCw,
  Search,
  Trophy,
  X,
} from "lucide-react-native";
import { FilterDropdownRow } from "@/components/filter-dropdown-row";
import {
  InfiniteScrollLoader,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { MatchCard } from "@/components/match-card";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { MatchCardSkeleton } from "@/components/pulse-skeleton";
import { useQueryClient } from "@tanstack/react-query";
import { useApp } from "@/context/app-context";
import { api, type ClientMatch } from "@/lib/api";
import {
  forceRefreshMobileMatchesFeed,
  useMobileMatchesSlimQuery,
} from "@/lib/party-realtime";
import {
  matchesSearchAndOdds,
  type OddsProfile,
  sortByKickoffAsc,
  type StatusFilter,
} from "@/lib/matches-catalog";
import { VIRTUAL_UPCOMING_DISPLAY_LIMIT } from "@/lib/match-visibility";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

const POLL_INTERVAL = 7_000;

export default function VirtualMatchesScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { setFeedMatches, dataSaverMode } = useApp();

  const [refreshing, setRefreshing] = useState(false);

  const [filter, setFilter] = useState<StatusFilter>("all");
  const [leagueFilter, setLeagueFilter] = useState<string>("all");
  const [oddsProfile, setOddsProfile] = useState<OddsProfile>("all");
  const [query, setQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<TextInput | null>(null);

  const matchesQuery = useMobileMatchesSlimQuery({
    dataSaver: dataSaverMode,
    baseIntervalMs: POLL_INTERVAL,
  });

  const matches = useMemo(
    () => matchesQuery.data?.matches ?? (matchesQuery.isError ? [] : null),
    [matchesQuery.data, matchesQuery.isError]
  );

  const loadError =
    !matchesQuery.data && matchesQuery.error instanceof Error
      ? matchesQuery.error.message
      : matchesQuery.isError && !matchesQuery.data
        ? "Impossible de charger les rencontres virtuelles."
        : null;

  useEffect(() => {
    if (matchesQuery.data?.matches) {
      setFeedMatches(matchesQuery.data.matches);
    }
  }, [matchesQuery.data, setFeedMatches]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const r = await forceRefreshMobileMatchesFeed(queryClient);
      setFeedMatches(r.matches);
    } catch {
      /* conserve l'affichage en cours */
    } finally {
      setRefreshing(false);
    }
  }, [queryClient, setFeedMatches]);

  // Flux vivant : la manche de 1 minute est remplacée à chaque tick. Le gel
  // précédent pouvait rester bloqué sur un snapshot contenant un match à venir.
  const virtualMatchesAll = useMemo(() => {
    const now = Date.now();
    return (matches ?? []).filter(
      (m) =>
        m.source !== "manual" &&
        // Un match virtuel à venir n'est retiré qu'après sa durée persistée
        // (5 min pour les nouveaux créneaux), jamais après une minute arbitraire.
        !(
          m.status === "upcoming" &&
          new Date(m.startsAt ?? 0).getTime() +
            (m.virtualDurationSeconds ?? 300) * 1_000 <=
            now
        ),
    );
  }, [matches]);

  const qNorm = query.trim().toLowerCase();

  const searchedPool = useMemo(
    () => virtualMatchesAll.filter((m) => matchesSearchAndOdds(m, qNorm, "all")),
    [virtualMatchesAll, qNorm]
  );

  const activeAllCount = useMemo(
    () => searchedPool.filter((m) => m.status !== "finished").length,
    [searchedPool]
  );
  const liveAllCount = useMemo(
    () => searchedPool.filter((m) => m.status === "live").length,
    [searchedPool]
  );
  const upcomingAllCount = useMemo(
    () => searchedPool.filter((m) => m.status === "upcoming").length,
    [searchedPool]
  );

  const statusPoolForLeagueCounts = useMemo(() => {
    if (filter === "live")
      return searchedPool.filter((m) => m.status === "live");
    if (filter === "upcoming")
      return searchedPool.filter((m) => m.status === "upcoming");
    if (filter === "finished")
      return searchedPool.filter((m) => m.status === "finished");
    // « Tous » inclut les derniers terminés pour alimenter la section dédiée.
    return searchedPool;
  }, [searchedPool, filter]);

  const leagueOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of statusPoolForLeagueCounts) {
      counts.set(m.league, (counts.get(m.league) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([league, count]) => ({ league, count }));
  }, [statusPoolForLeagueCounts]);

  const byStatusAndLeague = useMemo(() => {
    return statusPoolForLeagueCounts.filter(
      (m) => leagueFilter === "all" || m.league === leagueFilter
    );
  }, [statusPoolForLeagueCounts, leagueFilter]);

  const favCount = useMemo(
    () =>
      byStatusAndLeague.filter((m) =>
        matchesSearchAndOdds(m, "", "favorite")
      ).length,
    [byStatusAndLeague]
  );
  const tightCount = useMemo(
    () =>
      byStatusAndLeague.filter((m) => matchesSearchAndOdds(m, "", "tight"))
        .length,
    [byStatusAndLeague]
  );

  const filteredPool = useMemo(
    () =>
      byStatusAndLeague.filter((m) =>
        matchesSearchAndOdds(m, "", oddsProfile)
      ),
    [byStatusAndLeague, oddsProfile]
  );

  const liveOrdered = useMemo(
    () =>
      [...filteredPool.filter((m) => m.status === "live")].sort(
        (a, b) =>
          new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime() ||
          a.id - b.id
      ),
    [filteredPool]
  );
  const upcomingOrdered = useMemo(
    () =>
      sortByKickoffAsc(filteredPool.filter((m) => m.status === "upcoming")).slice(
        0,
        VIRTUAL_UPCOMING_DISPLAY_LIMIT
      ),
    [filteredPool]
  );
  const visible = useMemo(() => {
    if (filter === "live") return liveOrdered;
    if (filter === "upcoming") return upcomingOrdered;
    if (filter === "finished") return [];
    return [...liveOrdered, ...upcomingOrdered];
  }, [filter, liveOrdered, upcomingOrdered]);

  const resetKey = `${filter}|${leagueFilter}|${oddsProfile}|${qNorm}`;
  const { visibleItems, hasMore, onScrollCheck } = useInfiniteBatch(
    visible,
    VIRTUAL_UPCOMING_DISPLAY_LIMIT + 1,
    resetKey
  );

  const visibleLiveOrdered = useMemo(
    () => visibleItems.filter((m) => m.status === "live"),
    [visibleItems]
  );
  const visibleUpcomingOrdered = useMemo(
    () => visibleItems.filter((m) => m.status === "upcoming"),
    [visibleItems]
  );

  const toggleMobileSearch = () => {
    if (mobileSearchOpen) {
      setQuery("");
      setMobileSearchOpen(false);
    } else {
      setMobileSearchOpen(true);
      setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  };

  return (
        <PullToRefresh refreshing={refreshing} onRefresh={onRefresh}>
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      stickyHeaderIndices={[1]}
      showsVerticalScrollIndicator={false}
      onScroll={onScrollCheck}
      scrollEventThrottle={16}
      
    >
      {/* 3 : Contenu */}
      {matches === null || refreshing ? (
        <MatchCardSkeleton />
      ) : loadError && matches.length === 0 ? (
        <View style={styles.errorCard}>
          <View style={styles.errorIconCircle}>
            <AlertTriangle size={20} color="#d97706" strokeWidth={2.1} />
          </View>
          <Text style={styles.errorTitle}>Connexion au serveur interrompue</Text>
          <Text style={styles.errorSub}>{loadError}</Text>
          <Pressable
            onPress={() => {
              void onRefresh();
            }}
            style={styles.retryBtn}
          >
            <RefreshCw size={14} color="#ffffff" strokeWidth={2.3} />
            <Text style={styles.retryBtnText}>Réessayer</Text>
          </Pressable>
        </View>
      ) : visible.length === 0 ? (
        <View style={styles.emptyState}>
          <View style={styles.emptyCircle}>
            <Trophy size={20} color={COLORS.dim} strokeWidth={1.9} />
          </View>
          <Text style={styles.emptyTitle}>
            Aucun match virtuel dans ce filtre
          </Text>
          <Text style={styles.emptySub}>
            Réinitialisez les filtres pour retrouver le multiplex virtuel en
            direct 24h/24.
          </Text>
        </View>
      ) : (
        <View style={styles.sectionsStack}>
          {visibleLiveOrdered.length > 0 ? (
            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <View style={styles.sectionHeadLeft}>
                  <View style={styles.redDot} />
                  <Text style={styles.sectionHeadTitle}>
                    MULTIPLEX EN DIRECT
                  </Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel="Historique des matchs virtuels" hitSlop={10} onPress={() => router.push("/resultats?universe=virtual")}>
                  <History size={16} color={COLORS.dim} strokeWidth={2.1} />
                </Pressable>
              </View>
              <View style={styles.cardStack}>
                {visibleLiveOrdered.map((m) => (
                  <MatchCard key={m.id} match={m} />
                ))}
              </View>
            </View>
          ) : null}

          {visibleUpcomingOrdered.length > 0 ? (
            <View style={styles.section}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionHeadTitle}>PROCHAINS DÉPARTS</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Historique des matchs virtuels" hitSlop={10} onPress={() => router.push("/resultats?universe=virtual")}>
                  <History size={16} color={COLORS.dim} strokeWidth={2.1} />
                </Pressable>
              </View>
              <View style={styles.cardStack}>
                {visibleUpcomingOrdered.map((m, idx) => (
                  <MatchCard
                    key={m.id}
                    match={m}
                    nextUp={idx === 0 && leagueFilter === "all"}
                  />
                ))}
              </View>
            </View>
          ) : null}

          <InfiniteScrollLoader hasMore={hasMore} />
        </View>
      )}
    </ScrollView>
    </PullToRefresh>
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
  roundBackBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: COLORS.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  roundActionBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  roundActionBtnActive: {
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
    textAlign: "center",
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
  },
  emptySub: {
    marginTop: 4,
    maxWidth: 280,
    textAlign: "center",
    fontSize: 11,
    color: COLORS.dim,
    lineHeight: 18,
  },
  sectionsStack: {
    gap: 20,
  },
  section: {
    gap: 10,
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
  },
  sectionHeadLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  redDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.betclicRed,
  },
  sectionHeadTitle: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
    color: COLORS.ink,
  },
  redCountPill: {
    borderRadius: 999,
    backgroundColor: "rgba(225,0,20,0.12)",
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  redCountText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.betclicRed,
    fontVariant: ["tabular-nums"],
  },
  grayCountPill: {
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  grayCountText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  historyLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  historyLinkText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.betclicRed,
  },
  cardStack: {
    gap: 12,
  },
});
