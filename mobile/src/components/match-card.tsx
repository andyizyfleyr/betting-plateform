import React, { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { ChevronRight, Lock } from "lucide-react-native";
import { useApp, type ComboSelection } from "@/context/app-context";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";
import type { LiveClockSource } from "@/lib/live-clock";
import { formatKickoff, formatOdds } from "@/lib/format";
import { formatGoalSummaryStrings } from "@/lib/match-events";
import { useRouter } from "@/lib/router";
import { COLORS, triggerHaptic } from "@/theme/tokens";
import { KickoffCountdown } from "./kickoff-countdown";
import { useLiveMatchClock } from "./live-match-clock";
import {
  OddsTrendCorner,
  oddsTrendTextColor,
  useOddsTrend,
} from "./odds-trend-corner";
import { SportIcon } from "./sport-icon";
import { TeamAvatar } from "./team-avatar";

export function LiveStatusBadge({
  minute,
  suspended,
  match,
}: {
  minute: string | null | undefined;
  suspended?: boolean;
  match?: LiveClockSource | null;
}) {
  const clockLabel = useLiveMatchClock(match, minute, "badge");
  const isHalfTime =
    clockLabel === "Mi-temps" || clockLabel === "MT" || clockLabel === "HT";

  if (suspended) {
    // Marché suspendu : le cadenas **et** un mot, pour que la carte grisée s'explique toute seule.
    return (
      <View accessibilityLabel="Marché suspendu" style={styles.suspendedPill}>
        <Lock size={10} color="#b45309" strokeWidth={2.4} />
        <Text style={styles.suspendedText}>Suspendu</Text>
      </View>
    );
  }

  if (isHalfTime) {
    return (
      <View style={styles.suspendedPill}>
        <Text style={styles.suspendedText}>Mi-temps</Text>
      </View>
    );
  }

  return (
    <View style={styles.livePill}>
      <View style={styles.liveDot} />
      <Text style={[styles.liveText, { fontVariant: ["tabular-nums"] }]}>
        {clockLabel || "LIVE"}
      </Text>
    </View>
  );
}

export function formatGoalSummary(
  events?: ClientMatchEvent[],
  homeScore?: number | null,
  awayScore?: number | null,
): {
  homeGoals: string[];
  awayGoals: string[];
} {
  return formatGoalSummaryStrings(events, homeScore, awayScore);
}

function OddsCell({
  tag,
  odds,
  suspended,
  selected,
  inCombo,
  comboSelection,
  onPick,
}: {
  tag: string;
  odds: number;
  suspended: boolean;
  selected?: boolean;
  inCombo?: boolean;
  comboSelection: ComboSelection;
  onPick: () => void;
}) {
  const { oddsFormat, toggleComboLeg, toast, hapticsEnabled } = useApp();
  const trend = useOddsTrend(odds);
  const active = Boolean(selected || inCombo);

  const handleLongPress = () => {
    if (suspended) return;

    const res = toggleComboLeg(comboSelection);
    if (res === "full") {
      toast({
        kind: "error",
        title: "Betslip complet",
      });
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
        onPick();
      }}
      onLongPress={handleLongPress}
      delayLongPress={260}
      style={({ pressed }) => [
        styles.oddsBtn,
        selected
          ? styles.oddsBtnSelected
          : inCombo
            ? styles.oddsBtnCombo
            : styles.oddsBtnIdle,
        pressed && !suspended && { opacity: 0.85 },
        suspended && { opacity: 0.5 },
      ]}
    >
      {selected ? (
        <LinearGradient
          colors={["#e10014", "#c40011"]}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {!suspended ? <OddsTrendCorner trend={trend} inverted={active} /> : null}
      <View
        style={[
          styles.oddsTagPill,
          active ? styles.oddsTagPillActive : styles.oddsTagPillIdle,
        ]}
      >
        <Text
          style={[
            styles.oddsTag,
            active ? { color: "#ffffff" } : { color: COLORS.mist },
          ]}
        >
          {tag}
        </Text>
      </View>
      {suspended ? (
        <Lock size={12} color={COLORS.dim} strokeWidth={2.3} />
      ) : (
        <Text
          style={[styles.oddsVal, { color: oddsTrendTextColor(trend, active) }]}
        >
          {formatOdds(odds, oddsFormat)}
        </Text>
      )}
    </Pressable>
  );
}

export function ResultOdds({ match }: { match: ClientMatch }) {
  const { openBet, target, isInCombo, comboQuickMode, toggleComboLeg, toast } =
    useApp();
  const comboUid = `sport-${match.id}`;

  const resGroup = match.markets?.find((g) => g.key === "result");
  // Pas de marché `result` dans le payload (liste « slim » : soit le match est prêt à parier,
  // soit il est suspendu) : on ne verrouille **jamais** les cotes de la carte sur cette seule
  // absence, sinon une carte peut devenir entièrement grise sans aucun message. Le verrou
  // légitime vient du drapeau serveur `match.suspended`.
  const openKeys = resGroup
    ? new Set(resGroup.outcomes.map((o) => o.key))
    : null;

  const cells: Array<{
    key: string;
    tag: string;
    odds: number;
    label: string;
    closed: boolean;
  }> = [
    {
      key: "home",
      tag: "V1",
      odds: match.oddsHome,
      label: `V1 (${match.homeTeam})`,
      closed: openKeys ? !openKeys.has("home") : false,
    },
    ...(match.oddsDraw != null
      ? [
          {
            key: "draw",
            tag: "X",
            odds: match.oddsDraw,
            label: "X (Match nul)",
            closed: openKeys ? !openKeys.has("draw") : false,
          },
        ]
      : []),
    {
      key: "away",
      tag: "V2",
      odds: match.oddsAway,
      label: `V2 (${match.awayTeam})`,
      closed: openKeys ? !openKeys.has("away") : false,
    },
  ];

  return (
    <View style={styles.oddsGrid}>
      {cells.map((c) => {
        const isSelected =
          target?.match.id === match.id &&
          target?.market === "result" &&
          target?.selection === c.key;
        const inCombo = isInCombo(comboUid, "result", c.key);
        const locked = Boolean(match.suspended || c.closed);

        const comboSel: ComboSelection = {
          uid: comboUid,
          kind: "sport",
          matchId: match.id,
          matchSource: match.source,
          title: `${match.homeTeam} – ${match.awayTeam}`,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          homeLogo: match.homeLogo ?? null,
          awayLogo: match.awayLogo ?? null,
          league: match.league,
          market: "result",
          selection: c.key,
          selectionLabel: c.label,
          odds: c.odds,
          startsAt: match.startsAt,
          isLive: match.status === "live",
        };

        return (
          <View key={c.key} style={styles.oddsCellWrap}>
            <OddsCell
              tag={c.tag}
              odds={c.odds}
              suspended={locked}
              selected={isSelected}
              inCombo={inCombo}
              comboSelection={comboSel}
              onPick={() => {
                if (comboQuickMode) {
                  const res = toggleComboLeg(comboSel);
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
                  selection: c.key,
                  odds: c.odds,
                  label: c.label,
                  market: "result",
                  marketLabel: "1x2",
                });
              }}
            />
          </View>
        );
      })}
    </View>
  );
}

function TeamRow({
  name,
  logo,
  score,
  redCards,
  winner,
  isLive,
}: {
  name: string;
  logo?: string | null;
  score: number | null;
  redCards: number;
  winner: boolean;
  isLive: boolean;
}) {
  const isFinished = score != null && !isLive;
  return (
    <View style={styles.teamRow}>
      <TeamAvatar name={name} logo={logo} size="md" />
      <Text
        numberOfLines={1}
        style={[
          styles.teamName,
          isFinished && !winner
            ? { color: COLORS.mist }
            : { color: COLORS.ink },
        ]}
      >
        {name}
      </Text>

      {redCards > 0 ? (
        <View style={styles.redCardsRow}>
          {Array.from({ length: redCards }).map((_, i) => (
            <View key={i} style={styles.redCardRect} />
          ))}
        </View>
      ) : null}

      {score != null ? (
        <View
          style={[
            styles.scoreBox,
            isLive
              ? styles.scoreBoxLive
              : isFinished && winner
                ? styles.scoreBoxWinner
                : null,
          ]}
        >
          <Text
            style={[
              styles.scoreText,
              isLive
                ? { color: COLORS.betclicRedDeep }
                : isFinished && winner
                  ? { color: "#ffffff" }
                  : { color: COLORS.mist },
            ]}
          >
            {score}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function MatchCardInner({
  match,
  nextUp,
  width,
  homeCard,
}: {
  match: ClientMatch;
  nextUp?: boolean;
  width?: number;
  homeCard?: boolean;
}) {
  const router = useRouter();
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const isReal = match.source === "manual";

  const navigateDetail = () => {
    if (isFinished) {
      router.push(`/resultats/${match.id}`);
    } else {
      router.push(`/matchs/${match.id}`);
    }
  };

  return (
    <View
      style={[
        styles.card,
        !isFinished && styles.cardActiveMinHeight,
        homeCard && styles.homeCard,
        width ? { width } : null,
      ]}
    >
      <Pressable
        onPress={navigateDetail}
        style={({ pressed }) => [pressed && { opacity: 0.82 }]}
      >
        {/* En-tête : ligue + statut */}
        <View style={styles.headerRow}>
          <View style={styles.leagueRow}>
            <View style={styles.sportChip}>
              <SportIcon sport={match.sport} size={15} color={COLORS.betclicRed} />
            </View>
            <Text numberOfLines={1} style={styles.leagueText}>
              {match.league}
            </Text>
            {match.source === "virtual" && (
              <View style={styles.virtuBadge}>
                <Text style={styles.virtuText}>FIFA</Text>
              </View>
            )}
          </View>

          <View style={styles.headerRight}>
            {isLive ? (
              <LiveStatusBadge
                match={match}
                minute={match.minute}
                suspended={match.suspended}
              />
            ) : isFinished ? (
              <View style={styles.finishedPill}>
                <Text style={styles.finishedText}>Terminé</Text>
                <ChevronRight size={12} color={COLORS.dim} strokeWidth={2.3} />
              </View>
            ) : isReal && match.postponed ? (
              <View style={styles.suspendedPill}>
                <Lock size={10} color="#b45309" strokeWidth={2.4} />
                <Text style={styles.suspendedText}>Reporté</Text>
              </View>
            ) : isReal && match.kickoffReached ? (
              <View style={styles.suspendedPill}>
                <Lock size={10} color="#b45309" strokeWidth={2.4} />
                <Text style={styles.suspendedText}>
                  Coup d&apos;envoi atteint
                </Text>
              </View>
            ) : isReal ? (
              <View style={styles.kickoffPill}>
                <Text style={styles.kickoffText}>
                  {formatKickoff(match.startsAt)}
                </Text>
              </View>
            ) : (
              <>
                {nextUp ? (
                  <View style={styles.nextUpPill}>
                    <Text style={styles.nextUpText}>Suivant</Text>
                  </View>
                ) : null}
                <KickoffCountdown startsAt={match.startsAt} />
              </>
            )}
          </View>
        </View>

        {/* Équipes & scores */}
        <View style={styles.teamsBlock}>
          <TeamRow
            name={match.homeTeam}
            logo={match.homeLogo}
            score={match.homeScore}
            redCards={match.redHome ?? 0}
            winner={
              isFinished && (match.homeScore ?? 0) > (match.awayScore ?? 0)
            }
            isLive={isLive}
          />
          <TeamRow
            name={match.awayTeam}
            logo={match.awayLogo}
            score={match.awayScore}
            redCards={match.redAway ?? 0}
            winner={
              isFinished && (match.awayScore ?? 0) > (match.homeScore ?? 0)
            }
            isLive={isLive}
          />
        </View>
      </Pressable>

      {/* Cotes 1X2 (V1 / X / V2) */}
      {!isFinished ? (
        <View style={styles.oddsWrap}>
          <ResultOdds match={match} />
        </View>
      ) : null}
    </View>
  );
}

export const MatchCard = memo(MatchCardInner);

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#e2e5ec",
    backgroundColor: "#ffffff",
    paddingHorizontal: 14,
    paddingVertical: 14,
    justifyContent: "space-between",
    shadowColor: "#111827",
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  cardActiveMinHeight: {
    minHeight: 172,
  },
  homeCard: {
    minHeight: 200,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sportChip: {
    width: 26,
    height: 26,
    borderRadius: 8,
    backgroundColor: "rgba(225, 0, 20, 0.08)",
    alignItems: "center",
    justifyContent: "center",
  },
  virtuBadge: {
    backgroundColor: "rgba(22, 163, 74, 0.15)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  virtuText: { color: "#15803d", fontSize: 9.5, fontWeight: "700" },
  leagueRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  leagueText: {
    flexShrink: 1,
    fontSize: 11.5,
    fontWeight: "700",
    color: "#374151",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  livePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    backgroundColor: "rgba(225, 0, 20, 0.15)",
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.betclicRed,
    shadowColor: "#e10014",
    shadowOpacity: 0.85,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2,
  },
  liveText: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.betclicRedDeep,
    fontVariant: ["tabular-nums"],
  },
  suspendedLockPill: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    backgroundColor: "rgba(245, 158, 11, 0.15)",
    paddingHorizontal: 5,
    paddingVertical: 3,
  },
  suspendedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: "rgba(245, 158, 11, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  suspendedText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: "#b45309",
  },
  finishedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    borderRadius: 6,
    backgroundColor: "rgba(255, 255, 255, 0.7)",
    borderWidth: 1,
    borderColor: COLORS.edge,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  finishedText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: COLORS.dim,
  },
  kickoffPill: {
    borderRadius: 999,
    backgroundColor: COLORS.ink,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  kickoffText: {
    fontSize: 10,
    fontWeight: "600",
    color: "#ffffff",
  },
  nextUpPill: {
    borderRadius: 999,
    backgroundColor: "rgba(17, 24, 39, 0.08)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  nextUpText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: COLORS.ink,
  },
  teamsBlock: {
    marginTop: 11,
    gap: 8,
  },
  teamRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  teamName: {
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  redCardsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  redCardRect: {
    width: 8,
    height: 12,
    borderRadius: 2,
    backgroundColor: COLORS.betclicRed,
  },
  scoreBox: {
    minWidth: 26,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    alignItems: "center",
    justifyContent: "center",
  },
  scoreBoxLive: {
    backgroundColor: "rgba(225, 0, 20, 0.12)",
  },
  scoreBoxWinner: {
    backgroundColor: COLORS.ink,
  },
  scoreText: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  oddsWrap: {
    marginTop: "auto",
    paddingTop: 11,
  },
  oddsGrid: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  oddsCellWrap: {
    flex: 1,
  },
  oddsBtn: {
    height: 42,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    position: "relative",
    overflow: "hidden",
  },
  oddsBtnIdle: {
    backgroundColor: "#eef1f5",
    borderColor: "#e1e4ea",
  },
  oddsBtnSelected: {
    backgroundColor: "#c40011",
    borderColor: "#c40011",
    shadowColor: "#e10014",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  oddsBtnCombo: {
    backgroundColor: COLORS.ink,
    borderColor: COLORS.ink,
    shadowColor: "#111827",
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  oddsTagPill: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  oddsTagPillIdle: {
    backgroundColor: "rgba(255, 255, 255, 0.8)",
  },
  oddsTagPillActive: {
    backgroundColor: "rgba(255, 255, 255, 0.2)",
  },
  oddsTag: {
    fontSize: 9.5,
    fontWeight: "700",
  },
  oddsVal: {
    fontSize: 14,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
});
