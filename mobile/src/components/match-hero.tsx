import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { ArrowLeft, Lock } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { TeamAvatar } from "@/components/team-avatar";
import { COLORS } from "@/theme/tokens";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";
import { formatMatchDateTime } from "@/components/market-sheet";

const STADIUM_BG = require("../../assets/stadium-bg.jpg");

export type MatchHeroTab = "info" | "diffusion";

/** Marché spécifique à une mi-temps (1re période) plutôt qu'au temps réglementaire. */
export function isHalfPeriodMarket(key: string): boolean {
  return key.startsWith("ht_") || key === "highest_scoring_half";
}

/** Score de chaque période, déduit des buts de la chronologie. */
export function computeHalfScores(events: ClientMatchEvent[]): {
  first: [number, number];
  second: [number, number];
  total: number;
} {
  let h1 = 0;
  let a1 = 0;
  let h2 = 0;
  let a2 = 0;
  for (const ev of events) {
    if (ev.type !== "goal") continue;
    const minute = Number.parseInt(String(ev.minute).replace(/\D.*/, ""), 10);
    const isFirst = Number.isFinite(minute) ? minute <= 45 : true;
    if (ev.team === "home") {
      if (isFirst) h1 += 1;
      else h2 += 1;
    } else {
      if (isFirst) a1 += 1;
      else a2 += 1;
    }
  }
  return { first: [h1, a1], second: [h2, a2], total: h1 + a1 + h2 + a2 };
}

/** Compteur « minute : seconde » vivant, calé sur la minute du flux live. */
function useElapsedSeconds(gameMinute: number, running: boolean): number {
  const [tick, setTick] = useState({ minute: gameMinute, seconds: 0 });
  const startRef = useRef(0);

  useEffect(() => {
    if (!running) return;
    startRef.current = Date.now();
    const id = setInterval(() => {
      const seconds = Math.min(
        59,
        Math.floor((Date.now() - startRef.current) / 1_000)
      );
      setTick((prev) =>
        prev.minute === gameMinute && prev.seconds === seconds
          ? prev
          : { minute: gameMinute, seconds }
      );
    }, 1_000);
    return () => clearInterval(id);
  }, [running, gameMinute]);

  if (!running) return 0;
  return tick.minute === gameMinute ? tick.seconds : 0;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function MatchHero({
  match,
  events,
  tab,
  onChangeTab,
  onBack,
}: {
  match: ClientMatch;
  events: ClientMatchEvent[];
  tab: MatchHeroTab;
  onChangeTab: (next: MatchHeroTab) => void;
  onBack: () => void;
}) {
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const suspended = Boolean(match.suspended);
  const clock = useLiveMatchClockSnapshot(match, match.minute);

  const gameMinute = Math.max(
    0,
    Math.min(120, Number.isFinite(clock.gameMinute) ? clock.gameMinute : 0)
  );
  const seconds = useElapsedSeconds(gameMinute, isLive && !clock.isHalfTime);

  const halves = useMemo(() => computeHalfScores(events), [events]);
  const hasScore = isLive || isFinished;

  const periodName = isFinished
    ? "Terminé"
    : isLive
      ? clock.isHalfTime
        ? "Mi-temps"
        : gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps"
      : "À venir";

  const periodLine = hasScore
    ? halves.total > 0
      ? `${periodName} (${halves.first[0]}-${halves.first[1]}, ${halves.second[0]}-${halves.second[1]})`
      : periodName
    : formatMatchDateTime(match.startsAt);

  return (
    <View style={styles.hero}>
      <Image source={STADIUM_BG} style={StyleSheet.absoluteFill} resizeMode="cover" />
      <LinearGradient
        colors={[
          "rgba(3,12,18,0.94)",
          "rgba(5,20,22,0.55)",
          "rgba(6,46,24,0.32)",
        ]}
        locations={[0, 0.45, 1]}
        style={StyleSheet.absoluteFill}
      />

      <View style={styles.topRow}>
        <Pressable
          accessibilityLabel="Retour"
          onPress={onBack}
          style={({ pressed }) => [
            styles.backBtn,
            pressed && { transform: [{ scale: 0.94 }] },
          ]}
        >
          <ArrowLeft size={15} color="#ffffff" strokeWidth={2.4} />
        </Pressable>

        <View style={styles.segmentBar}>
          {(
            [
              { key: "info", label: "Information" },
              { key: "diffusion", label: "Diffusion" },
            ] as const
          ).map((item) => {
            const active = tab === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => onChangeTab(item.key)}
                style={[styles.segment, active && styles.segmentActive]}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.segmentText, active && styles.segmentTextActive]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.body}>
        <Text numberOfLines={1} style={styles.league}>
          {match.league}
        </Text>

        <View style={styles.teamsRow}>
          <View style={[styles.side, styles.sideLeft]}>
            <Text numberOfLines={2} style={styles.teamName}>
              {match.homeTeam}
            </Text>
            <TeamAvatar
              name={match.homeTeam}
              logo={match.homeLogo}
              size="md"
            />
          </View>

          <View style={styles.scoreWrap}>
            {hasScore ? (
              <View style={styles.scoreRow}>
                <Text style={styles.scoreDigit}>{match.homeScore ?? 0}</Text>
                <Text style={styles.scoreColon}>:</Text>
                <Text style={styles.scoreDigit}>{match.awayScore ?? 0}</Text>
              </View>
            ) : (
              <Text style={styles.vs}>VS</Text>
            )}
          </View>

          <View style={[styles.side, styles.sideRight]}>
            <TeamAvatar
              name={match.awayTeam}
              logo={match.awayLogo}
              size="md"
            />
            <Text numberOfLines={2} style={styles.teamName}>
              {match.awayTeam}
            </Text>
          </View>
        </View>

        {hasScore ? (
          <>
            <Text style={styles.elapsedLabel}>temps écoulé :</Text>
            <View style={styles.clockRow}>
              {suspended ? (
                <View style={styles.lockPill}>
                  <Lock size={12} color="#ffffff" strokeWidth={2.6} />
                </View>
              ) : null}
              <View style={styles.clockBoxWrap}>
                <View style={styles.clockBox}>
                  <Text style={styles.clockText}>{pad2(gameMinute)}</Text>
                </View>
                <Text style={styles.clockColon}>:</Text>
                <View style={styles.clockBox}>
                  <Text style={styles.clockText}>{pad2(seconds)}</Text>
                </View>
              </View>
            </View>
          </>
        ) : null}

        <Text style={[styles.periodLine, !hasScore && styles.periodLineKickoff]}>
          {periodLine}
        </Text>

        <View style={styles.dotsRow}>
          {Array.from({ length: 8 }).map((_, i) => (
            <View key={i} style={i === 0 ? styles.dotActive : styles.dot} />
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    borderRadius: 20,
    overflow: "hidden",
    paddingBottom: 16,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 10,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  segmentBar: {
    flex: 1,
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: 14,
    backgroundColor: "rgba(4,10,14,0.72)",
  },
  segment: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentActive: {
    backgroundColor: "#ffffff",
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: "rgba(255,255,255,0.82)",
  },
  segmentTextActive: {
    color: COLORS.ink,
    fontWeight: "700",
  },
  body: {
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  league: {
    textAlign: "center",
    fontSize: 11.5,
    fontWeight: "500",
    color: "rgba(255,255,255,0.7)",
  },
  teamsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    gap: 6,
  },
  side: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  sideLeft: {
    justifyContent: "flex-end",
  },
  sideRight: {
    justifyContent: "flex-start",
  },
  teamName: {
    flexShrink: 1,
    fontSize: 14.5,
    fontWeight: "700",
    color: "#ffffff",
    textAlign: "center",
  },
  scoreWrap: {
    paddingHorizontal: 4,
  },
  scoreRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  scoreDigit: {
    fontSize: 30,
    fontWeight: "800",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
  scoreColon: {
    fontSize: 26,
    fontWeight: "700",
    color: "rgba(255,255,255,0.9)",
    marginHorizontal: 8,
  },
  vs: {
    fontSize: 20,
    fontWeight: "800",
    color: "rgba(255,255,255,0.9)",
  },
  elapsedLabel: {
    marginTop: 14,
    textAlign: "center",
    fontSize: 11,
    fontWeight: "500",
    color: "rgba(255,255,255,0.6)",
  },
  clockRow: {
    marginTop: 5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  lockPill: {
    width: 24,
    height: 24,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(245,158,11,0.28)",
  },
  clockBoxWrap: {
    flexDirection: "row",
    alignItems: "center",
  },
  clockBox: {
    minWidth: 40,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 8,
    backgroundColor: "rgba(4,6,10,0.9)",
    alignItems: "center",
  },
  clockText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
  clockColon: {
    marginHorizontal: 7,
    fontSize: 14,
    fontWeight: "700",
    color: "rgba(255,255,255,0.85)",
  },
  periodLine: {
    marginTop: 11,
    textAlign: "center",
    fontSize: 11.5,
    fontWeight: "500",
    color: "rgba(255,255,255,0.88)",
  },
  periodLineKickoff: {
    marginTop: 12,
    color: "rgba(255,255,255,0.78)",
  },
  dotsRow: {
    marginTop: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  dotActive: {
    width: 14,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#ffffff",
  },
  dot: {
    width: 7,
    height: 4,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.32)",
  },
});
