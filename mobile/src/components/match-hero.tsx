import React, { useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  ArrowLeft,
  List,
  MoreVertical,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  X,
  Zap,
} from "lucide-react-native";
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
function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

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
            {initials}
          </Text>
        </View>
      )}
    </View>
  );
}

export function MatchHero({
  match,
  tab,
  onChangeTab,
  hideTabs,
  onBack,
  p,
  topInset = 0,
  onOpenBetslip,
  onRefresh,
  onShare,
  dateLabel,
}: {
  match: ClientMatch;
  tab: MatchHeroTab;
  onChangeTab: (next: MatchHeroTab) => void;
  /** Masque la barre Information / Statistiques (match terminé : tout est affiché d'un bloc). */
  hideTabs?: boolean;
  onBack: () => void;
  /** Progression 0 → 1 du repliement (pilotée par le défilement). */
  p: P;
  topInset?: number;
  onOpenBetslip?: () => void;
  onRefresh?: () => void;
  onShare?: () => void;
  /** Ligne complémentaire sous le chrono (page résultat : « Officiel FT · date »). */
  dateLabel?: string;
}) {
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const clock = useLiveMatchClockSnapshot(match, match.minute);
  const [menuOpen, setMenuOpen] = useState(false);

  const totalSeconds = Math.max(0, Math.round(clock.elapsedSeconds ?? 0));
  const clockMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  const hasScore = isLive || isFinished;
  const periodName = isFinished
    ? "Terminé"
    : match.source === "virtual"
      ? "En cours"
      : clock.isHalfTime
        ? "Mi-temps"
        : clock.gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps";

  const kickoff = useMemo(
    () => formatMatchDateTime(match.startsAt),
    [match.startsAt],
  );

  const country = match.country ?? null;
  const title = country
    ? `Football . ${country}. ${match.league}`
    : `Football . ${match.league}`;

  return (
    <Animated.View style={styles.hero}>
      {/* Barre de titre cyan (comme 888starz) */}
      <View style={[styles.titleBar, { paddingTop: topInset + 10 }]}>
        <Pressable
          accessibilityLabel="Retour"
          onPress={onBack}
          hitSlop={12}
          style={({ pressed }) => [
            styles.backBtn,
            pressed && { opacity: 0.65 },
          ]}
        >
          <ArrowLeft size={26} color="#ffffff" strokeWidth={2.2} />
        </Pressable>

        <Text maxFontSizeMultiplier={1} numberOfLines={2} style={styles.title}>
          {title}
        </Text>

        <View style={styles.titleActions}>
          <Pressable
            accessibilityLabel="Coupon de pari"
            onPress={onOpenBetslip}
            hitSlop={8}
            style={({ pressed }) => pressed && { opacity: 0.65 }}
          >
            <Zap size={22} color="#ffffff" strokeWidth={2.2} fill="#ffffff" />
          </Pressable>
          <Pressable
            accessibilityLabel="Plus d'options"
            onPress={() => setMenuOpen(true)}
            hitSlop={8}
            style={({ pressed }) => pressed && { opacity: 0.65 }}
          >
            <MoreVertical size={22} color="#ffffff" strokeWidth={2.6} />
          </Pressable>
        </View>
      </View>

      {/* Carte du match */}
      <View style={styles.card}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Image source={HERO_BG} style={styles.cardBg} resizeMode="cover" />
          <LinearGradient
            colors={[
              "rgba(4,18,24,0.55)",
              "rgba(4,16,14,0.50)",
              "rgba(4,24,12,0.60)",
            ]}
            locations={[0, 0.55, 1]}
            style={StyleSheet.absoluteFillObject}
          />
        </View>

        {/* Barre Information / Statistiques */}
        {!hideTabs ? (
        <View style={styles.tabBar}>
          {(
            [
              { key: "info", label: "Information" },
              { key: "diffusion", label: "Statistiques" },
            ] as const
          ).map((item) => {
            const active = tab === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => onChangeTab(item.key)}
                style={[styles.tabItem, active && styles.tabItemOn]}
              >
                <Text
                  maxFontSizeMultiplier={1}
                  numberOfLines={1}
                  style={[styles.tabLabel, active && styles.tabLabelOn]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        ) : null}

        {/* Compétition : se replie au défilement */}
        <Animated.View
          style={{
            height: p.interpolate({ inputRange: [0, 1], outputRange: [26, 0] }),
            paddingTop: p.interpolate({
              inputRange: [0, 1],
              outputRange: [12, 0],
            }),
            opacity: p.interpolate({
              inputRange: [0, 0.55],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
            overflow: "hidden",
          }}
        >
          <Text maxFontSizeMultiplier={1} numberOfLines={1} style={styles.comp}>
            {match.league}
          </Text>
        </Animated.View>

        {/* Ligne compacte : apparaît quand la carte est repliée */}
        <Animated.View
          style={{
            height: p.interpolate({ inputRange: [0, 1], outputRange: [0, 24] }),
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
          <Text maxFontSizeMultiplier={1} numberOfLines={1} style={styles.comp}>
            {isFinished
              ? "Terminé"
              : hasScore
                ? `${periodName}. temps écoulé : ${pad2(clockMinutes)}:${pad2(seconds)}`
                : kickoff}
          </Text>
        </Animated.View>

        {/* Grille strictement symétrique : domicile | score central | extérieur */}
        <View style={styles.match}>
          {/* Domicile : nom puis logo, collés vers le centre */}
          <View style={styles.side}>
            <Text
              maxFontSizeMultiplier={1}
              numberOfLines={2}
              style={[styles.name, styles.nameLeft]}
            >
              {match.homeTeam}
            </Text>
            <TeamLogo name={match.homeTeam} logo={match.homeLogo} />
          </View>

          {/* Score exactement centré sur l'axe de la carte */}
          <Text maxFontSizeMultiplier={1} style={styles.score}>
            {hasScore
              ? `${match.homeScore ?? 0} : ${match.awayScore ?? 0}`
              : "VS"}
          </Text>

          {/* Extérieur : logo puis nom, collés vers le centre */}
          <View style={styles.side}>
            <TeamLogo name={match.awayTeam} logo={match.awayLogo} />
            <Text
              maxFontSizeMultiplier={1}
              numberOfLines={2}
              style={[styles.name, styles.nameRight]}
            >
              {match.awayTeam}
            </Text>
          </View>
        </View>

        {/* Temps écoulé : se replie au défilement */}
        <Animated.View
          style={{
            height: p.interpolate({
              inputRange: [0, 1],
              // Match fini : même hauteur que le direct (104) — la bascule
              // live → terminé ne fait plus sauter la carte.
              outputRange: [isFinished ? 104 : dateLabel ? 126 : 104, 0],
            }),
            opacity: p.interpolate({
              inputRange: [0, 0.66],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
            overflow: "hidden",
            // Terminé : collé sous le score (même axe central), le vide
            // restant descend vers le bas — hauteur conservée pour que la
            // bascule live → terminé ne fasse pas sauter la carte.
            justifyContent: "flex-start",
          }}
        >
          {!isFinished ? (
            <Text maxFontSizeMultiplier={1} style={styles.elapsedLabel}>
              {hasScore ? "temps écoulé :" : "Coup d'envoi :"}
            </Text>
          ) : null}

          {hasScore && !isFinished ? (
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
              <View style={styles.colonWrap}>
                <Text maxFontSizeMultiplier={1} style={styles.clockColon}>
                  :
                </Text>
              </View>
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

          <Text
            maxFontSizeMultiplier={1}
            style={isFinished ? styles.periodDone : styles.period}
          >
            {hasScore ? periodName : kickoff}
          </Text>

          {dateLabel && !isFinished ? (
            <Text maxFontSizeMultiplier={1} style={styles.dateLabel}>
              {dateLabel}
            </Text>
          ) : null}
        </Animated.View>
      </View>

      <Modal
        transparent
        visible={menuOpen}
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable
          style={styles.menuBackdrop}
          onPress={() => setMenuOpen(false)}
        >
          <View style={styles.menuCard}>
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setMenuOpen(false);
                onRefresh?.();
              }}
            >
              <RefreshCw size={17} color="#111111" strokeWidth={2.2} />
              <Text maxFontSizeMultiplier={1} style={styles.menuLabel}>
                Actualiser les cotes
              </Text>
            </Pressable>
            <View style={styles.menuDivider} />
            <Pressable
              style={styles.menuItem}
              onPress={() => {
                setMenuOpen(false);
                onShare?.();
              }}
            >
              <Share2 size={17} color="#111111" strokeWidth={2.2} />
              <Text maxFontSizeMultiplier={1} style={styles.menuLabel}>
                Partager ce match
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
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
    backgroundColor: "#0aa9c9",
    paddingBottom: 26,
  },
  titleBar: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 12,
  },
  backBtn: {
    width: 34,
    height: 34,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    paddingHorizontal: 6,
    fontSize: 17,
    lineHeight: 21,
    fontWeight: "500",
    color: "#ffffff",
    textAlign: "center",
  },
  titleActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    height: 34,
  },
  card: {
    marginHorizontal: 8,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#0c1b22",
    paddingBottom: 14,
  },
  cardBg: {
    width: "100%",
    height: "100%",
  },
  tabBar: {
    flexDirection: "row",
    margin: 3,
    height: 31,
    padding: 1,
    borderRadius: 16,
    backgroundColor: "#0c1b22",
  },
  tabItem: {
    flex: 1,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  tabItemOn: {
    backgroundColor: "#ffffff",
  },
  tabLabel: {
    fontSize: 13,
    color: "#ffffff",
    fontWeight: "500",
  },
  tabLabelOn: {
    color: "#111111",
  },
  comp: {
    textAlign: "center",
    fontSize: 11.5,
    lineHeight: 14,
    color: "rgba(255,255,255,0.78)",
  },
  match: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 14,
    paddingHorizontal: 8,
  },
  side: {
    /* Deux zones latérales strictement égales : le score est,
       par construction, sur l'axe central de la carte. */
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  name: {
    /* Le nom occupe l'espace restant de sa zone : noms longs sur
       deux lignes sans jamais déplacer le score. */
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 15,
    color: "#ffffff",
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
  score: {
    minWidth: 84,
    textAlign: "center",
    fontSize: 29,
    color: "#ffffff",
    includeFontPadding: false,
  },
  dateLabel: {
    marginTop: 6,
    fontSize: 11,
    lineHeight: 13,
    textAlign: "center",
    color: "#aab3b8",
  },
  elapsedLabel: {
    marginTop: 16,
    textAlign: "center",
    fontSize: 11.5,
    lineHeight: 14,
    color: "rgba(255,255,255,0.8)",
  },
  chrono: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 8,
    height: 22,
  },
  clockBox: {
    width: 30,
    height: 22,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  clockText: {
    fontSize: 15,
    lineHeight: 18,
    color: "#ffffff",
    includeFontPadding: false,
  },
  colonWrap: {
    width: 8,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  clockColon: {
    fontSize: 15,
    lineHeight: 18,
    color: "#ffffff",
    includeFontPadding: false,
    textAlign: "center",
  },
  period: {
    marginTop: 20,
    textAlign: "center",
    fontSize: 12.5,
    lineHeight: 15,
    color: "rgba(255,255,255,0.85)",
  },
  periodDone: {
    marginTop: 12,
    textAlign: "center",
    fontSize: 18,
    lineHeight: 22,
    fontWeight: "700",
    color: "#ffffff",
    letterSpacing: 0.5,
    includeFontPadding: false,
    textShadowColor: "rgba(0,0,0,0.55)",
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 6,
  },
  menuBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    alignItems: "flex-end",
    paddingTop: 96,
    paddingRight: 14,
  },
  menuCard: {
    minWidth: 210,
    borderRadius: 14,
    backgroundColor: "#ffffff",
    paddingVertical: 4,
    shadowColor: "#000000",
    shadowOpacity: 0.25,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  menuLabel: {
    fontSize: 13.5,
    color: "#111111",
  },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#eceef2",
    marginHorizontal: 10,
  },
  panel: {
    marginTop: -16,
    zIndex: 30,
    elevation: 8,
    backgroundColor: "#eceef1",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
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
