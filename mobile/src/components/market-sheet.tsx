import { useSelectionOdds } from "@/lib/use-selection-odds";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  BarChart3,
  ChevronDown,
  Lock,
  Paintbrush,
  Radio,
  X,
} from "lucide-react-native";
import { useApp, type ComboSelection } from "@/context/app-context";
import {
  type ClientMatch,
  type MarketGroup,
  type MarketOutcome,
} from "@/lib/api";
import { formatOdds } from "@/lib/format";
import { useMobileMatchDetailQuery } from "@/lib/party-realtime";
import { useLiveMatchClockSnapshot } from "./live-match-clock";
import { COLORS, triggerHaptic } from "@/theme/tokens";
import { LiveMatchTracker } from "./live-match-tracker";
import { formatGoalSummary, LiveStatusBadge } from "./match-card";
import {
  OddsTrendCorner,
  oddsTrendTextColor,
  useOddsDisplay,
} from "./odds-trend-corner";
import { hasAnyRealStats, RealMatchStatsCard } from "./real-match-stats-card";
import { SportIcon } from "./sport-icon";
import { TeamAvatar } from "./team-avatar";

export type SheetCategory =
  "all" | "main" | "halftime" | "secondhalf" | "goals" | "teams" | "scores";

export const CATEGORY_TABS: Array<{ key: SheetCategory; label: string }> = [
  { key: "all", label: "Temps réglementaire" },
  { key: "halftime", label: "1ère mi-temps" },
  { key: "secondhalf", label: "2ème mi-temps" },
  { key: "goals", label: "Buts" },
  { key: "teams", label: "Équipes" },
  { key: "scores", label: "Scores" },
];

const TWO_COL_MARKETS = new Set([
  "dnb",
  "btts",
  "odd_even",
  "result_total",
  "result_btts",
  "result_total_lines",
  "total_three_way",
  "team_total_exact",
  "btts_total_lines",
  "team_goal_band",
  "score_group",
  "draw_with_goals",
  "dc_btts",
  "goal_range",
  "winning_margin",
  "home_to_nil",
  "away_to_nil",
  "home_clean_sheet",
  "away_clean_sheet",
]);

const SHORT_MONTHS = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];

export function formatMatchDateTime(iso: string | Date): string {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} · ${hh}:${mm}`;
}

export function marketFamilyLabel(label: string): string {
  return label
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\.?\s*(?:1ère|2ème|1re|2e)\s*mi-temps\s*$/i, "")
    .replace(/\s*[–—]\s*.*$/, "")
    .trim();
}

/** Clé de filtre d'une famille. */
export function familyCategoryKey(label: string): string {
  return `fam:${marketFamilyLabel(label)}`;
}

/** Un marché appartient-il à la catégorie/famille sélectionnée ? */
export function matchesCategory(g: MarketGroup, category: string): boolean {
  if (category === "all") return true;
  if (category.startsWith("fam:")) {
    return marketFamilyLabel(g.label) === category.slice(4);
  }
  return inferCategory(g) === category;
}

/**
 * Pastilles de filtres : uniquement les familles réellement présentes sur ce match,
 * les plus fournies d'abord (« si disponibles »).
 */
export function familyFilterItems(
  groups: MarketGroup[],
): Array<{ key: string; label: string }> {
  const counts = new Map<string, { label: string; count: number; order: number }>();
  groups.forEach((g, index) => {
    const label = marketFamilyLabel(g.label);
    if (!label) return;
    const hit = counts.get(label);
    if (hit) hit.count += 1;
    else counts.set(label, { label, count: 1, order: index });
  });
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .map((entry) => ({ key: `fam:${entry.label}`, label: entry.label }));
}

export function inferCategory(g: MarketGroup): Exclude<SheetCategory, "all"> {
  // Les grilles mémorisées peuvent encore porter « halftime » pour les clés
  // `h2_*` : la clé prime (2e mi-temps) tant que l'ancienne classification
  // traîne en base, sinon l'onglet « 2ème mi-temps » reste vide et disparaît.
  if (g.key.startsWith("h2_")) return "secondhalf";
  const apiCategory = g.category as string | undefined;
  if (
    apiCategory === "main" ||
    apiCategory === "halftime" ||
    apiCategory === "secondhalf" ||
    apiCategory === "goals" ||
    apiCategory === "teams" ||
    apiCategory === "scores"
  ) {
    return apiCategory;
  }
  if (
    [
      "result",
      "dnb",
      "double_chance",
      "handicap_euro",
      "handicap",
      "result_total",
      "result_btts",
      "result_total_lines",
      "total_three_way",
      "team_total_exact",
      "btts_total_lines",
      "team_goal_band",
      "score_group",
      "draw_with_goals",
      "dc_btts",
      "ht_ft",
    ].includes(g.key)
  ) {
    return "main";
  }
  if (["ht_result", "ht_total_ou"].includes(g.key) || g.key.startsWith("ht_")) {
    return "halftime";
  }
  if (g.key.startsWith("sh_") || g.key.includes("second_half")) {
    return "secondhalf";
  }
  if (
    [
      "score_exact",
      "correct_score",
      "exact_score",
      "winning_margin",
      "ht_ft",
    ].includes(g.key)
  ) {
    return "scores";
  }
  if (
    [
      "total_ou",
      "btts",
      "total_exact",
      "odd_even",
      "goal_range",
      "total_goals",
      "goals_range",
    ].includes(g.key)
  ) {
    return "goals";
  }
  return "teams";
}

export function sanitizeMatchMarkets(
  raw: MarketGroup[] | undefined,
): MarketGroup[] {
  if (!raw) return [];
  // Parité stricte avec le web et avec le bookmaker : « autre score » reste affiché
  // (le book le cote, il fait donc partie de la grille de score exact).
  return raw.filter((g) => (g.rows ? g.rows.length > 0 : g.outcomes.length > 0));
}

function OutcomeCell({
  o,
  suspended,
  selected,
  inCombo,
  oddsFormat,
  comboSelection,
  onPick,
}: {
  o: MarketOutcome;
  suspended: boolean;
  selected?: boolean;
  inCombo?: boolean;
  oddsFormat: "decimal" | "fractional";
  comboSelection: ComboSelection;
  onPick: (odds: number) => void;
}) {
  const { toggleComboLeg, toast, hapticsEnabled } = useApp();
  const active = Boolean(selected || inCombo);
  const currentOdds = useSelectionOdds(comboSelection.matchId ?? 0, comboSelection.market, comboSelection.selection, o.odds);
  const { shown, trend } = useOddsDisplay(currentOdds);

  const handleLongPress = () => {
    if (suspended) return;

    const res = toggleComboLeg({ ...comboSelection, odds: currentOdds });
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
        description: `${comboSelection.title} · ${comboSelection.selectionLabel}`,
      });
    } else if (res === "removed") {
      toast({ kind: "info", title: "Retiré du coupon" });
    }
  };

  return (
    <Pressable
      disabled={suspended}
      onPress={() => {
        if (suspended) return;
        triggerHaptic("light", hapticsEnabled);
        onPick(currentOdds);
      }}
      onLongPress={handleLongPress}
      delayLongPress={260}
      style={({ pressed }) => [
        styles.outcomeBtn,
        selected
          ? styles.outcomeBtnSelected
          : inCombo
            ? styles.outcomeBtnCombo
            : styles.outcomeBtnIdle,
        pressed && !suspended && { transform: [{ scale: 0.98 }] },
        suspended && { opacity: 0.5 },
      ]}
    >
      {!suspended ? <OddsTrendCorner trend={trend} inverted={active} /> : null}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.65}
        ellipsizeMode="clip"
        style={[
          styles.outcomeShort,
          active ? { color: "rgba(255,255,255,0.9)" } : { color: COLORS.mist },
        ]}
      >
        {o.short ?? o.shortLabel ?? o.label}
      </Text>
      {suspended ? (
        <Lock size={12} color={COLORS.dim} strokeWidth={2.3} />
      ) : (
        <Text
          style={[
            styles.outcomeOdds,
            { color: oddsTrendTextColor(trend, active) },
          ]}
        >
          {formatOdds(shown, oddsFormat)}
        </Text>
      )}
    </Pressable>
  );
}

export function AccordionItem({
  match,
  group,
  suspended,
  open,
  oddsFormat,
  selectedKey,
  comboSelectedKey,
  onToggle,
  onPick,
  variant = "card",
}: {
  match: ClientMatch;
  group: MarketGroup;
  suspended: boolean;
  open: boolean;
  oddsFormat: "decimal" | "fractional";
  selectedKey: string | null;
  comboSelectedKey: string | null;
  onToggle: () => void;
  onPick: (o: MarketOutcome) => void;
  /** `list` : ligne de liste pleine largeur (fiche match), `card` : carte arrondie. */
  variant?: "card" | "list";
}) {
  const isList = variant === "list";
  const outcomesCount =
    group.outcomes.length ||
    (group.rows ? group.rows.reduce((n, r) => n + r.outcomes.length, 0) : 0);
  const isScoreExact =
    group.key === "score_exact" ||
    group.key === "correct_score" ||
    group.key === "exact_score";
  const twoCols =
    !group.rows &&
    !isScoreExact &&
    (TWO_COL_MARKETS.has(group.key) || group.outcomes.length <= 2);

  const makeComboSelection = (o: MarketOutcome): ComboSelection => ({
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
    market: group.key,
    selection: o.key,
    selectionLabel: o.label,
    odds: o.odds,
    startsAt: match.startsAt,
    isLive: match.status === "live",
  });

  // Chunk flat outcomes into rows of 2 or 3 for crisp flex rows
  const chunkSize = twoCols ? 2 : 3;
  const outcomeRows: MarketOutcome[][] = [];
  if (!group.rows) {
    for (let i = 0; i < group.outcomes.length; i += chunkSize) {
      outcomeRows.push(group.outcomes.slice(i, i + chunkSize));
    }
  }

  return (
    <View style={isList ? styles.accListRow : styles.accCard}>
      <Pressable
        onPress={onToggle}
        style={({ pressed }) => [
          isList ? styles.accListHeader : styles.accHeader,
          !isList && (open ? styles.accHeaderOpen : styles.accHeaderClosed),
          pressed && { backgroundColor: isList ? "#f7f8fa" : COLORS.elev },
        ]}
      >
        <Text style={isList ? styles.accListTitle : styles.accTitle}>
          {group.label}
        </Text>
        {isList ? (
          <View style={styles.accListMeta}>
            {open ? null : (
              <Text style={styles.accListCount}>({outcomesCount})</Text>
            )}
            <Paintbrush size={16} color="#9aa1ad" strokeWidth={2} />
            <ChevronDown
              size={18}
              color={COLORS.betclicRed}
              strokeWidth={2.4}
              style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
            />
          </View>
        ) : (
          <ChevronDown
            size={14}
            color={open ? COLORS.ink : COLORS.dim}
            strokeWidth={2.2}
            style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
          />
        )}
      </Pressable>

      {open ? (
        <View style={isList ? styles.accListBody : styles.accBody}>
          {group.rows && group.rows.length > 0 ? (
            <View style={{ gap: 6 }}>
              {(group.rows[0]?.outcomes.length ?? 2) === 3 ? (
                <View style={styles.tableHeadRow}>
                  <Text style={styles.tableHeadLabelCol}>HCAP</Text>
                  <Text style={styles.tableHeadCol}>V1</Text>
                  <Text style={styles.tableHeadCol}>X</Text>
                  <Text style={styles.tableHeadCol}>V2</Text>
                </View>
              ) : group.key === "handicap_asian" ? (
                <View style={styles.tableHeadRow}>
                  <Text style={styles.tableHeadLabelCol}>HANDICAP</Text>
                  <Text style={styles.tableHeadCol}>V1</Text>
                  <Text style={styles.tableHeadCol}>V2</Text>
                </View>
              ) : (
                <View style={styles.tableHeadRow}>
                  <Text style={styles.tableHeadLabelCol}>TOTAL</Text>
                  <Text style={styles.tableHeadCol}>PLUS DE</Text>
                  <Text style={styles.tableHeadCol}>MOINS DE</Text>
                </View>
              )}

              {group.rows.map((row) => (
                <View key={row.label} style={styles.tableDataRow}>
                  <View style={styles.rowLineBox}>
                    <Text style={styles.rowLineText}>{row.label}</Text>
                  </View>
                  {row.outcomes.map((o) => (
                    <View key={o.key} style={{ flex: 1 }}>
                      <OutcomeCell
                        o={o}
                        suspended={suspended}
                        selected={selectedKey === o.key}
                        inCombo={comboSelectedKey === o.key}
                        oddsFormat={oddsFormat}
                        comboSelection={makeComboSelection(o)}
                        onPick={(odds) => onPick({ ...o, odds })}
                      />
                    </View>
                  ))}
                </View>
              ))}
            </View>
          ) : (
            <View style={{ gap: 6 }}>
              {outcomeRows.map((rowItems, rIdx) => (
                <View key={rIdx} style={styles.flatRow}>
                  {rowItems.map((o) => (
                    <View key={o.key} style={{ flex: 1 }}>
                      <OutcomeCell
                        o={o}
                        suspended={suspended}
                        selected={selectedKey === o.key}
                        inCombo={comboSelectedKey === o.key}
                        oddsFormat={oddsFormat}
                        comboSelection={makeComboSelection(o)}
                        onPick={(odds) => onPick({ ...o, odds })}
                      />
                    </View>
                  ))}
                  {!twoCols &&
                    rowItems.length < 3 &&
                    Array.from({ length: 3 - rowItems.length }).map((_, k) => (
                      <View key={`spacer-${k}`} style={{ flex: 1 }} />
                    ))}
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

export function MarketSheet() {
  const {
    marketMatch,
    closeMarkets,
    openBet,
    oddsFormat,
    target,
    feedMatches,
    comboLegs,
    comboQuickMode,
    toggleComboLeg,
    toast,
    dataSaverMode,
  } = useApp();

  const [category, setCategory] = useState<SheetCategory>("all");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [prevMatchId, setPrevMatchId] = useState<number | null>(null);
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    null,
  );
  const [showTracker, setShowTracker] = useState(false);

  const sharedFromFeed = useMemo(
    () =>
      marketMatch && feedMatches
        ? (feedMatches.find((m) => m.id === marketMatch.id) ?? null)
        : null,
    [marketMatch, feedMatches],
  );

  const detailQuery = useMobileMatchDetailQuery(marketMatch?.id ?? 0, {
    enabled: Boolean(marketMatch),
    dataSaver: dataSaverMode,
    initialMatch:
      marketMatch &&
      (marketMatch.status === "finished" ||
        (marketMatch.markets?.length ?? 0) > 1)
        ? marketMatch
        : null,
    isFinished:
      marketMatch?.status === "finished" ||
      sharedFromFeed?.status === "finished",
  });

  const effectiveSource = useMemo(() => {
    if (!marketMatch) return null;
    const fetched = detailQuery.data?.match;
    if (fetched && fetched.id === marketMatch.id) return fetched;
    return sharedFromFeed ?? marketMatch;
  }, [detailQuery.data?.match, marketMatch, sharedFromFeed]);

  // Anti-vidage : on conserve le dernier groupe connu pour ce match si la
  // source revient momentanément sans marchés (rafraîchissement).
  const lastGroupsRef = useRef<MarketGroup[]>([]);
  const lastGroupsMatchIdRef = useRef<number | null>(null);
  const groups = useMemo(() => {
    const next = sanitizeMatchMarkets(effectiveSource?.markets);
    if (next.length > 0) {
      lastGroupsRef.current = next;
      lastGroupsMatchIdRef.current = effectiveSource?.id ?? null;
      return next;
    }
    if (
      effectiveSource &&
      effectiveSource.id === lastGroupsMatchIdRef.current &&
      lastGroupsRef.current.length > 0
    ) {
      return lastGroupsRef.current;
    }
    return next;
  }, [effectiveSource]);

  if (effectiveSource && effectiveSource.id !== prevMatchId) {
    setPrevMatchId(effectiveSource.id);
    setFullMarketsOpenedId(groups.length > 1 ? effectiveSource.id : null);
    setCategory("all");
    setShowTracker(false);
    const initialOpen: Record<string, boolean> = {};
    for (const key of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === key)) initialOpen[key] = true;
    }
    if (Object.keys(initialOpen).length === 0) {
      for (const g of groups.slice(0, 2)) initialOpen[g.key] = true;
    }
    setOpenMap(initialOpen);
  } else if (
    effectiveSource &&
    groups.length > 1 &&
    fullMarketsOpenedId !== effectiveSource.id
  ) {
    setFullMarketsOpenedId(effectiveSource.id);
    const initialOpen: Record<string, boolean> = {};
    for (const key of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === key)) initialOpen[key] = true;
    }
    if (Object.keys(initialOpen).length === 0) {
      for (const g of groups.slice(0, 2)) initialOpen[g.key] = true;
    }
    setOpenMap((prev) => ({ ...initialOpen, ...prev }));
  } else if (!effectiveSource && prevMatchId !== null) {
    setPrevMatchId(null);
    setFullMarketsOpenedId(null);
    setOpenMap({});
  }

  // En direct, un seul onglet de période : celui du temps écoulé (« regarde le
  // temps écoulé »). Un onglet de période non courant est masqué au lieu d'être
  // affiché à côté de son contenu (« 1ère mi-temps » pendant la 2e période).
  const clock = useLiveMatchClockSnapshot(
    effectiveSource,
    effectiveSource?.minute ?? null,
  );
  const livePeriodKey: SheetCategory | null =
    effectiveSource?.status !== "live"
      ? null
      : clock.isHalfTime
        ? "halftime"
        : clock.gameMinute > 45
          ? "secondhalf"
          : "halftime";
  const effectiveCategory: SheetCategory =
    livePeriodKey == null ||
    (category !== "halftime" && category !== "secondhalf") ||
    category === livePeriodKey
      ? category
      : "all";

  const filteredGroups = useMemo(() => {
    if (effectiveCategory === "all") return groups;
    return groups.filter((g) => inferCategory(g) === effectiveCategory);
  }, [groups, effectiveCategory]);

  if (!effectiveSource) return null;

  const isLive = effectiveSource.status === "live";
  const isFinished = effectiveSource.status === "finished";
  const isReal = effectiveSource.source === "manual";
  const realStatsAvailable =
    isReal && hasAnyRealStats(effectiveSource.realStats);
  const suspended = Boolean(effectiveSource.suspended);
  const { homeGoals, awayGoals } = formatGoalSummary(
    effectiveSource.events,
    effectiveSource.homeScore,
    effectiveSource.awayScore,
  );
  const hasGoals = homeGoals.length > 0 || awayGoals.length > 0;

  return (
    <Modal
      visible={Boolean(effectiveSource)}
      transparent
      animationType="slide"
      onRequestClose={closeMarkets}
    >
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={closeMarkets} />

        <View style={styles.sheet}>
          <View style={styles.fixedTop}>
            <View style={styles.grabber} />

            <View style={styles.topRow}>
              <View style={styles.leagueInfo}>
                <SportIcon
                  sport={effectiveSource.sport}
                  size={14}
                  color={COLORS.dim}
                />
                <Text numberOfLines={1} style={styles.leagueText}>
                  {effectiveSource.league}
                </Text>
              </View>

              <View style={styles.topActions}>
                <View style={styles.datePill}>
                  <Text style={styles.datePillText}>
                    {formatMatchDateTime(effectiveSource.startsAt)}
                  </Text>
                </View>

                {(isLive || isFinished) &&
                (isReal ? realStatsAvailable : true) ? (
                  <Pressable
                    onPress={() => setShowTracker((s) => !s)}
                    style={[
                      styles.trackerPill,
                      showTracker && styles.trackerPillActive,
                    ]}
                  >
                    {isReal ? (
                      <BarChart3
                        size={12}
                        color={showTracker ? "#ffffff" : COLORS.mist}
                        strokeWidth={2.4}
                      />
                    ) : (
                      <Radio
                        size={12}
                        color={showTracker ? "#ffffff" : COLORS.mist}
                        strokeWidth={2.4}
                      />
                    )}
                    <Text
                      style={[
                        styles.trackerPillText,
                        showTracker && { color: "#ffffff" },
                      ]}
                    >
                      {isReal
                        ? isLive
                          ? "Stats live"
                          : "Stats"
                        : isLive
                          ? "Terrain 2D"
                          : "Stats"}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable onPress={closeMarkets} style={styles.closeBtn}>
                  <X size={16} color={COLORS.mist} strokeWidth={2.2} />
                </Pressable>
              </View>
            </View>

            {/* Scoreboard avec noms complets */}
            <View style={styles.scoreCard}>
              <View style={styles.scoreGrid}>
                <View style={styles.homeSide}>
                  <TeamAvatar
                    name={effectiveSource.homeTeam}
                    logo={effectiveSource.homeLogo}
                    size="sm"
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.clubName}>
                      {effectiveSource.homeTeam}
                    </Text>
                    {(effectiveSource.redHome ?? 0) > 0 ? (
                      <Text style={styles.redLabel}>
                        🟥 {effectiveSource.redHome} rouge
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View style={styles.centerScore}>
                  {isLive || isFinished ? (
                    <>
                      <View style={{ marginBottom: 4 }}>
                        {isFinished ? (
                          <Text style={styles.finSmall}>Terminé</Text>
                        ) : (
                          <LiveStatusBadge
                            match={effectiveSource}
                            minute={effectiveSource.minute}
                            suspended={suspended}
                          />
                        )}
                      </View>
                      <Text style={styles.scoreDigits}>
                        {effectiveSource.homeScore ?? 0} –{" "}
                        {effectiveSource.awayScore ?? 0}
                      </Text>
                      {isReal &&
                      effectiveSource.htHomeScore != null &&
                      effectiveSource.htAwayScore != null ? (
                        <Text style={styles.htText}>
                          MT {effectiveSource.htHomeScore} -{" "}
                          {effectiveSource.htAwayScore}
                        </Text>
                      ) : null}
                    </>
                  ) : (
                    <Text style={styles.vsText}>VS</Text>
                  )}
                </View>

                <View style={styles.awaySide}>
                  <View style={{ flex: 1, alignItems: "flex-end" }}>
                    <Text style={[styles.clubName, { textAlign: "right" }]}>
                      {effectiveSource.awayTeam}
                    </Text>
                    {(effectiveSource.redAway ?? 0) > 0 ? (
                      <Text style={styles.redLabel}>
                        {effectiveSource.redAway} rouge 🟥
                      </Text>
                    ) : null}
                  </View>
                  <TeamAvatar
                    name={effectiveSource.awayTeam}
                    logo={effectiveSource.awayLogo}
                    size="sm"
                  />
                </View>
              </View>

              {hasGoals ? (
                <View style={styles.goalsRow}>
                  <Text numberOfLines={1} style={styles.goalText}>
                    {homeGoals.length > 0 ? `⚽ ${homeGoals.join(", ")}` : ""}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[styles.goalText, { textAlign: "right" }]}
                  >
                    {awayGoals.length > 0 ? `${awayGoals.join(", ")} ⚽` : ""}
                  </Text>
                </View>
              ) : null}
            </View>

            {suspended ? (
              <View style={styles.suspendedBanner}>
                <Lock size={14} color="#92400e" strokeWidth={2.3} />
                <Text style={styles.suspendedBannerText}>
                  {isReal && !isLive && effectiveSource.postponed
                    ? "Match officiellement reporté — paris suspendus jusqu'à la nouvelle programmation."
                    : isReal && !isLive && effectiveSource.kickoffReached
                      ? "Coup d'envoi officiel atteint — paris pré-match clôturés en attente du direct."
                      : isReal && isLive
                        ? "Action décisive ou actualisation en direct — cotes momentanément suspendues."
                        : isReal
                          ? "Marchés temporairement suspendus par l'opérateur."
                          : "Action en cours — réouverture automatique des cotes…"}
                </Text>
              </View>
            ) : null}

            {groups.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.catRow}
              >
                {CATEGORY_TABS.map((tab) => {
                  const count =
                    tab.key === "all"
                      ? groups.length
                      : groups.filter((g) => inferCategory(g) === tab.key)
                          .length;
                  if (tab.key !== "all" && count === 0) return null;
                  if (
                    livePeriodKey != null &&
                    (tab.key === "halftime" || tab.key === "secondhalf") &&
                    tab.key !== livePeriodKey
                  ) {
                    return null;
                  }
                  const active = effectiveCategory === tab.key;
                  return (
                    <Pressable
                      key={tab.key}
                      onPress={() => setCategory(tab.key)}
                      style={[styles.catPill, active && styles.catPillActive]}
                    >
                      <Text
                        style={[
                          styles.catLabel,
                          active && styles.catLabelActive,
                        ]}
                      >
                        {tab.label}
                      </Text>
                      <Text
                        style={[
                          styles.catCount,
                          active && styles.catCountActive,
                        ]}
                      >
                        {count}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>

          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {!isReal && (isLive || isFinished) && showTracker ? (
              <View style={{ marginBottom: 12 }}>
                <LiveMatchTracker match={effectiveSource} />
              </View>
            ) : null}
            {isReal &&
            (isLive || isFinished) &&
            showTracker &&
            realStatsAvailable ? (
              <View style={{ marginBottom: 12 }}>
                <RealMatchStatsCard
                  stats={effectiveSource.realStats}
                  homeTeam={effectiveSource.homeTeam}
                  awayTeam={effectiveSource.awayTeam}
                  homeLogo={effectiveSource.homeLogo}
                  awayLogo={effectiveSource.awayLogo}
                  htHomeScore={effectiveSource.htHomeScore}
                  htAwayScore={effectiveSource.htAwayScore}
                  compact
                />
              </View>
            ) : null}

            {isFinished || filteredGroups.length === 0 ? (
              <Text style={styles.emptyText}>
                {isFinished
                  ? "Cette rencontre est terminée — les marchés sont clôturés."
                  : "Aucun marché ouvert dans cette catégorie pour le moment."}
              </Text>
            ) : (
              <View style={{ gap: 10 }}>
                {filteredGroups.map((g) => {
                  const isOpen =
                    effectiveCategory !== "all"
                      ? (openMap[g.key] ?? true)
                      : Boolean(openMap[g.key]);
                  const comboSelectedKey =
                    comboLegs.find(
                      (l) =>
                        l.uid === `sport-${effectiveSource.id}` &&
                        l.market === g.key,
                    )?.selection ?? null;

                  return (
                    <AccordionItem
                      key={g.key}
                      match={effectiveSource}
                      group={g}
                      suspended={suspended}
                      open={isOpen}
                      oddsFormat={oddsFormat}
                      selectedKey={
                        target &&
                        target.match.id === effectiveSource.id &&
                        target.market === g.key
                          ? target.selection
                          : null
                      }
                      comboSelectedKey={comboSelectedKey}
                      onToggle={() =>
                        setOpenMap((prev) => ({
                          ...prev,
                          [g.key]: !(effectiveCategory !== "all"
                            ? (prev[g.key] ?? true)
                            : Boolean(prev[g.key])),
                        }))
                      }
                      onPick={(outcome) => {
                        if (comboQuickMode) {
                          const res = toggleComboLeg({
                            uid: `sport-${effectiveSource.id}`,
                            kind: "sport",
                            matchId: effectiveSource.id,
                            matchSource: effectiveSource.source,
                            title: `${effectiveSource.homeTeam} – ${effectiveSource.awayTeam}`,
                            homeTeam: effectiveSource.homeTeam,
                            awayTeam: effectiveSource.awayTeam,
                            homeLogo: effectiveSource.homeLogo ?? null,
                            awayLogo: effectiveSource.awayLogo ?? null,
                            league: effectiveSource.league,
                            market: g.key,
                            selection: outcome.key,
                            selectionLabel: outcome.label,
                            odds: outcome.odds,
                            startsAt: effectiveSource.startsAt,
                            isLive: effectiveSource.status === "live",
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
                        closeMarkets();
                        openBet({
                          match: effectiveSource,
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
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sheet: {
    maxHeight: "88%",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  fixedTop: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.edge,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 10,
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 999,
    backgroundColor: COLORS.edge,
    alignSelf: "center",
  },
  topRow: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  virtuBadge: {
    backgroundColor: "#16a34a1a",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
  },
  virtuText: { color: "#15803d", fontSize: 9 },
  leagueInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  leagueText: {
    flexShrink: 1,
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.mist,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  datePill: {
    height: 28,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  datePillText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  trackerPill: {
    height: 28,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  trackerPillActive: {
    backgroundColor: "#047857",
  },
  trackerPillText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.mist,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  scoreCard: {
    marginTop: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(228,230,235,0.8)",
    backgroundColor: "rgba(238,240,244,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  scoreGrid: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  homeSide: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  awaySide: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  clubName: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.ink,
    lineHeight: 16,
  },
  redLabel: {
    marginTop: 2,
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.betclicRed,
  },
  centerScore: {
    alignItems: "center",
    paddingHorizontal: 4,
  },
  scoreDigits: {
    fontSize: 14.5,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  htText: {
    marginTop: 2,
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  finSmall: {
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
  },
  vsText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.dim,
  },
  goalsRow: {
    marginTop: 8,
    borderTopWidth: 1,
    borderTopColor: "rgba(228,230,235,0.6)",
    paddingTop: 6,
    flexDirection: "row",
    gap: 8,
  },
  goalText: {
    flex: 1,
    fontSize: 10,
    color: COLORS.mist,
  },
  suspendedBanner: {
    marginTop: 8,
    borderRadius: 12,
    backgroundColor: "rgba(245,158,11,0.12)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  suspendedBannerText: {
    flex: 1,
    fontSize: 10,
    fontWeight: "500",
    color: "#92400e",
  },
  catRow: {
    marginTop: 8,
    flexDirection: "row",
    gap: 6,
    paddingVertical: 2,
  },
  catPill: {
    height: 30,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  catPillActive: {
    borderColor: COLORS.ink,
    backgroundColor: COLORS.ink,
  },
  catLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.mist,
  },
  catLabelActive: {
    fontWeight: "500",
    color: "#ffffff",
  },
  catCount: {
    fontSize: 9.5,
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  catCountActive: {
    color: "rgba(255,255,255,0.75)",
  },
  scrollArea: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 8,
    paddingTop: 12,
    paddingBottom: 32,
  },
  emptyText: {
    paddingVertical: 40,
    textAlign: "center",
    fontSize: 11,
    color: COLORS.mist,
  },
  accListRow: {
    backgroundColor: "#ffffff",
  },
  accListHeader: {
    minHeight: 45,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 10,
    paddingRight: 12,
    paddingVertical: 5,
  },
  accListTitle: {
    flex: 1,
    paddingRight: 8,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "500",
    color: "#111827",
  },
  accListMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  accListCount: {
    fontSize: 13,
    fontWeight: "500",
    color: "#9aa0a8",
    fontVariant: ["tabular-nums"],
  },
  accListBody: {
    backgroundColor: "#ffffff",
    paddingHorizontal: 8,
    paddingBottom: 10,
  },
  accCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  accHeader: {
    minHeight: 38,
    backgroundColor: "rgba(238,240,244,0.4)",
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  accHeaderOpen: {
    borderBottomWidth: 1,
    borderBottomColor: "rgba(228,230,235,0.7)",
  },
  accHeaderClosed: {},
  accTitle: {
    flex: 1,
    paddingRight: 8,
    fontSize: 10.5,
    fontWeight: "700",
    color: COLORS.ink,
  },
  accBody: {
    backgroundColor: "#ffffff",
    padding: 8,
  },
  tableHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 4,
  },
  tableHeadLabelCol: {
    width: 44,
    textAlign: "center",
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
  },
  tableHeadCol: {
    flex: 1,
    textAlign: "center",
    fontSize: 9.5,
    fontWeight: "500",
    color: COLORS.dim,
  },
  tableDataRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowLineBox: {
    width: 44,
    height: 36,
    borderRadius: 8,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  rowLineText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  flatRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  outcomeBtn: {
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
    position: "relative",
    overflow: "hidden",
  },
  outcomeBtnIdle: {
    backgroundColor: "#eceef2",
    borderColor: "#e0e3e8",
  },
  outcomeBtnSelected: {
    backgroundColor: COLORS.betclicRed,
    borderColor: COLORS.betclicRed,
  },
  outcomeBtnCombo: {
    backgroundColor: COLORS.ink,
    borderColor: COLORS.ink,
  },
  outcomeShort: {
    flex: 1,
    fontSize: 13,
    fontWeight: "500",
  },
  outcomeOdds: {
    fontSize: 13,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
});
