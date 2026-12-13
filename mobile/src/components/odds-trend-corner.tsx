import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { COLORS } from "@/theme/tokens";

export type OddsTrend = "up" | "down" | null;

export function oddsTrendTextColor(
  trend: OddsTrend,
  active = false,
  baseColor: string = COLORS.ink
): string {
  if (active) {
    if (trend === "up") return "#6ee7b7";
    if (trend === "down") return "#fecdd3";
    return "#ffffff";
  }
  if (trend === "up") return COLORS.win;
  if (trend === "down") return COLORS.betclicRed;
  return baseColor;
}

export function useOddsTrend(odds: number, durationMs = 4200): OddsTrend {
  const [trend, setTrend] = useState<OddsTrend>(null);
  const prevRef = useRef<number>(odds);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = odds;
    if (!Number.isFinite(odds) || !Number.isFinite(prev)) return;
    const centsNow = Math.round(odds * 100);
    const centsPrev = Math.round(prev * 100);
    if (centsNow === centsPrev) return;

    const dir: Exclude<OddsTrend, null> = centsNow > centsPrev ? "up" : "down";
    setTrend(dir);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setTrend(null);
    }, durationMs);
  }, [odds, durationMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return trend;
}

/**
 * Seuil de mouvement d'une cote affichée (comportement bookmaker) : en dessous,
 * la valeur reste figée — pas de micro-variation ni d'aller-retour entre deux
 * sources de calcul. Un but ou un événement majeur dépasse le seuil et reste
 * donc visible immédiatement.
 */
export const ODDS_STABLE_MIN_ABS = 0.03;
export const ODDS_STABLE_MIN_REL = 0.015;

export function oddsStableThreshold(current: number): number {
  return Math.max(ODDS_STABLE_MIN_ABS, Math.abs(current) * ODDS_STABLE_MIN_REL);
}

/** Logique pure du deadband : nouvelle valeur affichée à partir de l'affichée + reçue. */
export function nextStableOdds(shown: number, incoming: number): number {
  if (!Number.isFinite(incoming)) return shown;
  if (!Number.isFinite(shown)) return incoming;
  return Math.abs(incoming - shown) >= oddsStableThreshold(shown)
    ? incoming
    : shown;
}

/** Valeur d'affichage d'une cote : ne bouge que si le mouvement dépasse le seuil. */
export function useStableOdds(odds: number): number {
  const [shown, setShown] = useState(odds);
  const shownRef = useRef(odds);
  useEffect(() => {
    const next = nextStableOdds(shownRef.current, odds);
    if (next !== shownRef.current) {
      shownRef.current = next;
      setShown(next);
    }
  }, [odds]);
  return shown;
}

/** Cote affichée + tendance avec deadband : ni micro-variation, ni triangle fantôme. */
export function useOddsDisplay(
  odds: number,
  durationMs = 4200,
): { shown: number; trend: OddsTrend } {
  const shown = useStableOdds(odds);
  const trend = useOddsTrend(shown, durationMs);
  return { shown, trend };
}

export function OddsTrendCorner({
  trend,
  inverted = false,
}: {
  trend: OddsTrend;
  inverted?: boolean;
}) {
  if (!trend) return null;
  const isUp = trend === "up";
  const fill = isUp
    ? inverted
      ? "#6ee7b7"
      : COLORS.win
    : inverted
      ? "#fda4af"
      : COLORS.betclicRed;

  return (
    <View pointerEvents="none" style={styles.wrap}>
      <Svg width={9} height={9} viewBox="0 0 10 10">
        {isUp ? (
          <Path d="M5 1.5 L9 8.5 L1 8.5 Z" fill={fill} />
        ) : (
          <Path d="M1 1.5 L9 1.5 L5 8.5 Z" fill={fill} />
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    top: 3.5,
    right: 4,
  },
});
