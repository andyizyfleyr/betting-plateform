import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

/**
 * Squelette de chargement stable (blocs gris en fondu).
 * Le remplace la foudre plein écran en chargement froid pour éviter tout
 * « flip » visuel sur les rafraîchissements.
 */
export function PulseSkeleton({ rows = 6 }: { rows?: number }) {
  const pulse = useRef(new Animated.Value(0.55)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 650,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.55,
          duration: 650,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  return (
    <View accessibilityLabel="Chargement" style={styles.wrap}>
      {Array.from({ length: rows }).map((_, i) => (
        <Animated.View key={i} style={[styles.row, { opacity: pulse }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    minHeight: 240,
    gap: 10,
    paddingHorizontal: 2,
  },
  row: {
    height: 56,
    borderRadius: 12,
    backgroundColor: "#e8eaee",
  },
});
