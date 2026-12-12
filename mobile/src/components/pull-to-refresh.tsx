import React, { useEffect, useMemo, useRef } from "react";
import { Animated, PanResponder, StyleSheet, View } from "react-native";
import { triggerHaptic } from "@/theme/tokens";

/** Seuil de déclenchement — aussi la position de repos pendant le refresh. */
const PULL_THRESHOLD = 52;
/** Amorti maximum du tirage (px). */
const MAX_PULL = 76;
/** Repos du contenu pendant l'actualisation : le doigt lâche à ~52, pas de saut. */
const REST_PULL = 52;
/** Opacité du spinner pleine à partir de ce tirage (fondu progressif). */
const SPINNER_FULL_AT = 40;

interface PullToRefreshProps {
  /** État piloté par l'écran (setRefreshing). */
  refreshing: boolean;
  onRefresh: () => void | Promise<void>;
  haptics?: boolean;
  /** Un seul enfant : le ScrollView (cloné pour pister le scroll et traduire). */
  children: React.ReactNode;
}

/**
 * Indicateur compact (26 px) : un simple arc qui tourne doucement (1 s/tour).
 * Calme, lisible, collé au tout haut de la page — pas d'agitation.
 */
function ArcSpinner() {
  const rot = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(rot, {
        toValue: 1,
        duration: 1000,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [rot]);
  const rotate = rot.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });
  return <Animated.View style={[styles.arc, { transform: [{ rotate }] }]} />;
}

/**
 * Pull-to-refresh synchronisé :
 * - Le contenu suit le doigt **1:1** (`translateY = tirage amorti` en px) :
 *   aucun doublement, aucun figement avant le lâcher.
 * - L'indicateur est en haut totalement (`top:0`), petit (26 px), calme.
 * - Pendant l'actualisation le contenu se repose à `REST_PULL` (52 px) en
 *   douceur — le doigt lâche pile à cette valeur, zéro saut.
 * - Actif uniquement tout en haut de la liste et sur un geste vertical franc.
 */
export function PullToRefresh({
  refreshing,
  onRefresh,
  haptics = true,
  children,
}: PullToRefreshProps) {
  /** Tirage courant en px (0 → MAX_PULL), pilote contenu + indicateur. */
  const pull = useRef(new Animated.Value(0)).current;
  const scrollYRef = useRef(0);
  const armedRef = useRef(false);
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;

  // Repos pendant l'actualisation, retour à0 à la fin — animations douces.
  useEffect(() => {
    pull.stopAnimation();
    Animated.timing(pull, {
      toValue: refreshing ? REST_PULL : 0,
      duration: refreshing ? 150 : 260,
      useNativeDriver: true,
    }).start();
  }, [refreshing, pull]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, g) => {
          if (refreshingRef.current) return false;
          if (scrollYRef.current > 2) return false;
          // Gestes latéraux (carrousel hero/lignes) → on n'intervient pas.
          if (Math.abs(g.dx) > 10 && Math.abs(g.dx) >= Math.abs(g.dy)) {
            return false;
          }
          return g.dy > 10 && g.dy > Math.abs(g.dx) * 1.35;
        },
        onPanResponderMove: (_evt, g) => {
          if (g.dy <= 0) {
            armedRef.current = false;
            pull.setValue(0);
            return;
          }
          // Amorti doux : le contenu descend exactement avec le doigt.
          const damped = Math.min(MAX_PULL, Math.pow(g.dy, 0.84) * 1.35);
          if (!armedRef.current && damped >= PULL_THRESHOLD) {
            armedRef.current = true;
            triggerHaptic("light", hapticsRef.current);
          } else if (armedRef.current && damped < PULL_THRESHOLD) {
            armedRef.current = false;
          }
          pull.setValue(damped);
        },
        onPanResponderRelease: () => {
          if (armedRef.current) {
            armedRef.current = false;
            triggerHaptic("medium", hapticsRef.current);
            // L'écran met refreshing=true → l'effet ci-dessus repose en douceur.
            void onRefreshRef.current();
          } else {
            Animated.timing(pull, {
              toValue: 0,
              duration: 200,
              useNativeDriver: true,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          armedRef.current = false;
          Animated.timing(pull, {
            toValue: 0,
            duration: 200,
            useNativeDriver: true,
          }).start();
        },
      }),
    [pull],
  );

  const child = React.Children.only(children) as React.ReactElement<{
    style?: unknown;
    onScroll?: (evt: unknown) => void;
    scrollEventThrottle?: number;
  }>;
  const childProps = child.props;

  /** On ne JAMAIS injecter de style Animated dans un composant « plain » :
   *  en production RN la validation est désactivée et l'objet part tel quel vers
   *  le natif → crash (« You passed an Animated.Value to a normal component »).
   *  La translation vit donc dans cet Animated.View englobant. */
  const cloned = React.cloneElement(child, {
    scrollEventThrottle: childProps.scrollEventThrottle ?? 16,
    onScroll: (evt: unknown) => {
      const e = evt as { nativeEvent: { contentOffset: { y: number } } };
      scrollYRef.current = e.nativeEvent.contentOffset.y;
      childProps.onScroll?.(evt);
    },
  });

  return (
    <View style={styles.container} {...pan.panHandlers}>
      <Animated.View
        style={[
          styles.fill,
          {
            // 1:1 avec le doigt : la valeur EN px est directement la translation.
            transform: [{ translateY: pull }],
          },
        ]}
      >
        {cloned}
      </Animated.View>
      {/* Indicateur en haut totalement, fondu progressif avec le tirage */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.spinnerLayer,
          {
            opacity: pull.interpolate({
              inputRange: [0, SPINNER_FULL_AT, MAX_PULL],
              outputRange: [0, 1, 1],
            }),
          },
        ]}
      >
        <ArcSpinner />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  fill: {
    flex: 1,
  },
  spinnerLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
  },
  arc: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 3,
    borderColor: "rgba(225,0,20,0.22)",
    borderTopColor: "#e10014",
    backgroundColor: "transparent",
  },
});
