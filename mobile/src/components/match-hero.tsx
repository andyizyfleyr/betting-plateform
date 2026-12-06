import React, { useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { ArrowLeft, List, Pencil, Search, Star, X } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import type { ClientMatch } from "@/lib/api";
import { formatMatchDateTime } from "@/components/market-sheet";

const HERO_BG = require("../../assets/match-hero-bg.jpg");

export type MatchHeroTab = "info" | "diffusion";

type P = Animated.AnimatedInterpolation<number>;

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** Réduit la police des noms très longs : on ne coupe jamais un mot. */
function teamNameSize(name: string): number {
  const len = name.trim().length;
  if (len > 17) return 12;
  if (len > 13) return 13;
  if (len > 11) return 14;
  return 15;
}

/** Écusson 34 × 40 avec l'étoile « favori » en bas à droite. */
function TeamLogo({
  name,
  logo,
  p,
}: {
  name: string;
  logo?: string | null;
  p: P;
}) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <View style={styles.logo}>
      {logo ? (
        <Image source={{ uri: logo }} style={styles.logoImg} resizeMode="contain" />
      ) : (
        <View style={styles.logoFallback}>
          <Text maxFontSizeMultiplier={1} style={styles.logoInitials}>
            {initials}
          </Text>
        </View>
      )}
      <Animated.View
        style={[
          styles.star,
          {
            opacity: p.interpolate({
              inputRange: [0, 0.4],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
          },
        ]}
      >
        <Star size={12} color="#ffffff" fill="#ffffff" strokeWidth={0} />
      </Animated.View>
    </View>
  );
}

export function MatchHero({
  match,
  tab,
  onChangeTab,
  onBack,
  p,
  topInset = 0,
}: {
  match: ClientMatch;
  tab: MatchHeroTab;
  onChangeTab: (next: MatchHeroTab) => void;
  onBack: () => void;
  /** Progression 0 → 1 du repliement (pilotée par le défilement). */
  p: P;
  topInset?: number;
}) {
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const clock = useLiveMatchClockSnapshot(match, match.minute);
  const { width: windowWidth } = useWindowDimensions();
  // Hauteur réelle du hero (mesurée au repos) : la photo doit la couvrir
  // entièrement, y compris la course de la parallaxe.
  const [heroHeight, setHeroHeight] = useState(380);
  const heroHeightRef = useRef(0);

  const gameMinute = Math.max(
    0,
    Math.min(120, Number.isFinite(clock.gameMinute) ? clock.gameMinute : 0)
  );
  // Temps réel fourni par le moteur d'horloge (ancré serveur).
  const totalSeconds = Math.max(0, Math.round(clock.elapsedSeconds ?? 0));
  const clockMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  const hasScore = isLive || isFinished;

  const periodName = isFinished
    ? "Terminé"
    : clock.isHalfTime
      ? "Mi-temps"
      : gameMinute > 45
        ? "2ème mi-temps"
        : "1ère mi-temps";

  const compactLine = `${periodName}. temps écoulé : ${pad2(clockMinutes)}:${pad2(seconds)}`;
  const kickoff = useMemo(
    () => formatMatchDateTime(match.startsAt),
    [match.startsAt]
  );

  return (
    <Animated.View
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        if (h > heroHeightRef.current + 0.5) {
          heroHeightRef.current = h;
          setHeroHeight(h);
        }
      }}
      style={[
        styles.hero,
        {
          paddingTop: p.interpolate({
            inputRange: [0, 1],
            outputRange: [topInset + 40, topInset + 12],
          }),
          paddingBottom: p.interpolate({
            inputRange: [0, 1],
            outputRange: [44, 30],
          }),
        },
      ]}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.Image
        source={HERO_BG}
        style={[
          styles.bg,
          { width: windowWidth, height: heroHeight + 90 },
          {
            transform: [
              {
                translateY: p.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, -48.8],
                }),
              },
            ],
          },
        ]}
        resizeMode="cover"
      />
      </View>

      {/* Carte translucide */}
      <View
        style={[
          styles.card,
          {
            borderColor: "rgba(255,255,255,0.10)",
          },
        ]}
      >
        <View pointerEvents="none" style={styles.cardTopLine} />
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
                    style={[styles.pillLabel, active && styles.pillLabelOn]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Compétition : se replie au défilement */}
        <Animated.View
          style={{
            height: p.interpolate({
              inputRange: [0, 1],
              outputRange: [24, 0],
            }),
            paddingTop: p.interpolate({
              inputRange: [0, 1],
              outputRange: [10, 0],
            }),
            opacity: p.interpolate({
              inputRange: [0, 0.55],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
            overflow: "hidden",
          }}
        >
          <Text
            maxFontSizeMultiplier={1}
            numberOfLines={1}
            style={styles.comp}
          >
            {match.league}
          </Text>
        </Animated.View>

        {/* Ligne compacte : apparaît quand la carte est repliée */}
        <Animated.View
          style={{
            height: p.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 24],
            }),
            paddingTop: p.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 10],
            }),
            opacity: p.interpolate({
              inputRange: [0.5, 1],
              outputRange: [0, 1],
              extrapolate: "clamp",
            }),
            overflow: "hidden",
          }}
        >
          <Text
            maxFontSizeMultiplier={1}
            numberOfLines={1}
            style={styles.comp}
          >
            {hasScore ? compactLine : kickoff}
          </Text>
        </Animated.View>

        <View style={styles.match}>
          <Text
            maxFontSizeMultiplier={1}
            numberOfLines={2}
            style={[
              styles.name,
              styles.nameLeft,
              {
                fontSize: teamNameSize(match.homeTeam),
                lineHeight: Math.round(teamNameSize(match.homeTeam) * 1.15),
              },
            ]}
          >
            {match.homeTeam}
          </Text>

          <TeamLogo name={match.homeTeam} logo={match.homeLogo} p={p} />

          <Text maxFontSizeMultiplier={1} style={styles.score}>
            {hasScore
              ? `${match.homeScore ?? 0}:${match.awayScore ?? 0}`
              : "VS"}
          </Text>

          <TeamLogo name={match.awayTeam} logo={match.awayLogo} p={p} />

          <Text
            maxFontSizeMultiplier={1}
            numberOfLines={2}
            style={[
              styles.name,
              styles.nameRight,
              {
                fontSize: teamNameSize(match.awayTeam),
                lineHeight: Math.round(teamNameSize(match.awayTeam) * 1.15),
              },
            ]}
          >
            {match.awayTeam}
          </Text>
        </View>

        {/* Temps écoulé : se replie au défilement */}
        <Animated.View
          style={{
            height: p.interpolate({
              inputRange: [0, 1],
              outputRange: [80, 0],
            }),
            opacity: p.interpolate({
              inputRange: [0, 0.66],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
            overflow: "hidden",
          }}
        >
          <Text maxFontSizeMultiplier={1} style={styles.elapsedLabel}>
            {hasScore ? "temps écoulé :" : "Coup d'envoi :"}
          </Text>

          {hasScore ? (
            <View style={styles.chrono}>
              <View style={styles.clockBox}>
                <LinearGradient
                  pointerEvents="none"
                  colors={["#1b1b1b", "#000000"]}
                  style={StyleSheet.absoluteFillObject}
                />
                <Text maxFontSizeMultiplier={1} style={styles.clockText}>
                  {pad2(clockMinutes)}
                </Text>
              </View>
              <Text maxFontSizeMultiplier={1} style={styles.clockColon}>
                :
              </Text>
              <View style={styles.clockBox}>
                <LinearGradient
                  pointerEvents="none"
                  colors={["#1b1b1b", "#000000"]}
                  style={StyleSheet.absoluteFillObject}
                />
                <Text maxFontSizeMultiplier={1} style={styles.clockText}>
                  {pad2(seconds)}
                </Text>
              </View>
            </View>
          ) : null}

          <Text maxFontSizeMultiplier={1} style={styles.period}>
            {hasScore ? periodName : kickoff}
          </Text>
        </Animated.View>
      </View>

      {/* Points du carrousel, sur le fond sous la carte */}
      <Animated.View
        style={[
          styles.dots,
          {
            opacity: p.interpolate({
              inputRange: [0, 0.33],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
          },
        ]}
      >
        {Array.from({ length: 6 }).map((_, i) => (
          <View key={i} style={i === 0 ? styles.dotOn : styles.dot} />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Barre de filtres — reproduction du bandeau 888starz :
 * fond gris clair, deux boutons ronds de filtre, puis les pastilles.
 */
export function MatchFilterPanel({
  items,
  activeKey,
  onSelect,
  search,
  searchOpen,
  onToggleSearch,
  onChangeSearch,
  onShowAll,
}: {
  items: Array<{ key: string; label: string }>;
  activeKey: string;
  onSelect: (key: string) => void;
  search: string;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onChangeSearch: (value: string) => void;
  onShowAll: () => void;
}) {
  return (
    <View style={styles.panel}>
      <View style={styles.panelRow}>
        <Pressable
          onPress={onToggleSearch}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Filtrer les marchés"
          accessibilityState={{ selected: searchOpen }}
          style={({ pressed }) => [
            styles.toolBtn,
            searchOpen && styles.toolBtnOn,
            pressed && styles.toolBtnPressed,
          ]}
        >
          <Pencil size={16} color="#d73338" strokeWidth={2.4} />
        </Pressable>

        <Pressable
          onPress={onShowAll}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Tous les marchés"
          style={({ pressed }) => [
            styles.toolBtn,
            pressed && styles.toolBtnPressed,
          ]}
        >
          <List size={17} color="#d73338" strokeWidth={2.4} />
        </Pressable>

        <ScrollView
          horizontal
          scrollEnabled
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={styles.panelScroll}
          contentContainerStyle={styles.panelContent}
        >
          {items.map((item) => {
            const active = item.key === activeKey;
            return (
              <Pressable
                key={item.key}
                onPress={() => onSelect(item.key)}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                style={({ pressed }) => [
                  styles.chip,
                  active && styles.chipActive,
                  pressed && styles.chipPressed,
                ]}
              >
                <Text
                  maxFontSizeMultiplier={1}
                  numberOfLines={1}
                  style={[styles.chipLabel, active && styles.chipLabelActive]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {searchOpen ? (
        <View style={styles.searchRow}>
          <Search size={14} color="#9aa1ab" strokeWidth={2.2} />
          <TextInput
            value={search}
            onChangeText={onChangeSearch}
            placeholder="Rechercher un marché"
            placeholderTextColor="#9aa1ab"
            style={styles.searchInput}
            autoFocus
            returnKeyType="search"
            maxFontSizeMultiplier={1}
            selectionColor="#d73338"
          />
          {search.length > 0 ? (
            <Pressable
              onPress={() => onChangeSearch("")}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Effacer la recherche"
            >
              <X size={14} color="#9aa1ab" strokeWidth={2.4} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    position: "relative",
    overflow: "hidden",
    paddingHorizontal: 8,
  },
  bg: {
    position: "absolute",
    left: 0,
    top: 0,
  },
  cardTopLine: {
    position: "absolute",
    left: 12,
    right: 12,
    top: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  card: {
    borderRadius: 24,
    padding: 12,
    overflow: "hidden",
    borderWidth: 1,
    shadowColor: "#000000",
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 8 },
    elevation: 5,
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
    lineHeight: 17,
    color: "#ffffff",
    textShadowColor: "rgba(0,0,0,0.6)",
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 },
  },
  nameLeft: { textAlign: "right" },
  nameRight: { textAlign: "left" },
  logo: {
    position: "relative",
    width: 34,
    height: 40,
  },
  logoImg: {
    width: 34,
    height: 40,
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
    gap: 4,
    marginTop: 6,
    height: 19,
  },
  clockBox: {
    width: 26,
    height: 19,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.10)",
  },
  clockText: {
    fontSize: 15,
    lineHeight: 17,
    color: "#ffffff",
    includeFontPadding: false,
  },
  clockColon: {
    width: 6,
    textAlign: "center",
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
    width: 8,
    height: 2,
    borderRadius: 2,
    backgroundColor: "#ffffff",
  },
  dot: {
    width: 8,
    height: 2,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.4)",
  },
  panel: {
    marginTop: -20,
    zIndex: 30,
    elevation: 8,
    backgroundColor: "#eceef1",
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    paddingTop: 8,
    paddingBottom: 10,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 7,
    shadowOffset: { width: 0, height: -4 },
  },
  panelRow: {
    height: 33,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 8,
    paddingRight: 7,
    overflow: "hidden",
  },
  panelScroll: {
    flex: 1,
  },
  panelContent: {
    gap: 8,
    alignItems: "center",
    paddingRight: 8,
  },
  toolBtn: {
    width: 33,
    height: 33,
    borderRadius: 17,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },
  toolBtnOn: {
    backgroundColor: "#f7dedf",
  },
  toolBtnPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.95 }],
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    height: 33,
    marginTop: 8,
    marginHorizontal: 8,
    paddingHorizontal: 12,
    borderRadius: 17,
    backgroundColor: "#ffffff",
  },
  searchInput: {
    flex: 1,
    padding: 0,
    fontSize: 13,
    color: "#111111",
  },
  chip: {
    height: 33,
    borderRadius: 17,
    flexShrink: 0,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },
  chipActive: {
    backgroundColor: "#d73338",
  },
  chipPressed: {
    opacity: 0.9,
  },
  chipLabel: {
    fontSize: 14,
    color: "#111111",
    fontWeight: "500",
  },
  chipLabelActive: {
    color: "#ffffff",
    fontWeight: "600",
  },
});
