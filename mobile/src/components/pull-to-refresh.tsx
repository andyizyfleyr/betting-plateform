import React, { useEffect, useMemo, useRef } from "react";
import { Animated, PanResponder, StyleSheet, View } from "react-native";
import { triggerHaptic } from "@/theme/tokens";

const PULL_THRESHOLD = 52;
const MAX_PULL = 76;
/** Port exact du widget Flutter : le contenu descend de `progress * 100` px. */
const TRANSLATE_MAX = 100;

interface PullToRefreshProps {
  /** État piloté par l'écran (setRefreshing). */
  refreshing: boolean;
  onRefresh: () => void | Promise<void>;
  haptics?: boolean;
  /** Un seul enfant : le ScrollView (cloné pour pister le scroll et traduire). */
  children: React.ReactNode;
}

/**
 * Gros spinner type `CupertinoActivityIndicator` (rayon 22,12 points) —
 * la couronne tourne en continu, l'opacité est pilotée par la progression.
 */
function RingSpinner() {
  const rot = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(rot, {
        toValue: 1,
        duration: 900,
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
  return (
    <Animated.View style={[styles.ring, { transform: [{ rotate }] }]}>
      {Array.from({ length: 12 }).map((_, i) => (
        <View
          key={i}
          style={[
            styles.tick,
            {
              opacity: 0.18 + (i / 12) * 0.82,
              transform: [{ rotate: `${i * 30}deg` }, { translateY: -19 }],
            },
          ]}
        />
      ))}
    </Animated.View>
  );
}

/**
 * Pull-to-Refresh façon « ModernPullToRefresh » (Flutter, port exact) :
 * - Le contenu suit le doigt (`translateY = progression × 100` px).
 * - Gros spinner Cupertino centré à `top: 20`, en fondu (opacité = progression),
 *   maintenu pendant l'actualisation puis le contenu remonte.
 * - Actif uniquement tout en haut de la liste et sur un geste vertical franc
 *   (ne touche pas les carrousels horizontaux ni le défilement normal).
 */
export function PullToRefresh({
  refreshing,
  onRefresh,
  haptics = true,
  children,
}: PullToRefreshProps) {
  const progress = useRef(new Animated.Value(0)).current;
  const scrollYRef = useRef(0);
  const armedRef = useRef(false);
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;

  // Fin de l'actualisation → le contenu remonte (comme le Flutter).
  useEffect(() => {
    if (refreshing) {
      progress.setValue(1);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 240,
      useNativeDriver: true,
    }).start();
  }, [refreshing, progress]);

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
            progress.setValue(0);
            return;
          }
          const damped = Math.min(MAX_PULL, Math.pow(g.dy, 0.84) * 1.35);
          const value = Math.min(1, damped / PULL_THRESHOLD);
          if (!armedRef.current && value >= 1) {
            armedRef.current = true;
            triggerHaptic("light", hapticsRef.current);
          } else if (armedRef.current && value < 1) {
            armedRef.current = false;
          }
          progress.setValue(value);
        },
        onPanResponderRelease: () => {
          if (armedRef.current) {
            armedRef.current = false;
            triggerHaptic("medium", hapticsRef.current);
            progress.setValue(1);
            void onRefreshRef.current();
          } else {
            Animated.timing(progress, {
              toValue: 0,
              duration: 200,
              useNativeDriver: true,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          armedRef.current = false;
          Animated.timing(progress, {
            toValue: 0,
            duration: 200,
            useNativeDriver: true,
          }).start();
        },
      }),
    [progress],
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
            transform: [
              {
                translateY: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, TRANSLATE_MAX],
                }),
              },
            ],
          },
        ]}
      >
        {cloned}
      </Animated.View>
      {/* Spinner fixe (ne suit pas la translation du contenu) */}
      <Animated.View
        pointerEvents="none"
        style={[styles.spinnerLayer, { opacity: progress }]}
      >
        <RingSpinner />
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
    top: 20,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 10,
  },
  ring: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  tick: {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: 3.5,
    height: 3.5,
    marginLeft: -1.75,
    marginTop: -1.75,
    borderRadius: 2,
    backgroundColor: "#8e8e93",
  },
});
