import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePtr } from "@/lib/ptr-store";

/**
 * Indicateur du pull-to-refresh, rendu par le shell au niveau de la topbar :
 * - **statique** pendant le tirage (apparaît en fondu avec la progression) ;
 * - **tourne uniquement pendant l'actualisation**, calmement (1200 ms/tour) ;
 * - la page n'est jamais poussée : seul cet indicateur bouge.
 * Positionné dans la rangée de la topbar (safe area + centrage vertical48 px).
 */
export function PtrIndicator() {
  const insets = useSafeAreaInsets();
  const { progress, refreshing } = usePtr();
  const rot = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!refreshing) {
      rot.stopAnimation();
      rot.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(rot, {
        toValue: 1,
        duration: 1200,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [refreshing, rot]);

  const rotate = rot.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });
  // Spéc utilisateur (standard Material moderne) :
  // - tirage : anneau STATIQUE, opacité réduite (max55 %), qui descend avec le
  //   doigt (suit le geste) ;
  // - lâcher au-delà du seuil : opacité100 % + rotation jusqu'à la fin du
  //   rechargement ; sous le seuil : il s'efface.
  const clamped = Math.min(Math.max(progress, 0), 1);
  const opacity = refreshing ? 1 : clamped * 0.55;
  const translateY = (clamped - 1) * 14;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.layer,
        { top: insets.top + 8, opacity, transform: [{ translateY }] },
      ]}
    >
      {/* rot vaut0 au repos → anneau immobile,12 points rouges de la marque */}
      <Animated.View style={[styles.ring, { transform: [{ rotate }] }]}>
        {Array.from({ length: 12 }).map((_, i) => (
          <Animated.View
            key={i}
            style={[
              styles.tick,
              {
                opacity: 0.18 + (i / 12) * 0.82,
                transform: [{ rotate: `${i * 30}deg` }, { translateY: -13 }],
              },
            ]}
          />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 900,
  },
  ring: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  tick: {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: 3,
    height: 3,
    marginLeft: -1.5,
    marginTop: -1.5,
    borderRadius: 1.5,
    backgroundColor: "#e10014",
  },
});

export default PtrIndicator;
