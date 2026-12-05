import React, { useCallback, useEffect, useMemo, useState } from "react";

import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react-native";
import { useQueryClient } from "@tanstack/react-query";
import { LiveMatchTracker } from "@/components/live-match-tracker";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import {
  forceRefreshMobileMatchDetail,
  useMobileMatchDetailQuery,
} from "@/lib/party-realtime";
import {
  AccordionItem,
  sanitizeMatchMarkets,
} from "@/components/market-sheet";
import {
  isHalfPeriodMarket,
  MatchHero,
  type MatchHeroTab,
} from "@/components/match-hero";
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
  const [topTab, setTopTab] = useState<MatchHeroTab>("info");
  const [period, setPeriod] = useState<"ft" | "ht">("ft");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [initializedMatchId, setInitializedMatchId] = useState<number | null>(
    null
  );
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    null
  );
  const [refreshing, setRefreshing] = useState(false);

  if (matchId !== prevId) {
    setPrevId(matchId);
    setTopTab("info");
    setPeriod("ft");
    setInitializedMatchId(null);
    setFullMarketsOpenedId(null);
    setOpenMap({});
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

  const filteredGroups = useMemo(
    () =>
      period === "ht"
        ? groups.filter((g) => isHalfPeriodMarket(g.key))
        : groups.filter((g) => !isHalfPeriodMarket(g.key)),
    [groups, period]
  );

  const cleanEvents = useMemo(
    () => (match ? sanitizeMatchEvents(match.events) : []),
    [match]
  );

  const clockSnap = useLiveMatchClockSnapshot(match ?? null, match?.minute);
  const halfPillLabel =
    match?.status === "live" && !clockSnap.isHalfTime && clockSnap.gameMinute > 45
      ? "2ème mi-temps"
      : "1ère mi-temps";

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
            <MatchHero
              match={match}
              events={cleanEvents}
              tab={topTab}
              onChangeTab={setTopTab}
              onBack={() => router.back("/matchs")}
            />

            {topTab === "diffusion" ? (
              <View style={{ gap: 10 }}>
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
                      Diffusion indisponible pour cette rencontre.
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Panneau blanc : périodes + marchés */}
            {topTab === "info" ? (
              <View style={styles.panel}>
                <View style={styles.periodRow}>
                  <Pressable
                    onPress={() => setPeriod("ft")}
                    style={[
                      styles.periodPill,
                      period === "ft" && styles.periodPillActive,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.periodText,
                        period === "ft" && styles.periodTextActive,
                      ]}
                    >
                      Temps réglementaire
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setPeriod("ht")}
                    style={[
                      styles.periodPill,
                      period === "ht" && styles.periodPillActive,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.periodText,
                        period === "ht" && styles.periodTextActive,
                      ]}
                    >
                      {halfPillLabel}
                    </Text>
                  </Pressable>
                </View>

                {isFinished || groups.length === 0 ? (
                  <View style={styles.panelEmpty}>
                    <Text style={styles.panelEmptyText}>
                      {isFinished
                        ? "Rencontre terminée — marchés clôturés."
                        : "Aucun marché ouvert pour le moment."}
                    </Text>
                  </View>
                ) : filteredGroups.length === 0 ? (
                  <View style={styles.panelEmpty}>
                    <Text style={styles.panelEmptyText}>
                      Aucun marché pour cette période.
                    </Text>
                  </View>
                ) : (
                  <View>
                    {suspended ? (
                      <View style={styles.suspendedNotice}>
                        <Text style={styles.suspendedNoticeText}>
                          Marchés suspendus momentanément…
                        </Text>
                      </View>
                    ) : null}

                    {filteredGroups.map((g) => {
                      const isOpen = Boolean(openMap[g.key]);
                      const comboSelectedKey =
                        comboLegs.find(
                          (l) =>
                            l.uid === `sport-${match.id}` && l.market === g.key
                        )?.selection ?? null;

                      return (
                        <AccordionItem
                          key={g.key}
                          variant="list"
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
                              [g.key]: !Boolean(prev[g.key]),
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
                )}

                {isFinished ? (
                  <Pressable
                    onPress={() => router.push(`/resultats/${match.id}`)}
                    style={styles.resultLink}
                  >
                    <Text style={styles.resultLinkText}>
                      Bilan du résultat
                    </Text>
                    <ChevronRight
                      size={14}
                      color={COLORS.betclicRed}
                      strokeWidth={2.4}
                    />
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {topTab === "diffusion" && isFinished ? (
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
            ) : null}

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
  panel: {
    marginTop: -18,
    marginHorizontal: 0,
    paddingTop: 12,
    paddingBottom: 4,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  periodRow: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 12,
    justifyContent: "center",
  },
  periodPill: {
    flex: 1,
    maxWidth: 210,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  periodPillActive: {
    backgroundColor: COLORS.betclicRed,
    borderColor: COLORS.betclicRed,
  },
  periodText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: COLORS.ink,
  },
  periodTextActive: {
    color: "#ffffff",
    fontWeight: "700",
  },
  panelEmpty: {
    paddingHorizontal: 16,
    paddingVertical: 26,
    alignItems: "center",
  },
  panelEmptyText: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.mist,
    textAlign: "center",
  },
  resultLink: {
    marginTop: 6,
    marginHorizontal: 12,
    marginBottom: 8,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: "rgba(225,0,20,0.08)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  resultLinkText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.betclicRed,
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
