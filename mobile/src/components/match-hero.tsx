import React, { useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { ArrowLeft, Lock, Star } from "lucide-react-native";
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

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** Réduit légèrement la police des noms longs pour éviter toute coupure de mot. */
function teamNameSize(name: string): number {
  const len = name.trim().length;
  if (len > 14) return 12.5;
  if (len > 11) return 13.5;
  if (len > 8) return 14.5;
  return 15;
}

function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  return (
    <View style={styles.logoWrap}>
      <TeamAvatar name={name} logo={logo} size="lg" />
      {/* Étoile « favori » décorative, comme sur la maquette */}
      <View style={styles.starBadge}>
        <Star size={14} color="#ffffff" fill="#ffffff" strokeWidth={0} />
      </View>
    </View>
  );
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
  const isSecondHalf = isLive && !clock.isHalfTime && gameMinute > 45;

  const periodName = isFinished
    ? "Terminé"
    : isLive
      ? clock.isHalfTime
        ? "Mi-temps"
        : gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps"
      : formatMatchDateTime(match.startsAt);

  const periodLine =
    isSecondHalf && halves.total > 0
      ? `${periodName}, (${halves.first[0]}-${halves.first[1]}, ${halves.second[0]}-${halves.second[1]})`
      : periodName;

  return (
    <View style={styles.section}>
      {/* COUCHE 1 — photo du stade, derrière la carte ET les points */}
      <View pointerEvents="none" style={styles.photoWrap}>
        <Image source={STADIUM_BG} style={styles.photo} resizeMode="cover" />
      </View>
      <LinearGradient
        pointerEvents="none"
        colors={[
          "rgba(4,10,14,0.55)",
          "rgba(4,12,10,0.25)",
          "rgba(4,26,14,0.35)",
        ]}
        locations={[0, 0.45, 1]}
        style={StyleSheet.absoluteFill}
      />

      {/* COUCHE 2 — carte sombre transparente */}
      <View style={styles.card}>
        <View style={styles.topRow}>
          <Pressable
            accessibilityLabel="Retour"
            onPress={onBack}
            style={({ pressed }) => [
              styles.backBtn,
              pressed && { transform: [{ scale: 0.94 }] },
            ]}
          >
            <ArrowLeft size={18} color="#ffffff" strokeWidth={2.4} />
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
                    style={[
                      styles.segmentText,
                      active && styles.segmentTextActive,
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Text numberOfLines={1} style={styles.league}>
          {match.league}
        </Text>

        <View style={styles.teamsRow}>
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={1}
            style={[
              styles.teamName,
              styles.teamNameLeft,
              { fontSize: teamNameSize(match.homeTeam) },
            ]}
          >
            {match.homeTeam}
          </Text>

          <TeamLogo name={match.homeTeam} logo={match.homeLogo} />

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

          <TeamLogo name={match.awayTeam} logo={match.awayLogo} />

          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={1}
            style={[
              styles.teamName,
              styles.teamNameRight,
              { fontSize: teamNameSize(match.awayTeam) },
            ]}
          >
            {match.awayTeam}
          </Text>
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
              <View style={styles.clockBox}>
                <Text style={styles.clockText}>{pad2(gameMinute)}</Text>
              </View>
              <Text style={styles.clockColon}>:</Text>
              <View style={styles.clockBox}>
                <Text style={styles.clockText}>{pad2(seconds)}</Text>
              </View>
            </View>
          </>
        ) : null}

        <Text style={styles.periodLine}>{periodLine}</Text>
      </View>

      {/* COUCHE 3 — points du carrousel, posés sur la photo sous la carte */}
      <View style={styles.dotsRow}>
        {Array.from({ length: 7 }).map((_, i) => (
          <View key={i} style={i === 0 ? styles.dotActive : styles.dot} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  /** Section du haut : pleine largeur d'écran, coins bas arrondis. */
  section: {
    marginHorizontal: -8,
    marginTop: 5,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    overflow: "hidden",
    paddingBottom: 6,
  },
  photoWrap: {
    ...StyleSheet.absoluteFillObject,
    overflow: "hidden",
  },
  photo: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    height: "150%",
  },
  /** Couche sombre translucide : le stade reste visible au travers. */
  card: {
    marginHorizontal: 12,
    marginTop: 12,
    padding: 12,
    minHeight: 250,
    borderRadius: 24,
    backgroundColor: "rgba(0,0,0,0.70)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
    shadowColor: "#000000",
    shadowOpacity: 0.32,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  segmentBar: {
    flex: 1,
    flexDirection: "row",
    gap: 4,
    padding: 2,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.10)",
  },
  segment: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentActive: {
    backgroundColor: "#ffffff",
  },
  segmentText: {
    fontSize: 15,
    fontWeight: "700",
    color: "rgba(255,255,255,0.88)",
  },
  segmentTextActive: {
    color: "#0b0d12",
  },
  league: {
    marginTop: 10,
    textAlign: "center",
    fontSize: 13,
    fontWeight: "500",
    color: "rgba(255,255,255,0.62)",
  },
  teamsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    gap: 6,
  },
  teamName: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: "#ffffff",
    lineHeight: 17,
  },
  teamNameLeft: {
    textAlign: "right",
  },
  teamNameRight: {
    textAlign: "left",
  },
  logoWrap: {
    width: 48,
    height: 48,
  },
  starBadge: {
    position: "absolute",
    right: -6,
    bottom: -4,
    width: 28,
    height: 28,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.betclicRed,
    borderWidth: 2,
    borderColor: "rgba(10,12,16,0.9)",
  },
  scoreWrap: {
    minWidth: 62,
    alignItems: "center",
    justifyContent: "center",
  },
  scoreRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  scoreDigit: {
    fontSize: 30,
    fontWeight: "700",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
  scoreColon: {
    fontSize: 26,
    fontWeight: "700",
    color: "rgba(255,255,255,0.9)",
    marginHorizontal: 6,
  },
  vs: {
    fontSize: 20,
    fontWeight: "800",
    color: "rgba(255,255,255,0.9)",
  },
  elapsedLabel: {
    marginTop: 12,
    textAlign: "center",
    fontSize: 13,
    fontWeight: "500",
    color: "rgba(255,255,255,0.62)",
  },
  clockRow: {
    marginTop: 5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  lockPill: {
    width: 22,
    height: 22,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(245,158,11,0.35)",
  },
  clockBox: {
    minWidth: 34,
    paddingVertical: 1,
    paddingHorizontal: 7,
    borderRadius: 7,
    backgroundColor: "rgba(0,0,0,0.85)",
    alignItems: "center",
  },
  clockText: {
    fontSize: 18,
    fontWeight: "700",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
  clockColon: {
    marginHorizontal: 4,
    fontSize: 15,
    fontWeight: "700",
    color: "rgba(255,255,255,0.85)",
  },
  periodLine: {
    marginTop: 10,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "500",
    color: "rgba(255,255,255,0.70)",
  },
  dotsRow: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  dotActive: {
    width: 20,
    height: 3,
    borderRadius: 2,
    backgroundColor: "#ffffff",
  },
  dot: {
    width: 20,
    height: 3,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.32)",
  },
});
