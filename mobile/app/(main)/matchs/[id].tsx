import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  Animated,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react-native";
import { useQueryClient } from "@tanstack/react-query";
import { LiveMatchTracker } from "@/components/live-match-tracker";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { MatchDetailSkeleton } from "@/components/pulse-skeleton";
import {
  forceRefreshMobileMatchDetail,
  useMobileMatchDetailQuery,
} from "@/lib/party-realtime";
import {
  CATEGORY_TABS,
  inferCategory,
  matchesCategory,
  sanitizeMatchMarkets,
  type SheetCategory,
} from "@/components/market-sheet";
import {
  MatchFilterPanel,
  MatchHero,
  type MatchHeroTab,
} from "@/components/match-hero";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import {
  filterStableMarkets,
  MatchMarketsList,
  type MatchMarketCell,
} from "@/components/match-market-rows";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { useApp } from "@/context/app-context";
import { ApiHttpError, api, type ClientMatch } from "@/lib/api";
import { getCachedClientMatch } from "@/lib/entity-cache";
import { formatEventMinute, sanitizeMatchEvents } from "@/lib/match-events";
import { loadPinnedMarkets, savePinnedMarkets } from "@/lib/pinned-markets";
import { emptyMarketMessage } from "@/lib/match-market-status";
import { useParams, useRouter } from "@/lib/router";
import { useComboLegs, useComboQuickMode, useComboStore } from "@/lib/combo-store";
import { COLORS } from "@/theme/tokens";

const POLL_LIVE_MS = 9_000;
const POLL_IDLE_MS = 30_000;

export default function MatchDetailScreen() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const matchId = Number(params.id);
  const invalidId = !Number.isInteger(matchId) || matchId <= 0;

  const {
  openBet,
  oddsFormat,
  target,
  toast,
  dataSaverMode,
  feedMatches,
  } = useApp();
  const comboLegs = useComboLegs();
  const comboQuickMode = useComboQuickMode();
  const toggleComboLeg = useComboStore((s) => s.toggle);

  const [prevId, setPrevId] = useState<number>(matchId);
  const [topTab, setTopTab] = useState<MatchHeroTab>("info");
  const [category, setCategory] = useState<SheetCategory>("all");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [initializedMatchId, setInitializedMatchId] = useState<number | null>(
    null,
  );
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [pinnedMarkets, setPinnedMarkets] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    void loadPinnedMarkets().then((keys) => {
      if (alive && keys.length > 0) setPinnedMarkets(keys);
    });
    return () => {
      alive = false;
    };
  }, []);

  const insets = useSafeAreaInsets();
  const scrollY = useRef(new Animated.Value(0)).current;
  const scrollYRef = useRef(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const p = useMemo(
    () =>
      scrollY.interpolate({
        inputRange: [0, 122],
        outputRange: [0, 1],
        extrapolate: "clamp",
      }),
    [scrollY],
  );

  if (matchId !== prevId) {
    setPrevId(matchId);
    setTopTab("info");
    setCategory("all");
    setInitializedMatchId(null);
    setFullMarketsOpenedId(null);
    setOpenMap({});
  }

  const sharedFromFeed = useMemo<ClientMatch | undefined>(
    () =>
      !invalidId && feedMatches
        ? feedMatches.find((m) => m.id === matchId)
        : undefined,
    [invalidId, feedMatches, matchId],
  );

  const cachedInitial = useMemo<ClientMatch | undefined>(
    () =>
      invalidId
        ? undefined
        : (getCachedClientMatch(matchId) ?? sharedFromFeed ?? undefined),
    [invalidId, matchId, sharedFromFeed],
  );

  const detailQuery = useMobileMatchDetailQuery(matchId, {
    enabled: !invalidId,
    dataSaver: dataSaverMode,
    initialMatch: cachedInitial ?? null,
    isFinished: cachedInitial?.status === "finished",
  });

  const isNotFoundError =
    invalidId ||
    (detailQuery.error instanceof ApiHttpError &&
      (detailQuery.error.status === 404 || detailQuery.error.status === 400));

  const fetchedMatch: ClientMatch | null | undefined = invalidId
    ? null
    : detailQuery.data !== undefined
      ? (detailQuery.data.match ?? null)
      : detailQuery.isError
        ? null
        : undefined;

  const loadError =
    !isNotFoundError && !detailQuery.data && detailQuery.error instanceof Error
      ? detailQuery.error.message
      : !isNotFoundError && detailQuery.isError && !detailQuery.data
        ? "Impossible de charger cette rencontre."
        : null;

  const match = useMemo<ClientMatch | null | undefined>(() => {
    if (invalidId) return null;
    if (fetchedMatch !== undefined) {
      return fetchedMatch ?? cachedInitial ?? null;
    }
    return cachedInitial;
  }, [invalidId, fetchedMatch, cachedInitial]);

  const fetchMatch = useCallback(async () => {
    if (invalidId) return;
    try {
      await forceRefreshMobileMatchDetail(queryClient, matchId);
    } catch {
      await detailQuery.refetch();
    }
  }, [detailQuery, invalidId, matchId, queryClient]);

  const isFinished = match?.status === "finished";
  const isLive = match?.status === "live";

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchMatch();
    setRefreshing(false);
  }, [fetchMatch]);

  // Phase d'attente (mi-temps, pause, but) : les marchés restent affichés,
  // les cotes sont gelées et verrouillées par un cadenas gris.
  const clock = useLiveMatchClockSnapshot(match ?? null, match?.minute ?? null);
  // Une pause (mi-temps, temps mort) ne peut exister qu'en direct. Un match à venir garde ses
  // marchés ouverts ; un match terminé les verrouille.
  const phasePaused = isLive && Boolean(clock.isPaused || clock.isHalfTime);
  const marketsLocked =
    Boolean(match?.suspended) || phasePaused || Boolean(isFinished);

  // Depuis quand chaque marché est injouable (grace period anti-clignotement).
  const marketsUnplayableSince = useRef(new Map<string, number>()).current;
  const groups = useMemo(() => {
    const base = sanitizeMatchMarkets(match?.markets);
    // Hors pause, un marché sans cote jouable finit par être retiré — mais pas
    // instantanément : une coupure de flux ne doit pas le faire clignoter ni
    // vider la page (« Aucun marché ouvert ») pendant un match en cours.
    return filterStableMarkets(base, {
      locked: !match || marketsLocked,
      keepAllWhenEmpty: match?.status === "live",
      nowMs: Date.now(),
      unplayableSince: marketsUnplayableSince,
      keyPrefix: `${match?.id ?? 0}:`,
    });
  }, [match, marketsLocked, marketsUnplayableSince]);

  // Le flux liste ne contient que le 1X2 ; les autres marchés arrivent avec la fiche.
  const partialMarkets = Boolean(match && (match.marketCount ?? 0) > 1 && groups.length <= 1);
  const loadingAdditionalMarkets = partialMarkets && detailQuery.isFetching;
  const additionalMarketsFailed = partialMarkets && detailQuery.isError && !detailQuery.isFetching;

  if (match && match.id !== initializedMatchId && groups.length > 0) {
    setInitializedMatchId(match.id);
    if (groups.length > 1) setFullMarketsOpenedId(match.id);
    const initial: Record<string, boolean> = {};
    for (const k of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === k)) initial[k] = true;
    }
    if (Object.keys(initial).length === 0) {
      for (const g of groups.slice(0, 2)) initial[g.key] = true;
    }
    setOpenMap(initial);
  } else if (match && groups.length > 1 && fullMarketsOpenedId !== match.id) {
    setFullMarketsOpenedId(match.id);
    const defaults: Record<string, boolean> = {};
    for (const k of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === k)) defaults[k] = true;
    }
    setOpenMap((prev) => ({ ...defaults, ...prev }));
  }

  // En direct, un seul onglet de période : celui du temps écoulé (« regarde le
  // temps écoulé »). L'onglet non courant est retiré de la rangée au lieu
  // d'être affiché à côté de son contenu (« 1ère mi-temps » à la 85e minute).
  const livePeriodKey: SheetCategory | null = !isLive
    ? null
    : clock.isHalfTime
      ? "halftime"
      : clock.gameMinute > 45
        ? "secondhalf"
        : "halftime";
  const categoryItems = CATEGORY_TABS.filter(
    (t) =>
      t.key === "all" ||
      (groups.some((g) => inferCategory(g) === t.key) &&
        (livePeriodKey == null ||
          (t.key !== "halftime" && t.key !== "secondhalf") ||
          t.key === livePeriodKey)),
  ).map((t) => ({ key: t.key as string, label: t.label }));
  const effectiveCategory: SheetCategory = categoryItems.some(
    (i) => i.key === category,
  )
    ? category
    : "all";

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter((g) => {
      if (!matchesCategory(g, effectiveCategory)) return false;
      if (q && !g.label.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [groups, effectiveCategory, search]);

  const cleanEvents = useMemo(
    () =>
      match
        ? sanitizeMatchEvents(match.events, match.homeScore, match.awayScore)
        : [],
    [match],
  );

  // « BUTEUR » pour un seul but, « BUTEURS » dès qu'il y a plusieurs buteurs.
  const scorersTitle = useMemo(() => {
    const goals = cleanEvents.filter((ev) => ev.type === "goal");
    const names = new Set(
      goals.map((ev) => (ev.player ?? "").trim()).filter(Boolean),
    );
    return goals.length > 1 || names.size > 1 ? "Buteurs" : "Buteur";
  }, [cleanEvents]);

  const isReal = match?.source === "manual";
  const isVirtual = match?.source === "virtual";
  const realStatsAvailable = Boolean(
    isReal && hasAnyRealStats(match?.realStats),
  );
  const suspended = Boolean(match?.suspended);
  const locked = marketsLocked;

  if (match === undefined) {
    return (
      <View style={styles.page}>
        <MatchDetailSkeleton />
      </View>
    );
  }

  if (match === null) {
    return (
      <View style={styles.page}>
        <View style={styles.notFoundCard}>
          <AlertTriangle
            size={20}
            color={COLORS.betclicRed}
            strokeWidth={2.2}
          />
          <Text style={styles.notFoundTitle}>
            {loadError ? "Connexion interrompue" : "Rencontre introuvable"}
          </Text>
          <Text style={styles.notFoundSub}>
            {loadError ?? "Ce match n'est plus disponible."}
          </Text>
          <View style={styles.notFoundActions}>
            <Pressable
              onPress={() => void fetchMatch()}
              style={styles.retryGrayBtn}
            >
              <RefreshCw size={12} color={COLORS.ink} strokeWidth={2.2} />
              <Text style={styles.retryGrayText}>Réessayer</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push("/matchs")}
              style={styles.redBtn}
            >
              <Text style={styles.redBtnText}>Matchs</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  const comboKeys = new Set(
    comboLegs
      .filter((l) => l.uid === `sport-${match.id}`)
      .map((l) => `${l.market}:${l.selection}`),
  );

  const comboSelectionFor = (
    g: (typeof groups)[number],
    cell: MatchMarketCell,
  ) => ({
    uid: `sport-${match.id}`,
    kind: "sport" as const,
    matchId: match.id,
    matchSource: match.source,
    title: `${match.homeTeam} – ${match.awayTeam}`,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    homeLogo: match.homeLogo ?? null,
    awayLogo: match.awayLogo ?? null,
    league: match.league,
    market: g.key,
    selection: cell.outcome.key,
    selectionLabel: cell.outcome.label,
    odds: cell.outcome.odds,
    startsAt: match.startsAt,
    isLive: match.status === "live",
  });

  /** Appui long : ajoute (ou retire) directement la sélection au coupon. */
  const handleLongPick = (
    g: (typeof groups)[number],
    cell: MatchMarketCell,
  ) => {
    if (suspended) return;
    const selection = comboSelectionFor(g, cell);
    const res = toggleComboLeg(selection);
    if (res === "full") {
      toast({ kind: "error", title: "Betslip complet" });
    } else if (res === "source_conflict") {
      toast({
        kind: "error",
        title: "Mélange interdit",
        description: "Impossible de mélanger match réel et match virtuel.",
      });
    } else if (res === "added" || res === "replaced") {
      toast({
        kind: "success",
        title:
          res === "replaced"
            ? "Sélection remplacée dans le coupon"
            : "Ajouté au coupon de pari",
        description: `${selection.title} · ${selection.selectionLabel}`,
      });
    } else if (res === "removed") {
      toast({ kind: "info", title: "Retiré du coupon" });
    }
  };

  const togglePin = (key: string) => {
    const next = pinnedMarkets.includes(key)
      ? pinnedMarkets.filter((k) => k !== key)
      : [...pinnedMarkets, key];
    setPinnedMarkets(next);
    void savePinnedMarkets(next);
  };

  const handlePick = (g: (typeof groups)[number], cell: MatchMarketCell) => {
    if (comboQuickMode) {
      const res = toggleComboLeg(comboSelectionFor(g, cell));
      if (res === "full") {
        toast({ kind: "error", title: "Betslip complet" });
      } else if (res === "source_conflict") {
        toast({
          kind: "error",
          title: "Mélange interdit",
          description: "Impossible de mélanger match réel et match virtuel.",
        });
      }
      return;
    }
    openBet({
      match,
      selection: cell.outcome.key,
      odds: cell.outcome.odds,
      label: cell.outcome.label,
      market: g.key,
      marketLabel: g.label,
    });
  };

  return (
    <View style={styles.page}>
            <PullToRefresh refreshing={refreshing} onRefresh={onRefresh}>
      <Animated.ScrollView
        showsVerticalScrollIndicator={false}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          {
            useNativeDriver: false,
            listener: (e: {
              nativeEvent: { contentOffset: { y: number } };
            }) => {
              scrollYRef.current = e.nativeEvent.contentOffset.y;
            },
          },
        )}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: 12 }}
        
      >
        {/* Espaceur : hauteur du bloc collant au repos */}
        <View style={{ height: headerHeight }} />

        {/* Pendant le refresh : skeleton DANS le ScrollView pour que le
            RefreshControl (spinner) reste monté et tourne. */}
        {refreshing ? (
          <MatchDetailSkeleton />
        ) : (
          <>
        {topTab === "diffusion" ? (
          <View style={{ gap: 8, paddingHorizontal: 8, paddingTop: 8 }}>
            {!isReal && isLive ? <LiveMatchTracker match={match} /> : null}
            {realStatsAvailable ? (
              <RealMatchStatsCard
                stats={match.realStats}
                homeTeam={match.homeTeam}
                awayTeam={match.awayTeam}
                homeLogo={match.homeLogo}
                awayLogo={match.awayLogo}
                htHomeScore={match.htHomeScore}
                htAwayScore={match.htAwayScore}
                compact
              />
            ) : null}
            {!(!isReal && isLive) && !realStatsAvailable ? (
              <View style={styles.closedMarketsCard}>
                <Text style={styles.closedMarketsTitle}>
                  Statistiques indisponibles pour cette rencontre.
                </Text>
              </View>
            ) : null}

            {cleanEvents.length > 0 ? (
              <View style={{ paddingTop: 8, paddingBottom: 8 }}>
                <Text style={styles.timelineHeading}>{scorersTitle}</Text>
                <View style={styles.timelineCard}>
                  {cleanEvents.map((ev, idx) => (
                    <View
                      key={`${ev.minute}-${ev.type}-${idx}`}
                      style={[
                        styles.timelineRow,
                        idx > 0 && styles.timelineDivider,
                      ]}
                    >
                      <View style={styles.timelineLeft}>
                        <View style={styles.minuteBox}>
                          <Text
                            maxFontSizeMultiplier={1}
                            style={styles.minuteText}
                          >
                            {formatEventMinute(ev, isVirtual)}
                          </Text>
                        </View>
                        <Text
                          maxFontSizeMultiplier={1}
                          style={styles.timelineEmoji}
                        >
                          {ev.type === "goal"
                            ? "⚽"
                            : ev.type === "red"
                              ? "🟥"
                              : "🟨"}
                        </Text>
                        {ev.player ? (
                          <Text
                            maxFontSizeMultiplier={1}
                            numberOfLines={1}
                            style={styles.timelinePlayer}
                          >
                            {ev.player}
                          </Text>
                        ) : null}
                      </View>
                      <Text
                        maxFontSizeMultiplier={1}
                        numberOfLines={1}
                        style={styles.timelineTeam}
                      >
                        {ev.team === "home" ? match.homeTeam : match.awayTeam}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        ) : groups.length === 0 ? (
          <View style={{ paddingHorizontal: 8, paddingTop: 8 }}>
            <View style={styles.closedMarketsCard}>
              <Text style={styles.closedMarketsTitle} accessibilityRole="alert">
                {emptyMarketMessage({
                  status: match.status,
                  fetching: detailQuery.isFetching,
                  error: detailQuery.isError,
                  suspended: Boolean(match.suspended),
                  suspendReason: match.suspendReason,
                })}
              </Text>
              {!isFinished ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Actualiser les marchés"
                  disabled={detailQuery.isFetching}
                  onPress={() => void fetchMatch()}
                  style={[styles.retryGrayBtn, { alignSelf: "center", marginTop: 10, opacity: detailQuery.isFetching ? 0.5 : 1 }]}
                >
                  <RefreshCw size={12} color={COLORS.ink} strokeWidth={2.2} />
                  <Text style={styles.retryGrayText}>Actualiser</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : filteredGroups.length === 0 ? (
          <View style={{ paddingHorizontal: 8, paddingTop: 8 }}>
            <View style={styles.closedMarketsCard}>
              <Text style={styles.closedMarketsTitle}>
                {search.trim()
                  ? `Aucun marché ne correspond à « ${search.trim()} ».`
                  : "Aucun marché dans cette catégorie."}
              </Text>
            </View>
          </View>
        ) : (
          <>
            {isFinished ? (
              <View style={{ paddingHorizontal: 8, paddingTop: 8 }}>
                <View style={styles.closedMarketsCard}>
                  <Text style={styles.closedMarketsTitle}>
                    Rencontre terminée — marchés clôturés.
                  </Text>
                </View>
              </View>
            ) : null}
            <MatchMarketsList
              matchId={match.id}
              groups={filteredGroups}
              suspended={locked || isFinished}
              oddsFormat={oddsFormat}
              isOpen={(key) =>
                effectiveCategory !== "all"
                  ? (openMap[key] ?? true)
                  : Boolean(openMap[key])
              }
              selected={
                target && target.match.id === match.id
                  ? { market: target.market, selection: target.selection }
                  : null
              }
              comboKeys={comboKeys}
              pinnedKeys={pinnedMarkets}
              onTogglePin={togglePin}
              onToggle={(key) =>
                setOpenMap((prev) => ({
                  ...prev,
                  [key]: !(effectiveCategory !== "all"
                    ? (prev[key] ?? true)
                    : Boolean(prev[key])),
                }))
              }
              onPick={handlePick}
              onLongPick={handleLongPick}
            />
          </>
        )}

        {topTab === "info" && loadingAdditionalMarkets ? (
          <View accessibilityLabel="Chargement des autres marchés" style={{ marginHorizontal: 8, marginTop: 8, padding: 12, borderRadius: 16, backgroundColor: "#ffffff", gap: 8 }}>
            <Text style={{ fontSize: 12, color: "#6b7280" }}>Chargement des autres marchés…</Text>
            <View style={{ height: 36, borderRadius: 12, backgroundColor: "#e8eaee" }} />
          </View>
        ) : null}
        {topTab === "info" && additionalMarketsFailed ? (
          <View accessibilityRole="alert" style={{ marginHorizontal: 8, marginTop: 8, padding: 12, borderRadius: 16, backgroundColor: "#ffffff", gap: 6 }}>
            <Text style={{ fontSize: 12, color: "#6b7280" }}>Les autres marchés n’ont pas pu être chargés.</Text>
            <Pressable onPress={() => void detailQuery.refetch()} accessibilityRole="button"><Text style={{ color: COLORS.betclicRed, fontWeight: "600" }}>Réessayer</Text></Pressable>
          </View>
        ) : null}

        {topTab === "info" && isFinished ? (
          <View style={{ paddingHorizontal: 8, paddingTop: 8 }}>
            <Pressable
              onPress={() => router.push(`/resultats/${match.id}`)}
              style={styles.resultLink}
            >
              <Text style={styles.resultLinkText}>Bilan du résultat</Text>
              <ChevronRight
                size={14}
                color={COLORS.betclicRed}
                strokeWidth={2.4}
              />
            </Pressable>
          </View>
        ) : null}
          </>
        )}
      </Animated.ScrollView>
      </PullToRefresh>

      {/* Bloc collant : stade + filtres */}
      <View
        style={styles.stick}
        onLayout={(e) => {
          if (scrollYRef.current > 2) return;
          setHeaderHeight(e.nativeEvent.layout.height);
        }}
      >
        <MatchHero
          match={match}
          tab={topTab}
          onChangeTab={setTopTab}
          onBack={() => router.back("/matchs")}
          p={p}
          topInset={insets.top}
          onOpenBetslip={() => router.push("/betslip")}
          onRefresh={() => {
            void fetchMatch();
          }}
          onShare={() => {
            void Share.share({
              message: `${match.homeTeam} – ${match.awayTeam} · Pulse Bet\nhttps://be-plateform.vercel.app/matchs/${match.id}`,
            });
          }}
        />
        {loadingAdditionalMarkets ? (
          <View accessibilityLabel="Chargement des filtres" style={{ height: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, backgroundColor: "#ffffff" }}>
            {[0, 1, 2, 3].map((i) => <View key={i} style={{ height: 28, width: 60, borderRadius: 14, backgroundColor: "#e8eaee" }} />)}
          </View>
        ) : categoryItems.length > 1 ? (
          <MatchFilterPanel
            items={categoryItems}
            activeKey={effectiveCategory}
            onSelect={(key) => setCategory(key as SheetCategory)}
            search={search}
            searchOpen={searchOpen}
            onToggleSearch={() => setSearchOpen((v) => !v)}
            onChangeSearch={setSearch}
            onShowAll={() => {
              setCategory("all");
              setSearch("");
            }}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: "#f2f4f7",
  },
  stick: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  notFoundCard: {
    margin: 16,
    padding: 18,
    borderRadius: 18,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e6e9ee",
    gap: 8,
  },
  notFoundTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: COLORS.ink,
  },
  notFoundSub: {
    fontSize: 12.5,
    lineHeight: 18,
    color: "#6b7280",
  },
  notFoundActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  retryGrayBtn: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: "#f4f5f7",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  retryGrayText: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
  },
  redBtn: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: COLORS.betclicRed,
    alignItems: "center",
    justifyContent: "center",
  },
  redBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#ffffff",
  },
  closedMarketsCard: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 16,
    marginBottom: 8,
  },
  closedMarketsTitle: {
    fontSize: 13,
    lineHeight: 19,
    color: "#6b7280",
    textAlign: "center",
  },
  resultLink: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "#ffffff",
    borderRadius: 999,
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  resultLinkText: {
    fontSize: 12,
    fontWeight: "500",
    color: "#d92d3a",
  },
  timelineCard: {
    marginTop: 6,
    backgroundColor: "#ffffff",
  },
  timelineHeading: {
    paddingLeft: 4,
    fontSize: 11,
    letterSpacing: 0.5,
    fontWeight: "600",
    textTransform: "uppercase",
    color: "#6b7280",
  },
  timelineRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  timelineDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#eef0f4",
  },
  timelineLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  minuteBox: {
    minWidth: 30,
    height: 18,
    borderRadius: 6,
    backgroundColor: "#eceef2",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  minuteText: {
    fontSize: 11,
    fontWeight: "500",
    color: "#111111",
    fontVariant: ["tabular-nums"],
  },
  timelineEmoji: {
    fontSize: 12,
  },
  timelinePlayer: {
    fontSize: 13,
    fontWeight: "500",
    color: "#111111",
    flexShrink: 1,
  },
  timelineTeam: {
    fontSize: 11,
    color: "#6b7280",
    maxWidth: "42%",
  },
});
