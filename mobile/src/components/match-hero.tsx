import React, { useEffect, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { ArrowLeft, Star } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { COLORS } from "@/theme/tokens";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";
import { formatMatchDateTime } from "@/components/market-sheet";

const HERO_BG = require("../../assets/match-hero-bg.jpg");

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

/** Réduit la police des noms très longs : on ne coupe jamais un mot. */
function teamNameSize(name: string): number {
  const len = name.trim().length;
  if (len > 16) return 13;
  if (len > 13) return 14;
  return 15;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

/** Écusson 34 × 40 avec l'étoile « favori » en bas à droite. */
function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  return (
    <View style={styles.logo}>
      {logo ? (
        <Image
          source={{ uri: logo }}
          style={styles.logoImg}
          resizeMode="contain"
        />
      ) : (
        <View style={styles.logoFallback}>
          <Text maxFontSizeMultiplier={1} style={styles.logoInitials}>
            {initials(name)}
          </Text>
        </View>
      )}
      <View style={styles.star}>
        <Star size={12} color="#ffffff" fill="#ffffff" strokeWidth={0} />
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

  const hasScore = isLive || isFinished;

  const periodName = isFinished
    ? "Terminé"
    : clock.isHalfTime
      ? "Mi-temps"
      : gameMinute > 45
        ? "2ème mi-temps"
        : "1ère mi-temps";

  const scoreText = `${match.homeScore ?? 0}:${match.awayScore ?? 0}`;

  return (
    <View style={styles.hero}>
      {/* Fond : stade illustré, pleine largeur et pleine hauteur de la section */}
      <Image source={HERO_BG} style={styles.bg} resizeMode="cover" />

      {/* Carte translucide */}
      <View style={styles.cardShadow}>
        <View style={styles.card}>
          <LinearGradient
            pointerEvents="none"
            colors={[
              "rgba(8,14,22,0.34)",
              "rgba(6,16,14,0.40)",
              "rgba(4,20,10,0.48)",
            ]}
            locations={[0, 0.55, 1]}
            style={StyleSheet.absoluteFillObject}
          />

          <View style={styles.tabs}>
            <Pressable
              accessibilityLabel="Retour"
              onPress={onBack}
              style={({ pressed }) => [
                styles.back,
                pressed && { transform: [{ scale: 0.94 }] },
              ]}
            >
              <ArrowLeft size={18} color="#ffffff" strokeWidth={2.4} />
            </Pressable>

            <View style={styles.pill}>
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
                    style={[styles.pillItem, active && styles.pillItemOn]}
                  >
                    <Text
                      maxFontSizeMultiplier={1}
                      numberOfLines={1}
                      style={[
                        styles.pillLabel,
                        active && styles.pillLabelOn,
                      ]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <Text maxFontSizeMultiplier={1} numberOfLines={1} style={styles.comp}>
            {match.league}
          </Text>

          <View style={styles.match}>
            <Text
              maxFontSizeMultiplier={1}
              numberOfLines={2}
              style={[
                styles.name,
                styles.nameLeft,
                { fontSize: teamNameSize(match.homeTeam) },
              ]}
            >
              {match.homeTeam}
            </Text>

            <TeamLogo name={match.homeTeam} logo={match.homeLogo} />

            <Text maxFontSizeMultiplier={1} style={styles.score}>
              {hasScore ? scoreText : "VS"}
            </Text>

            <TeamLogo name={match.awayTeam} logo={match.awayLogo} />

            <Text
              maxFontSizeMultiplier={1}
              numberOfLines={2}
              style={[
                styles.name,
                styles.nameRight,
                { fontSize: teamNameSize(match.awayTeam) },
              ]}
            >
              {match.awayTeam}
            </Text>
          </View>

          {hasScore ? (
            <View>
              <Text maxFontSizeMultiplier={1} style={styles.elapsedLabel}>
                temps écoulé :
              </Text>
              <View style={styles.chrono}>
                <View style={styles.clockBox}>
                  <Text maxFontSizeMultiplier={1} style={styles.clockText}>
                    {pad2(gameMinute)}
                  </Text>
                </View>
                <Text maxFontSizeMultiplier={1} style={styles.clockColon}>
                  :
                </Text>
                <View style={styles.clockBox}>
                  <Text maxFontSizeMultiplier={1} style={styles.clockText}>
                    {pad2(seconds)}
                  </Text>
                </View>
              </View>
              <Text maxFontSizeMultiplier={1} style={styles.period}>
                {periodName}
              </Text>
            </View>
          ) : (
            <Text maxFontSizeMultiplier={1} style={styles.period}>
              {formatMatchDateTime(match.startsAt)}
            </Text>
          )}
        </View>
      </View>

      {/* Points du carrousel, posés sur le fond sous la carte */}
      <View style={styles.dots}>
        {Array.from({ length: 7 }).map((_, i) => (
          <View key={i} style={i === 0 ? styles.dotOn : styles.dot} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  /** Section du haut : le stade occupe toute la surface. */
  hero: {
    position: "relative",
    overflow: "hidden",
    marginHorizontal: -8,
    paddingTop: 40,
    paddingHorizontal: 8,
    paddingBottom: 44,
  },
  bg: {
    ...StyleSheet.absoluteFillObject,
    width: "100%",
    height: "100%",
  },
  /** Porte l'ombre : la carte découpe son propre contenu. */
  cardShadow: {
    borderRadius: 24,
    shadowColor: "#000000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 8 },
    elevation: 5,
  },
  card: {
    borderRadius: 24,
    padding: 12,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  tabs: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  back: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  pill: {
    flex: 1,
    flexDirection: "row",
    height: 34,
    padding: 2,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  pillItem: {
    flex: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  pillItemOn: {
    backgroundColor: "#ffffff",
    shadowColor: "#000000",
    shadowOpacity: 0.35,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  pillLabel: {
    fontSize: 14,
    color: "#ffffff",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  pillLabelOn: {
    color: "#111111",
    fontWeight: "500",
    textShadowColor: "transparent",
    textShadowRadius: 0,
  },
  comp: {
    height: 24,
    paddingTop: 10,
    lineHeight: 14,
    textAlign: "center",
    fontSize: 12,
    color: "#aab3b8",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  match: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
  },
  name: {
    flex: 1,
    fontSize: 15,
    lineHeight: 17,
    color: "#ffffff",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  nameLeft: {
    textAlign: "right",
  },
  nameRight: {
    textAlign: "left",
  },
  logo: {
    position: "relative",
    width: 34,
    height: 40,
  },
  logoImg: {
    width: 34,
    height: 40,
    shadowColor: "#000000",
    shadowOpacity: 0.5,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 2 },
  },
  logoFallback: {
    width: 34,
    height: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.18)",
  },
  logoInitials: {
    fontSize: 12,
    fontWeight: "700",
    color: "#ffffff",
  },
  star: {
    position: "absolute",
    right: -10,
    bottom: -8,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(200,40,50,0.72)",
  },
  score: {
    flex: 0,
    minWidth: 70,
    textAlign: "center",
    fontSize: 27,
    letterSpacing: 3,
    color: "#ffffff",
    includeFontPadding: false,
    textShadowColor: "rgba(0,0,0,0.55)",
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 2 },
  },
  elapsedLabel: {
    marginTop: 12,
    textAlign: "center",
    fontSize: 12,
    lineHeight: 14,
    color: "#aab3b8",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  chrono: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 6,
  },
  clockBox: {
    width: 26,
    height: 19,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0d0d0d",
  },
  clockText: {
    fontSize: 15,
    lineHeight: 17,
    color: "#ffffff",
    includeFontPadding: false,
  },
  clockColon: {
    fontSize: 15,
    color: "#ffffff",
    includeFontPadding: false,
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  period: {
    marginTop: 14,
    textAlign: "center",
    fontSize: 13,
    lineHeight: 15,
    color: "#aab3b8",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  dots: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 22,
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
  },
  dotOn: {
    width: 9,
    height: 2,
    borderRadius: 2,
    backgroundColor: "#ffffff",
  },
  dot: {
    width: 9,
    height: 2,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.4)",
  },
});
