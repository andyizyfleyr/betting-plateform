import React, { useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { triggerHaptic } from "@/theme/tokens";

/**
 * Carte « swipe to delete » façon grandes plateformes (iOS / 1xBet) :
 * - glissement vers la gauche avec résistance rubber-band ;
 * - relâchement passé le seuil : la carte reste OUVERTE et révèle « Supprimer »
 *   (aucune suppression accidentelle au doigt) ;
 * - appui sur « Supprimer » : la carte sort, puis onDelete() ;
 * - appui sur la carte ouverte : elle se referme sans naviguer ;
 * - glissement vers la droite : referme la carte ;
 * - balayage rapide et profond : suppression directe (raccourci standard).
 */
const OPEN_X = -104; // position « ouverte » : révèle le bouton
const MAX_DRAG = 168; // course maximale (rubber-band)
const DEEP_FLICK_X = -150; // balayage rapide → suppression directe
const FLICK_VELOCITY = 0.5; // px / ms
const EXIT_X = -460;
const EXIT_MS = 200;

export function SwipeToDelete({
  children,
  onDelete,
  disabled,
}: {
  children: React.ReactNode;
  onDelete: () => void;
  disabled?: boolean;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const baseX = useRef(0);
  const removedRef = useRef(false);
  const onDeleteRef = useRef(onDelete);
  const disabledRef = useRef(Boolean(disabled));
  onDeleteRef.current = onDelete;
  disabledRef.current = Boolean(disabled);

  const setOpenState = (v: boolean) => {
    openRef.current = v;
    setOpen(v);
  };
  const setArmedState = (v: boolean) => {
    armedRef.current = v;
    setArmed(v);
  };

  const springTo = (to: number) =>
    Animated.spring(translateX, {
      toValue: to,
      useNativeDriver: true,
      speed: 18,
      bounciness: 4,
    }).start();

  const close = () => {
    setOpenState(false);
    setArmedState(false);
    springTo(0);
  };

  const triggerDelete = () => {
    if (removedRef.current || disabledRef.current) return;
    removedRef.current = true;
    triggerHaptic("warning");
    setArmedState(false);
    Animated.timing(translateX, {
      toValue: EXIT_X,
      duration: EXIT_MS,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) onDeleteRef.current();
    });
  };

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) =>
        !disabledRef.current &&
        !removedRef.current &&
        (openRef.current || g.dx < 0) &&
        Math.abs(g.dx) > 12 &&
        Math.abs(g.dx) > Math.abs(g.dy) * 1.8,
      onPanResponderGrant: () => {
        // @ts-expect-error — valeur interne d'Animated.Value
        baseX.current = (translateX.__getValue() as number) ?? 0;
        translateX.setValue(baseX.current);
      },
      onPanResponderMove: (_e, g) => {
        const raw = baseX.current + g.dx;
        let next: number;
        if (raw >= OPEN_X) {
          next = Math.min(0, raw);
        } else {
          const over = OPEN_X - raw;
          next = Math.max(-MAX_DRAG, OPEN_X - over * 0.4);
        }
        translateX.setValue(next);

        const nowArmed = next <= OPEN_X;
        if (nowArmed !== armedRef.current) {
          setArmedState(nowArmed);
          if (nowArmed) triggerHaptic("light");
        }
      },
      onPanResponderRelease: (_e, g) => {
        const raw = baseX.current + g.dx;
        const fastFlick = g.vx <= -FLICK_VELOCITY && raw <= DEEP_FLICK_X;
        if (fastFlick) {
          triggerDelete();
          return;
        }
        if (raw <= OPEN_X) {
          // reste ouverte : tap sur « Supprimer » pour valider.
          setArmedState(true);
          setOpenState(true);
          springTo(OPEN_X);
        } else {
          close();
        }
      },
      onPanResponderTerminate: () => {
        if (openRef.current) {
          setArmedState(true);
          springTo(OPEN_X);
        } else {
          close();
        }
      },
    })
  ).current;

  return (
    <View style={styles.container}>
      <View style={styles.deleteBg} pointerEvents={open ? "auto" : "none"}>
        <Pressable
          disabled={!open}
          onPress={triggerDelete}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Supprimer le coupon"
          style={({ pressed }) => [
            styles.deleteInner,
            { transform: [{ scale: armed ? (pressed ? 1.14 : 1.08) : 0.96 }] },
          ]}
        >
          <Ionicons name="trash-outline" size={18} color="#ffffff" />
          <Text style={styles.deleteLabel}>Supprimer</Text>
        </Pressable>
      </View>
      <Animated.View
        {...pan.panHandlers}
        style={[styles.front, { transform: [{ translateX }] }]}
      >
        {children}
        {open ? (
          // Tap sur la carte ouverte : referme au lieu de naviguer.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refermer"
            onPress={close}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "relative",
    overflow: "hidden",
    borderRadius: 16,
  },
  deleteBg: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#d1384a",
    alignItems: "flex-end",
    justifyContent: "center",
    paddingRight: 18,
  },
  deleteInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  deleteLabel: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "500",
  },
  front: {
    position: "relative",
  },
});
