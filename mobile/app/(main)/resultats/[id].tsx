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
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
} from "lucide-react-native";
import { MatchHero, type MatchHeroTab } from "@/components/match-hero";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { useApp } from "@/context/app-context";
import { api, type ClientMatch, type ClientMatchHistoryItem } from "@/lib/api";
import { getCachedMatchHistoryItem } from "@/lib/entity-cache";
import { formatKickoff, formatOdds } from "@/lib/format";
import { sanitizeMatchEvents } from "@/lib/match-events";
import { useParams, useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

export default function ResultDetailScreen() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const matchId = Number(params.id);
  const invalidId = !Number.isInteger(matchId) || matchId <= 0;
  const { oddsFormat } = useApp();
  const insets = useSafeAreaInsets();

  const [prevId, setPrevId] = useState(matchId);
  const [topTab, setTopTab] = useState<MatchHeroTab>("info");
  const [item, setItem] = useState<ClientMatchHistoryItem | null | undefined>(
    () =>
      invalidId ? null : (getCachedMatchHistoryItem(matchId) ?? undefined),
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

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
    setItem(
      invalidId ? null : (getCachedMatchHistoryItem(matchId) ?? undefined),
    );
  }

  const fetchResult = useCallback(
    async (forceRefresh = false) => {
      if (invalidId) return;
      try {
        const base = await api.matchHistory(undefined, { forceRefresh });
        const inBase = base.matches.find((m) => m.id === matchId) ?? null;
        if (inBase) {
          setItem(inBase);
          setLoadError(null);
          return;
        }
        const focused = await api.matchHistory(matchId, { forceRefresh });
        setItem(focused.focusedMatch ?? null);
        setLoadError(null);
      } catch (e) {
        setItem((prev) => (prev === undefined ? null : prev));
        setLoadError(
          e instanceof Error ? e.message : "Impossible de charger ce résultat.",
        );
      }
    },
    [invalidId, matchId],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchResult(false);
    if (item?.status === "finished") return;
    const id = setInterval(() => {
      void fetchResult(false);
    }, 5_000);
    return () => clearInterval(id);
  }, [fetchResult, item?.status]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchResult(true);
    } finally {
      setRefreshing(false);
    }
  }, [fetchResult]);

  const goBack = useCallback(() => {
    router.back("/resultats");
  }, [router]);

  // Le hero de la fiche match est réutilisé tel quel : on lui projette le résultat archivé.
  const heroMatch = useMemo<ClientMatch | null>(() => {
    if (!item) return null;
    return {
      id: item.id,
      sport: item.sport,
      league: item.league,
      source: item.source,
      homeTeam: item.homeTeam,
      awayTeam: item.awayTeam,
      homeLogo: item.homeLogo ?? null,
      awayLogo: item.awayLogo ?? null,
      homeScore: item.homeScore,
      awayScore: item.awayScore,
      htHomeScore: item.htHome,
      htAwayScore: item.htAway,
      status: item.status,
      minute: item.minute,
      startsAt: item.startsAt,
      finishedAt: item.finishedAt ?? null,
      oddsHome: item.oddsHome,
      oddsDraw: item.oddsDraw,
      oddsAway: item.oddsAway,
      suspended: false,
      events: item.events,
      realStats: item.realStats ?? null,
      telemetry: item.telemetry,
      markets: [],
    };
  }, [item]);

  const cleanEvents = useMemo(
    () => (item ? sanitizeMatchEvents(item.events) : []),
    [item],
  );

  const settledSummary = useMemo(() => {
    if (!item) return [];
    const hs = item.homeScore ?? 0;
    const as = item.awayScore ?? 0;
    const total = hs + as;
    const btts = hs > 0 && as > 0;
    const doubleChance =
      item.winnerCode === "V1"
        ? "1X & 12"
        : item.winnerCode === "V2"
          ? "12 & 2X"
          : "1X & 2X";
    return [
      { label: "Double chance", value: doubleChance },
      {
        label: "Total 2.5",
        value: total >= 3 ? `TP 2.5` : `TM 2.5`,
      },
      {
        label: "Les 2 marquent",
        value: btts ? "Oui" : "Non",
      },
      ...(item.htWinnerCode && item.winnerCode
        ? [
            {
              label: "MT-Fin",
              value: `${item.htWinnerCode}-${item.winnerCode}`,
            },
          ]
        : []),
    ];
  }, [item]);

  if (item === undefined && !loadError) {
    return <PulseFlashLoader />;
  }

  return (
    <View style={styles.page}>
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
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[COLORS.betclicRed]}
            tintColor={COLORS.betclicRed}
          />
        }
      >
        {heroMatch ? <View style={{ height: headerHeight }} /> : null}

        {!heroMatch ? (
          <View style={styles.fallbackWrap}>
            <Pressable onPress={goBack} style={styles.roundBackBtn}>
              <ArrowLeft size={14} color={COLORS.ink} strokeWidth={2.3} />
            </Pressable>
            <View style={styles.notFoundCard}>
              <AlertTriangle
                size={20}
                color={COLORS.betclicRed}
                strokeWidth={2.2}
              />
              <Text style={styles.notFoundTitle}>
                {loadError ? "Connexion interrompue" : "Résultat introuvable"}
              </Text>
              <Text style={styles.notFoundSub}>
                {loadError ??
                  "Ce match n'est pas encore terminé ou n'existe plus."}
              </Text>
              <View style={styles.notFoundActions}>
                <Pressable
                  onPress={() => void fetchResult()}
                  style={styles.retryGrayBtn}
                >
                  <RefreshCw size={12} color={COLORS.ink} strokeWidth={2.2} />
                  <Text style={styles.retryGrayText}>Réessayer</Text>
                </Pressable>
                <Pressable
                  onPress={() => router.push(`/matchs/${matchId}`)}
                  style={styles.redBtn}
                >
                  <Text style={styles.redBtnText}>Fiche du match</Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : topTab === "diffusion" ? (
          <View style={styles.section}>
            {item!.source === "manual" && hasAnyRealStats(item!.realStats) ? (
              <RealMatchStatsCard
                stats={item!.realStats}
                homeTeam={item!.homeTeam}
                awayTeam={item!.awayTeam}
                homeLogo={item!.homeLogo}
                awayLogo={item!.awayLogo}
                htHomeScore={item!.htHome}
                htAwayScore={item!.htAway}
                compact
              />
            ) : null}

            {item!.source !== "manual" && item!.telemetry ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Statistiques</Text>
                <View style={{ marginTop: 8, gap: 4 }}>
                  {[
                    {
                      label: "Possession",
                      left: `${item!.telemetry!.possessionHome}%`,
                      right: `${item!.telemetry!.possessionAway}%`,
                    },
                    {
                      label: "xG",
                      left: item!.telemetry!.xgHome.toFixed(2),
                      right: item!.telemetry!.xgAway.toFixed(2),
                    },
                    {
                      label: "Tirs (cadrés)",
                      left: `${item!.telemetry!.shotsTotalHome} (${item!.telemetry!.shotsOnTargetHome})`,
                      right: `${item!.telemetry!.shotsTotalAway} (${item!.telemetry!.shotsOnTargetAway})`,
                    },
                    {
                      label: "Corners",
                      left: String(item!.telemetry!.cornersHome),
                      right: String(item!.telemetry!.cornersAway),
                    },
                    {
                      label: "Attaques dang.",
                      left: String(item!.telemetry!.dangerousAttacksHome),
                      right: String(item!.telemetry!.dangerousAttacksAway),
                    },
                  ].map((s) => (
                    <View key={s.label} style={styles.statRow}>
                      <Text style={styles.statNum}>{s.left}</Text>
                      <Text style={styles.statLabel}>{s.label}</Text>
                      <Text style={styles.statNum}>{s.right}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {cleanEvents.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Faits de match</Text>
                <View style={{ marginTop: 6 }}>
                  {cleanEvents.map((ev, idx) => (
                    <View
                      key={`${ev.minute}-${ev.type}-${idx}`}
                      style={[styles.eventRow, idx > 0 && styles.eventDivider]}
                    >
                      <View style={styles.eventLeft}>
                        <View style={styles.minuteBox}>
                          <Text style={styles.minuteText}>
                            {ev.minute}&apos;
                          </Text>
                        </View>
                        <Text style={{ fontSize: 11 }}>
                          {ev.type === "goal"
                            ? "⚽"
                            : ev.type === "red"
                              ? "🟥"
                              : "🟨"}
                        </Text>
                        <Text numberOfLines={1} style={styles.playerName}>
                          {ev.player}
                        </Text>
                      </View>
                      <Text numberOfLines={1} style={styles.eventTeam}>
                        {ev.team === "home" ? item!.homeTeam : item!.awayTeam}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {!(
              (item!.source === "manual" && hasAnyRealStats(item!.realStats)) ||
              (item!.source !== "manual" && item!.telemetry) ||
              cleanEvents.length > 0
            ) ? (
              <View style={styles.card}>
                <Text style={styles.emptyText}>
                  Statistiques indisponibles pour cette rencontre.
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={styles.section}>
            {/* Cotes 1X2 de clôture (dernier prix marché ouvert) */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Cotes de clôture</Text>
              <View style={styles.closingOddsGrid}>
                {[
                  { code: "V1", label: "1", odds: item!.closeOddsHome ?? null },
                  { code: "X", label: "N", odds: item!.closeOddsDraw ?? null },
                  { code: "V2", label: "2", odds: item!.closeOddsAway ?? null },
                ].map((c) => {
                  const won = item!.winnerCode === c.code;
                  return (
                    <View
                      key={c.code}
                      style={[
                        styles.closingCell,
                        won ? styles.closingCellWon : styles.closingCellDefault,
                      ]}
                    >
                      <Text
                        style={[
                          styles.closingLabel,
                          won && { color: COLORS.win },
                        ]}
                      >
                        {c.label}
                      </Text>
                      <Text
                        style={[
                          styles.closingOdds,
                          won && { color: COLORS.win },
                        ]}
                      >
                        {c.odds ? formatOdds(c.odds, oddsFormat) : "—"}
                      </Text>
                    </View>
                  );
                })}
              </View>
            </View>

            {/* Marchés réglés en grille 2 colonnes */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Marchés réglés</Text>
              <View style={styles.settledGrid}>
                {settledSummary.map((row) => (
                  <View key={row.label} style={styles.settledCell}>
                    <Text style={styles.settledLabel}>{row.label}</Text>
                    <View style={styles.settledValRow}>
                      <CheckCircle2
                        size={12}
                        color={COLORS.win}
                        strokeWidth={2.5}
                      />
                      <Text numberOfLines={1} style={styles.settledValText}>
                        {row.value}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>

            <Pressable
              onPress={() => router.push(`/matchs/${matchId}`)}
              style={styles.matchLink}
            >
              <Text style={styles.matchLinkText}>Fiche du match</Text>
            </Pressable>
          </View>
        )}
      </Animated.ScrollView>

      {/* Bloc collant : hero identique à la fiche match */}
      {heroMatch ? (
        <View
          style={styles.stick}
          onLayout={(e) => {
            if (scrollYRef.current > 2) return;
            setHeaderHeight(e.nativeEvent.layout.height);
          }}
        >
          <MatchHero
            match={heroMatch}
            tab={topTab}
            onChangeTab={setTopTab}
            onBack={goBack}
            p={p}
            topInset={insets.top}
            dateLabel={`Officiel FT · ${formatKickoff(
              item?.finishedAt ?? item?.startsAt ?? heroMatch.startsAt,
            )}`}
            onRefresh={() => {
              void fetchResult(true);
            }}
          />
        </View>
      ) : null}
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
  section: {
    gap: 8,
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  card: {
    borderRadius: 16,
    backgroundColor: "#ffffff",
    padding: 12,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: "#6b7280",
  },
  emptyText: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.ink,
    textAlign: "center",
  },
  fallbackWrap: {
    paddingHorizontal: 8,
    paddingTop: 12,
    gap: 12,
  },
  roundBackBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: COLORS.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  notFoundCard: {
    borderRadius: 16,
    backgroundColor: "#ffffff",
    padding: 16,
    alignItems: "center",
  },
  notFoundTitle: {
    marginTop: 6,
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.ink,
  },
  notFoundSub: {
    marginTop: 2,
    fontSize: 11,
    color: COLORS.dim,
    textAlign: "center",
  },
  notFoundActions: {
    marginTop: 12,
    flexDirection: "row",
    gap: 8,
  },
  retryGrayBtn: {
    height: 32,
    borderRadius: 10,
    backgroundColor: "#f4f5f7",
    paddingHorizontal: 12,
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
    borderRadius: 10,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  redBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#ffffff",
  },
  closingOddsGrid: {
    marginTop: 8,
    flexDirection: "row",
    gap: 6,
  },
  closingCell: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  closingCellDefault: {
    borderColor: "#e6e9ee",
    backgroundColor: "#f7f8fa",
  },
  closingCellWon: {
    borderColor: COLORS.winBorder,
    backgroundColor: COLORS.winSoft,
  },
  closingLabel: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.dim,
  },
  closingOdds: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  settledGrid: {
    marginTop: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  settledCell: {
    width: "48.5%",
    borderRadius: 10,
    backgroundColor: "#f4f5f7",
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  settledLabel: {
    fontSize: 10,
    fontWeight: "500",
    textTransform: "uppercase",
    color: "#6b7280",
  },
  settledValRow: {
    marginTop: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  settledValText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
  },
  matchLink: {
    borderRadius: 999,
    backgroundColor: "#ffffff",
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  matchLinkText: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.betclicRed,
  },
  statRow: {
    borderRadius: 10,
    backgroundColor: "#f4f5f7",
    paddingHorizontal: 10,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  statNum: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  statLabel: {
    fontSize: 10.5,
    fontWeight: "500",
    color: "#6b7280",
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 7,
  },
  eventDivider: {
    borderTopWidth: 1,
    borderTopColor: "#eef0f4",
  },
  eventLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  minuteBox: {
    minWidth: 30,
    borderRadius: 6,
    backgroundColor: "#eceef2",
    paddingHorizontal: 4,
    paddingVertical: 2,
    alignItems: "center",
  },
  minuteText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  playerName: {
    flex: 1,
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.ink,
  },
  eventTeam: {
    flexShrink: 0,
    maxWidth: "38%",
    fontSize: 10.5,
    fontWeight: "500",
    color: "#6b7280",
  },
});
