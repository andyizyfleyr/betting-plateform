import React, { useCallback, useEffect, useMemo, useState } from "react";

const STADIUM_BG = require("../../../assets/stadium-bg.jpg");
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  ChevronRight,
  Lock,
  Radio,
  RefreshCw,
} from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useQueryClient } from "@tanstack/react-query";
import { LiveMatchTracker } from "@/components/live-match-tracker";
import { useLiveMatchClock } from "@/components/live-match-clock";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import {
  forceRefreshMobileMatchDetail,
  useMobileMatchDetailQuery,
} from "@/lib/party-realtime";
import {
  AccordionItem,
  CATEGORY_TABS,
  formatMatchDateTime,
  inferCategory,
  sanitizeMatchMarkets,
  type SheetCategory,
} from "@/components/market-sheet";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { SportIcon } from "@/components/sport-icon";
import { TeamAvatar } from "@/components/team-avatar";
import { useApp } from "@/context/app-context";
import { ApiHttpError, api, type ClientMatch } from "@/lib/api";
import { getCachedClientMatch } from "@/lib/entity-cache";
import { sanitizeMatchEvents } from "@/lib/match-events";
import { useParams, useRouter } from "@/lib/router";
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
    comboLegs,
    comboQuickMode,
    toggleComboLeg,
    toast,
    dataSaverMode,
    feedMatches,
  } = useApp();

  const [prevId, setPrevId] = useState<number>(matchId);
  const [category, setCategory] = useState<SheetCategory>("all");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [initializedMatchId, setInitializedMatchId] = useState<number | null>(
    null
  );
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    null
  );
  const [showTracker, setShowTracker] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  if (matchId !== prevId) {
    setPrevId(matchId);
    setCategory("all");
    setInitializedMatchId(null);
    setFullMarketsOpenedId(null);
    setOpenMap({});
    setShowTracker(false);
  }

  const sharedFromFeed = useMemo<ClientMatch | undefined>(
    () =>
      !invalidId && feedMatches
        ? feedMatches.find((m) => m.id === matchId)
        : undefined,
    [invalidId, feedMatches, matchId]
  );

  const cachedInitial = useMemo<ClientMatch | undefined>(
    () =>
      invalidId
        ? undefined
        : (getCachedClientMatch(matchId) ?? sharedFromFeed ?? undefined),
    [invalidId, matchId, sharedFromFeed]
  );

  const detailQuery = useMobileMatchDetailQuery(matchId, {
    enabled: !invalidId,
    dataSaver: dataSaverMode,
    initialMatch:
      cachedInitial &&
      (cachedInitial.status === "finished" ||
        (cachedInitial.markets?.length ?? 0) > 1)
        ? cachedInitial
        : null,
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
    !isNotFoundError &&
    !detailQuery.data &&
    detailQuery.error instanceof Error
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
  // Horloge du bandeau : lisible sur photo (texte blanc sur pastille rouge).
  const heroClock = useLiveMatchClock(match, match?.minute, "badge");
  const heroLiveLabel = heroClock || "LIVE";

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchMatch();
    setRefreshing(false);
  }, [fetchMatch]);

  const groups = useMemo(
    () => sanitizeMatchMarkets(match?.markets),
    [match]
  );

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
  } else if (
    match &&
    groups.length > 1 &&
    fullMarketsOpenedId !== match.id
  ) {
    setFullMarketsOpenedId(match.id);
    const defaults: Record<string, boolean> = {};
    for (const k of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === k)) defaults[k] = true;
    }
    setOpenMap((prev) => ({ ...defaults, ...prev }));
  }

  const filteredGroups = useMemo(() => {
    if (category === "all") return groups;
    return groups.filter((g) => inferCategory(g) === category);
  }, [groups, category]);

  const cleanEvents = useMemo(
    () => (match ? sanitizeMatchEvents(match.events) : []),
    [match]
  );

  const isReal = match?.source === "manual";
  const realStatsAvailable = Boolean(
    isReal && hasAnyRealStats(match?.realStats)
  );
  const suspended = Boolean(match?.suspended);
  const canToggleTracker = Boolean(
    match && ((!isReal && isLive) || realStatsAvailable)
  );

  if (match === undefined && !loadError) {
    return (
      <View style={styles.page}>
        <PulseFlashLoader />
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          colors={[COLORS.betclicRed]}
          tintColor={COLORS.betclicRed}
        />
      }
    >
      {/* En-tête compact en une seule ligne (identique à src/app/(main)/matchs/[id]/page.tsx) */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => router.back("/matchs")}
            style={({ pressed }) => [
              styles.roundBackBtn,
              pressed && { transform: [{ scale: 0.95 }] },
            ]}
          >
            <ArrowLeft size={14} color={COLORS.ink} strokeWidth={2.3} />
          </Pressable>
          <View style={styles.leagueTitleRow}>
            <SportIcon
              sport={match?.sport ?? "football"}
              size={14}
              color={COLORS.betclicRed}
            />
            <Text numberOfLines={1} style={styles.leagueTitle}>
              {match?.league ?? "Rencontre"}
            </Text>
            {match?.source === "virtual" && <View style={styles.virtuBadge}><Text style={styles.virtuText}>FIFA</Text></View>}
          </View>
        </View>

        {match ? (
          <View style={styles.headerRight}>
            <View style={styles.datePill}>
              <Text style={styles.datePillText}>
                {formatMatchDateTime(match.startsAt)}
              </Text>
            </View>
          </View>
        ) : null}
      </View>

      <View style={{ marginTop: 10 }}>
        {match === undefined ? (
          <PulseFlashLoader compact />
        ) : match === null ? (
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
        ) : (
          <View style={styles.stack}>
            {/* Bandeau du match : logos, score et actions */}
            <View style={styles.heroWrap}>
              <Image source={STADIUM_BG} style={styles.heroBg} resizeMode="cover" />
              <LinearGradient
                colors={[
                  "rgba(6,8,12,0.82)",
                  "rgba(6,8,12,0.46)",
                  "rgba(6,8,12,0.92)",
                ]}
                locations={[0, 0.4, 1]}
                style={StyleSheet.absoluteFill}
              />

              <View style={styles.heroBody}>
                <View style={styles.heroStatusRow}>
                  {isLive ? (
                    <View style={styles.heroLivePill}>
                      {match.suspended ? (
                        <Lock size={11} color="#ffffff" strokeWidth={2.6} />
                      ) : (
                        <>
                          <View style={styles.heroLiveDot} />
                          <Text style={styles.heroLiveText}>{heroLiveLabel}</Text>
                        </>
                      )}
                    </View>
                  ) : (
                    <View style={styles.heroChip}>
                      <Text style={styles.heroChipText}>
                        {isFinished ? "Terminé" : "À venir"}
                      </Text>
                    </View>
                  )}
                  {match.source === "virtual" ? (
                    <View style={styles.heroChip}>
                      <Text style={styles.heroChipText}>FIFA</Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.heroTeams}>
                  <View style={styles.heroTeam}>
                    <TeamAvatar
                      name={match.homeTeam}
                      logo={match.homeLogo}
                      size="lg"
                    />
                    <Text numberOfLines={2} style={styles.heroTeamName}>
                      {match.homeTeam}
                    </Text>
                    {(match.redHome ?? 0) > 0 ? (
                      <View style={styles.redCardPill}>
                        <Text style={styles.redCardText}>🟥 ×{match.redHome}</Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.heroScoreBox}>
                    {isLive || isFinished ? (
                      <View style={styles.heroScorePill}>
                        <Text
                          style={[
                            styles.heroScoreDigit,
                            isFinished &&
                              (match.homeScore ?? 0) > (match.awayScore ?? 0) &&
                              styles.heroScoreDigitWin,
                          ]}
                        >
                          {match.homeScore ?? 0}
                        </Text>
                        <Text style={styles.heroScoreSep}>-</Text>
                        <Text
                          style={[
                            styles.heroScoreDigit,
                            isFinished &&
                              (match.awayScore ?? 0) > (match.homeScore ?? 0) &&
                              styles.heroScoreDigitWin,
                          ]}
                        >
                          {match.awayScore ?? 0}
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.heroVs}>VS</Text>
                    )}
                  </View>

                  <View style={styles.heroTeam}>
                    <TeamAvatar
                      name={match.awayTeam}
                      logo={match.awayLogo}
                      size="lg"
                    />
                    <Text numberOfLines={2} style={styles.heroTeamName}>
                      {match.awayTeam}
                    </Text>
                    {(match.redAway ?? 0) > 0 ? (
                      <View style={styles.redCardPill}>
                        <Text style={styles.redCardText}>🟥 ×{match.redAway}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                {canToggleTracker || isFinished ? (
                  <View style={styles.heroActions}>
                    {canToggleTracker ? (
                      <Pressable
                        onPress={() => setShowTracker((s) => !s)}
                        style={[
                          styles.heroAction,
                          showTracker && styles.heroActionActive,
                        ]}
                      >
                        {isReal ? (
                          <BarChart3
                            size={13}
                            color={showTracker ? "#ffffff" : "#0f766e"}
                            strokeWidth={2.4}
                          />
                        ) : (
                          <Radio
                            size={13}
                            color={showTracker ? "#ffffff" : COLORS.betclicRed}
                            strokeWidth={2.4}
                          />
                        )}
                        <Text
                          style={[
                            styles.heroActionText,
                            showTracker && styles.heroActionTextActive,
                          ]}
                        >
                          {isReal
                            ? showTracker
                              ? "Masquer stats"
                              : "Stats officielles"
                            : showTracker
                              ? "Masquer 2D"
                              : "Terrain 2D"}
                        </Text>
                      </Pressable>
                    ) : null}

                    {isFinished ? (
                      <Pressable
                        onPress={() => router.push(`/resultats/${match.id}`)}
                        style={[styles.heroAction, styles.heroActionGhost]}
                      >
                        <Text
                          style={[
                            styles.heroActionText,
                            styles.heroActionTextGhost,
                          ]}
                        >
                          Bilan du résultat
                        </Text>
                        <ChevronRight
                          size={13}
                          color="#ffffff"
                          strokeWidth={2.4}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>

            {/* Terrain 2D ou Stats officielles à la demande */}
            {showTracker && !isReal && isLive ? (
              <LiveMatchTracker match={match} />
            ) : null}

            {showTracker && realStatsAvailable ? (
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

            {/* Onglets de catégories + accordéons de marchés */}
            {isFinished || groups.length === 0 ? (
              <View style={styles.closedMarketsCard}>
                <Text style={styles.closedMarketsTitle}>
                  {isFinished
                    ? "Rencontre terminée — marchés clôturés."
                    : "Aucun marché ouvert pour le moment."}
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.catTabsRow}
                >
                  {CATEGORY_TABS.map((t) => {
                    const count =
                      t.key === "all"
                        ? groups.length
                        : groups.filter((g) => inferCategory(g) === t.key)
                            .length;
                    if (t.key !== "all" && count === 0) return null;
                    const active = category === t.key;
                    return (
                      <Pressable
                        key={t.key}
                        onPress={() => setCategory(t.key)}
                        style={[
                          styles.catTabPill,
                          active && styles.catTabPillActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.catTabLabel,
                            active && styles.catTabLabelActive,
                          ]}
                        >
                          {t.label}
                        </Text>
                        <Text
                          style={[
                            styles.catTabCount,
                            active && styles.catTabCountActive,
                          ]}
                        >
                          {count}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                {suspended ? (
                  <View style={styles.suspendedNotice}>
                    <Text style={styles.suspendedNoticeText}>
                      Marchés suspendus momentanément…
                    </Text>
                  </View>
                ) : null}

                <View style={{ gap: 8 }}>
                  {filteredGroups.map((g) => {
                    const isOpen =
                      category !== "all"
                        ? (openMap[g.key] ?? true)
                        : Boolean(openMap[g.key]);
                    const comboSelectedKey =
                      comboLegs.find(
                        (l) =>
                          l.uid === `sport-${match.id}` && l.market === g.key
                      )?.selection ?? null;

                    return (
                      <AccordionItem
                        key={g.key}
                        match={match}
                        group={g}
                        suspended={suspended}
                        open={isOpen}
                        oddsFormat={oddsFormat}
                        selectedKey={
                          target &&
                          target.match.id === match.id &&
                          target.market === g.key
                            ? target.selection
                            : null
                        }
                        comboSelectedKey={comboSelectedKey}
                        onToggle={() =>
                          setOpenMap((prev) => ({
                            ...prev,
                            [g.key]: !(category !== "all"
                              ? (prev[g.key] ?? true)
                              : Boolean(prev[g.key])),
                          }))
                        }
                        onPick={(outcome) => {
                          if (comboQuickMode) {
                            const res = toggleComboLeg({
                              uid: `sport-${match.id}`,
                              kind: "sport",
                              matchId: match.id,
                              matchSource: match.source,
                              title: `${match.homeTeam} – ${match.awayTeam}`,
                              homeTeam: match.homeTeam,
                              awayTeam: match.awayTeam,
                              homeLogo: match.homeLogo ?? null,
                              awayLogo: match.awayLogo ?? null,
                              league: match.league,
                              market: g.key,
                              selection: outcome.key,
                              selectionLabel: outcome.label,
                              odds: outcome.odds,
                              startsAt: match.startsAt,
                              isLive: match.status === "live",
                            });
                            if (res === "full") {
                              toast({
                                kind: "error",
                                title: "Betslip complet",
                              });
                            } else if (res === "source_conflict") {
                              toast({
                                kind: "error",
                                title: "Mélange interdit",
                                description:
                                  "Impossible de mélanger match réel et match virtuel.",
                              });
                            }
                            return;
                          }
                          openBet({
                            match,
                            selection: outcome.key,
                            odds: outcome.odds,
                            label: outcome.label,
                            market: g.key,
                            marketLabel: g.label,
                          });
                        }}
                      />
                    );
                  })}
                </View>
              </View>
            )}

            {/* Chronologie compacte */}
            {cleanEvents.length > 0 ? (
              <View style={styles.timelineCard}>
                <Text style={styles.timelineHeading}>
                  CHRONOLOGIE 
                </Text>
                <View style={{ marginTop: 6 }}>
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
                          <Text style={styles.minuteText}>
                            {ev.minute}’
                          </Text>
                        </View>
                        <Text style={{ fontSize: 10 }}>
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
                      <Text style={styles.eventTeam}>
                        {ev.team === "home" ? match.homeTeam : match.awayTeam}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  content: {
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 24,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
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
  virtuBadge: { backgroundColor: "#16a34a1a", paddingHorizontal: 5, paddingVertical: 2, borderRadius: 4 },
  virtuText: { color: "#15803d", fontSize: 9 },
  leagueTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  leagueTitle: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: "700",
    color: COLORS.ink,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  datePill: {
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  datePillText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.mist,
    fontVariant: ["tabular-nums"],
  },
  loaderBox: {
    paddingVertical: 44,
    alignItems: "center",
  },
  notFoundCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    padding: 16,
    alignItems: "center",
  },
  notFoundTitle: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
  },
  notFoundSub: {
    marginTop: 2,
    fontSize: 10.5,
    color: COLORS.mist,
    textAlign: "center",
  },
  notFoundActions: {
    marginTop: 12,
    flexDirection: "row",
    gap: 8,
  },
  retryGrayBtn: {
    borderRadius: 8,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  retryGrayText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  redBtn: {
    borderRadius: 8,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 14,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  redBtnText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: "#ffffff",
  },
  stack: {
    gap: 10,
  },
  heroWrap: {
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#0b0e14",
    shadowColor: "#0b0e14",
    shadowOpacity: 0.18,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  heroBg: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
  },
  heroBody: {
    padding: 14,
    gap: 14,
    minHeight: 178,
    justifyContent: "space-between",
  },
  heroStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  heroLivePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    backgroundColor: "rgba(225,0,20,0.92)",
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  heroLiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#ffffff",
  },
  heroLiveText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
    letterSpacing: 0.2,
  },
  heroChip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.26)",
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  heroChipText: {
    fontSize: 9.5,
    fontWeight: "700",
    color: "#ffffff",
    letterSpacing: 0.3,
  },
  heroTeams: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  heroTeam: {
    flex: 1,
    alignItems: "center",
    gap: 7,
  },
  heroTeamName: {
    fontSize: 12,
    fontWeight: "700",
    color: "#ffffff",
    textAlign: "center",
    lineHeight: 15,
    textShadowColor: "rgba(0,0,0,0.45)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  heroScoreBox: {
    minWidth: 88,
    alignItems: "center",
    paddingTop: 6,
  },
  heroScorePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.30)",
    backgroundColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 14,
    paddingVertical: 5,
  },
  heroScoreDigit: {
    fontSize: 23,
    fontWeight: "800",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
    lineHeight: 27,
  },
  heroScoreDigitWin: {
    color: "#fecdd3",
  },
  heroScoreSep: {
    fontSize: 18,
    fontWeight: "700",
    color: "rgba(255,255,255,0.55)",
    marginTop: -2,
  },
  heroVs: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.2,
    color: "rgba(255,255,255,0.92)",
  },
  redCardPill: {
    borderRadius: 5,
    backgroundColor: "rgba(225,0,20,0.9)",
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  redCardText: {
    fontSize: 8.5,
    fontWeight: "600",
    color: "#ffffff",
  },
  heroActions: {
    flexDirection: "row",
    gap: 8,
  },
  heroAction: {
    flex: 1,
    height: 34,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.95)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  heroActionActive: {
    backgroundColor: "rgba(10,14,22,0.88)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.24)",
  },
  heroActionGhost: {
    backgroundColor: "rgba(225,0,20,0.18)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.20)",
  },
  heroActionText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.ink,
  },
  heroActionTextActive: {
    color: "#ffffff",
  },
  heroActionTextGhost: {
    color: "#ffffff",
  },
  closedMarketsCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    padding: 14,
    alignItems: "center",
  },
  closedMarketsTitle: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.ink,
    textAlign: "center",
  },
  catTabsRow: {
    marginHorizontal: -8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    flexDirection: "row",
    gap: 6,
  },
  catTabPill: {
    height: 30,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  catTabPillActive: {
    backgroundColor: COLORS.betclicRed,
  },
  catTabLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.mist,
  },
  catTabLabelActive: {
    color: "#ffffff",
  },
  catTabCount: {
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  catTabCountActive: {
    color: "rgba(255,255,255,0.8)",
  },
  suspendedNotice: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(245,158,11,0.35)",
    backgroundColor: "rgba(245,158,11,0.12)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: "center",
  },
  suspendedNoticeText: {
    fontSize: 10,
    fontWeight: "500",
    color: "#92400e",
  },
  timelineCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    padding: 12,
  },
  timelineHeading: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
    color: COLORS.mist,
  },
  timelineRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 6,
  },
  timelineDivider: {
    borderTopWidth: 1,
    borderTopColor: "rgba(228,230,235,0.6)",
  },
  timelineLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  minuteBox: {
    minWidth: 28,
    borderRadius: 4,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 4,
    paddingVertical: 2,
    alignItems: "center",
  },
  minuteText: {
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  playerName: {
    flex: 1,
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.ink,
  },
  eventTeam: {
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
  },
});
