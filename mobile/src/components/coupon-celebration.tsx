import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
import { X } from "lucide-react-native";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Polygon } from "react-native-svg";

import { eur } from "@/lib/format";
import { triggerHaptic } from "@/theme/tokens";

/* -------------------------------------------------------------------------- */
/*  Assets                                                                    */
/* -------------------------------------------------------------------------- */

const MONEY = require("../../assets/boom/money-wings.png");
const TICKET_LOST = require("../../assets/boom/no-luck.png");
const BOOM_WORD = require("../../assets/boom/boom-word.png");
const NO_LUCK_WORD = require("../../assets/boom/pas-de-chance.png");
const GLOW = require("../../assets/boom/glow.png");
const GLOW_COOL = require("../../assets/boom/glow-cool.png");
const COIN = require("../../assets/boom/coin.png");
const BANKNOTE = require("../../assets/boom/banknote.png");

const SEEN_PREFIX = "pulse:celebrate:v1:";

const WON_COLORS = ["#ffc61e", "#ffffff", "#ff5a3c", "#ffd9a0", "#ffe98a"];
const LOST_COLORS = ["#9aaac4", "#6f7f9c", "#c9d6e8"];

type Kind = "won" | "lost";

/* -------------------------------------------------------------------------- */
/*  Petits utilitaires                                                        */
/* -------------------------------------------------------------------------- */

function rnd(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function Rays({ size, opacity }: { size: number; opacity: number }) {
  const rays = useMemo(() => {
    const count = 20;
    const spread = (Math.PI / count) * 0.78;
    const out: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const a = (i * 2 * Math.PI) / count;
      const x1 = Math.cos(a - spread) * size;
      const y1 = Math.sin(a - spread) * size;
      const x2 = Math.cos(a + spread) * size;
      const y2 = Math.sin(a + spread) * size;
      out.push(`${x1},${y1} ${x2},${y2} 0,0`);
    }
    return out;
  }, [size]);

  return (
    <Svg
      width={size * 2}
      height={size * 2}
      viewBox={`${-size} ${-size} ${size * 2} ${size * 2}`}
    >
      {rays.map((points, index) => (
        <Polygon
          key={index}
          points={points}
          fill="#ffffff"
          opacity={index % 2 === 0 ? opacity : opacity * 0.35}
        />
      ))}
    </Svg>
  );
}

/* -------------------------------------------------------------------------- */
/*  Éléments qui tombent (confettis, pièces, billets)                         */
/* -------------------------------------------------------------------------- */

interface BitConfig {
  key: number;
  left: number;
  size: number;
  delay: number;
  duration: number;
  drift: number;
  spin: number;
  color: string;
  asset: "coin" | "banknote" | null;
  round: boolean;
}

function Bit({ cfg, height }: { cfg: BitConfig; height: number }) {
  const p = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(p, {
        toValue: 1,
        duration: cfg.duration,
        delay: cfg.delay,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    anim.start();
    return () => anim.stop();
  }, [cfg, p]);

  const translateY = p.interpolate({
    inputRange: [0, 1],
    outputRange: [-90, height + 90],
  });
  const translateX = p.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0, cfg.drift * 0.4, cfg.drift],
  });
  const rotate = p.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", `${cfg.spin * 720}deg`],
  });
  const opacity = p.interpolate({
    inputRange: [0, 0.08, 0.86, 1],
    outputRange: [0, 1, 1, 0],
  });

  const boxHeight =
    cfg.asset === "banknote" ? cfg.size * 0.55 : cfg.asset === "coin" ? cfg.size : cfg.size * 1.7;

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: cfg.left,
        top: 0,
        width: cfg.size,
        height: boxHeight,
        opacity,
        transform: [{ translateY }, { translateX }, { rotate }],
      }}
    >
      {cfg.asset ? (
        <Image
          source={cfg.asset === "coin" ? COIN : BANKNOTE}
          style={{ width: cfg.size, height: boxHeight }}
          resizeMode="contain"
        />
      ) : (
        <View
          style={{
            width: cfg.size,
            height: boxHeight,
            borderRadius: cfg.round ? cfg.size / 2 : 2,
            backgroundColor: cfg.color,
          }}
        />
      )}
    </Animated.View>
  );
}

function FallingBits({
  width,
  height,
  kind,
}: {
  width: number;
  height: number;
  kind: Kind;
}) {
  const items = useMemo<BitConfig[]>(() => {
    const count = kind === "won" ? 36 : 18;
    return Array.from({ length: count }, (_, i) => {
      const r1 = rnd(i + 1);
      const r2 = rnd(i + 31);
      const r3 = rnd(i + 77);
      const r4 = rnd(i + 113);
      const r5 = rnd(i + 151);
      const asset: BitConfig["asset"] =
        kind === "won" && r5 > 0.86 ? "banknote" : kind === "won" && r5 > 0.7 ? "coin" : null;
      const palette = kind === "won" ? WON_COLORS : LOST_COLORS;
      return {
        key: i,
        left: r1 * width,
        size: asset
          ? asset === "banknote"
            ? 26 + r3 * 18
            : 16 + r3 * 12
          : 5 + r3 * 9,
        delay: r2 * 2400,
        duration: 2500 + r4 * 2300,
        drift: (r3 - 0.5) * 130,
        spin: r4 > 0.5 ? 1 : -1,
        color: palette[Math.floor(r5 * palette.length)],
        asset,
        round: r2 > 0.45,
      };
    });
  }, [kind, width]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {items.map((cfg) => (
        <Bit key={cfg.key} cfg={cfg} height={height} />
      ))}
    </View>
  );
}

function Rain({ width, height }: { width: number; height: number }) {
  const drops = useMemo(() => {
    return Array.from({ length: 34 }, (_, i) => {
      const r1 = rnd(i + 7);
      const r2 = rnd(i + 53);
      const r3 = rnd(i + 97);
      return {
        key: i,
        left: r1 * width,
        len: 16 + r3 * 34,
        delay: r2 * 1800,
        duration: 1200 + r3 * 900,
        opacity: 0.08 + r2 * 0.2,
      };
    });
  }, [width]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {drops.map((drop) => (
        <Drop key={drop.key} cfg={drop} height={height} />
      ))}
    </View>
  );
}

function Drop({
  cfg,
  height,
}: {
  cfg: { left: number; len: number; delay: number; duration: number; opacity: number };
  height: number;
}) {
  const p = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(p, {
        toValue: 1,
        duration: cfg.duration,
        delay: cfg.delay,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    anim.start();
    return () => anim.stop();
  }, [cfg, p]);

  const translateY = p.interpolate({
    inputRange: [0, 1],
    outputRange: [-40, height + 40],
  });

  return (
    <Animated.View
      style={{
        position: "absolute",
        left: cfg.left,
        top: 0,
        width: 1.5,
        height: cfg.len,
        borderRadius: 1,
        backgroundColor: "#cfe0ff",
        opacity: cfg.opacity,
        transform: [{ translateY }, { rotate: "8deg" }],
      }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/*  Scène « gagné »                                                           */
/* -------------------------------------------------------------------------- */

function WonStage({
  amount,
  onDone,
  onClose,
}: {
  amount: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const { width: W, height: H } = useWindowDimensions();
  const [shown, setShown] = useState(0);

  const fade = useRef(new Animated.Value(0)).current;
  const raysOpacity = useRef(new Animated.Value(0)).current;
  const raysSpin = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0.35)).current;
  const moneyY = useRef(new Animated.Value(H * 0.55)).current;
  const moneyScale = useRef(new Animated.Value(0.72)).current;
  const moneyRotate = useRef(new Animated.Value(0)).current;
  const bob = useRef(new Animated.Value(0)).current;
  const wordOpacity = useRef(new Animated.Value(0)).current;
  const wordScale = useRef(new Animated.Value(3.4)).current;
  const flash = useRef(new Animated.Value(0)).current;
  const shake = useRef(new Animated.Value(0)).current;
  const amountOpacity = useRef(new Animated.Value(0)).current;
  const amountY = useRef(new Animated.Value(22)).current;
  const ctaOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, fn: () => void) => {
      timers.push(setTimeout(fn, ms));
    };
    let countTimer: ReturnType<typeof setTimeout> | null = null;

    Animated.timing(fade, {
      toValue: 1,
      duration: 200,
      useNativeDriver: true,
    }).start();

    Animated.timing(raysOpacity, {
      toValue: 1,
      duration: 700,
      useNativeDriver: true,
    }).start();

    const spin = Animated.loop(
      Animated.timing(raysSpin, {
        toValue: 1,
        duration: 30000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    spin.start();

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(glow, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(glow, {
          toValue: 0.3,
          duration: 900,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );
    pulse.start();

    at(120, () => {
      triggerHaptic("light");
      Animated.parallel([
        Animated.spring(moneyY, {
          toValue: 0,
          friction: 6,
          tension: 70,
          useNativeDriver: true,
        }),
        Animated.spring(moneyScale, {
          toValue: 1,
          friction: 6,
          tension: 70,
          useNativeDriver: true,
        }),
        Animated.timing(moneyRotate, {
          toValue: 1,
          duration: 520,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();

      const float = Animated.loop(
        Animated.sequence([
          Animated.timing(bob, {
            toValue: 1,
            duration: 1500,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(bob, {
            toValue: 0,
            duration: 1500,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ])
      );
      float.start();
    });

    at(760, () => {
      triggerHaptic("success");
      Animated.timing(flash, {
        toValue: 0.8,
        duration: 60,
        useNativeDriver: true,
      }).start(() => {
        Animated.timing(flash, {
          toValue: 0,
          duration: 340,
          useNativeDriver: true,
        }).start();
      });

      Animated.parallel([
        Animated.timing(wordOpacity, {
          toValue: 1,
          duration: 80,
          useNativeDriver: true,
        }),
        Animated.spring(wordScale, {
          toValue: 1,
          friction: 5,
          tension: 110,
          useNativeDriver: true,
        }),
      ]).start();

      Animated.sequence([
        Animated.timing(shake, { toValue: 1, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: -0.8, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0.55, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: -0.35, duration: 55, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0.18, duration: 55, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0, duration: 60, useNativeDriver: true }),
      ]).start();

      Animated.parallel([
        Animated.timing(amountOpacity, {
          toValue: 1,
          duration: 240,
          useNativeDriver: true,
        }),
        Animated.spring(amountY, {
          toValue: 0,
          friction: 7,
          tension: 80,
          useNativeDriver: true,
        }),
      ]).start();
    });

    at(820, () => {
      const startedAt = Date.now();
      const duration = 900;
      const tick = () => {
        const progress = Math.min(1, (Date.now() - startedAt) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setShown(Math.round(amount * eased));
        if (progress < 1) {
          countTimer = setTimeout(tick, 36);
        } else {
          setShown(amount);
        }
      };
      tick();
    });

    at(1900, () => {
      Animated.timing(ctaOpacity, {
        toValue: 1,
        duration: 320,
        useNativeDriver: true,
      }).start();
    });

    at(6600, onDone);

    return () => {
      timers.forEach(clearTimeout);
      if (countTimer) clearTimeout(countTimer);
      spin.stop();
      pulse.stop();
    };
  }, [
    amount,
    amountOpacity,
    amountY,
    bob,
    ctaOpacity,
    fade,
    flash,
    glow,
    moneyRotate,
    moneyScale,
    moneyY,
    onDone,
    raysOpacity,
    raysSpin,
    shake,
    wordOpacity,
    wordScale,
  ]);

  const moneyWidth = Math.min(W * 0.66, 330);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
      <LinearGradient
        colors={["#ff2434", "#d2000f", "#6b0009"]}
        locations={[0, 0.55, 1]}
        style={StyleSheet.absoluteFill}
      />

      <Animated.View
        pointerEvents="none"
        style={[
          styles.absoluteCenter,
          {
            opacity: raysOpacity,
            transform: [
              {
                rotate: raysSpin.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["0deg", "360deg"],
                }),
              },
            ],
          },
        ]}
      >
        <Rays size={Math.max(W, H) * 0.62} opacity={0.14} />
      </Animated.View>

      <Animated.View pointerEvents="none" style={[styles.absoluteCenter, { opacity: glow }]}>
        <Image source={GLOW} style={{ width: W * 1.05, height: W * 1.05 }} />
      </Animated.View>

      <FallingBits width={W} height={H} kind="won" />

      <Animated.View
        style={[styles.stack, { transform: [{ translateX: shake.interpolate({ inputRange: [-1, 0, 1], outputRange: [-11, 0, 11] }) }] }]}
      >
        <Animated.View
          style={{
            transform: [
              { translateY: moneyY },
              { scale: moneyScale },
              {
                rotate: moneyRotate.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["-16deg", "0deg"],
                }),
              },
            ],
          }}
        >
          <Animated.Image
            source={MONEY}
            style={{
              width: moneyWidth,
              height: moneyWidth * (578 / 640),
              transform: [
                { translateY: bob.interpolate({ inputRange: [0, 1], outputRange: [0, -12] }) },
                { rotate: bob.interpolate({ inputRange: [0, 1], outputRange: ["-2deg", "2deg"] }) },
              ],
            }}
            resizeMode="contain"
          />
        </Animated.View>

        <Animated.Image
          source={BOOM_WORD}
          style={{
            width: Math.min(W * 0.88, 380),
            height: Math.min(W * 0.88, 380) * (422 / 1688),
            marginTop: -Math.max(W * 0.05, 12),
            opacity: wordOpacity,
            transform: [{ scale: wordScale }],
          }}
          resizeMode="contain"
        />

        <Animated.View style={{ opacity: amountOpacity, transform: [{ translateY: amountY }], alignItems: "center" }}>
          <Text style={styles.amount}>+{eur(shown)}</Text>
          <Text style={styles.amountSub}>Félicitations, ton ticket est gagné</Text>
        </Animated.View>

        <Animated.View style={{ opacity: ctaOpacity, marginTop: 26 }}>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.cta, pressed && { transform: [{ scale: 0.97 }] }]}
          >
            <Text style={styles.ctaText}>Voir mon ticket</Text>
          </Pressable>
        </Animated.View>
      </Animated.View>

      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: "#ffffff", opacity: flash }]}
      />

      <Pressable onPress={onClose} hitSlop={12} style={styles.closeBtn}>
        <X size={18} color="#ffffff" strokeWidth={2.6} />
      </Pressable>
    </Animated.View>
  );
}

/* -------------------------------------------------------------------------- */
/*  Scène « pas de chance »                                                   */
/* -------------------------------------------------------------------------- */

function LostStage({
  stake,
  onDone,
  onClose,
}: {
  stake: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const { width: W, height: H } = useWindowDimensions();

  const fade = useRef(new Animated.Value(0)).current;
  const ticketY = useRef(new Animated.Value(-140)).current;
  const ticketOpacity = useRef(new Animated.Value(0)).current;
  const ticketRotate = useRef(new Animated.Value(0)).current;
  const wordOpacity = useRef(new Animated.Value(0)).current;
  const wordY = useRef(new Animated.Value(20)).current;
  const subOpacity = useRef(new Animated.Value(0)).current;
  const ctaOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, fn: () => void) => {
      timers.push(setTimeout(fn, ms));
    };

    Animated.timing(fade, { toValue: 1, duration: 260, useNativeDriver: true }).start();

    at(180, () => {
      triggerHaptic("warning");
      Animated.parallel([
        Animated.spring(ticketY, {
          toValue: 0,
          friction: 7,
          tension: 55,
          useNativeDriver: true,
        }),
        Animated.timing(ticketOpacity, { toValue: 1, duration: 320, useNativeDriver: true }),
        Animated.timing(ticketRotate, {
          toValue: 1,
          duration: 620,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    });

    at(760, () => {
      Animated.parallel([
        Animated.timing(wordOpacity, { toValue: 1, duration: 380, useNativeDriver: true }),
        Animated.spring(wordY, { toValue: 0, friction: 8, tension: 60, useNativeDriver: true }),
      ]).start();
    });

    at(1150, () => {
      Animated.timing(subOpacity, { toValue: 1, duration: 420, useNativeDriver: true }).start();
    });

    at(1600, () => {
      Animated.timing(ctaOpacity, { toValue: 1, duration: 320, useNativeDriver: true }).start();
    });

    at(5400, onDone);

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [ctaOpacity, fade, onDone, subOpacity, ticketOpacity, ticketRotate, ticketY, wordOpacity, wordY]);

  const ticketWidth = Math.min(W * 0.44, 200);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
      <LinearGradient
        colors={["#1c2638", "#121a2b", "#070b14"]}
        locations={[0, 0.5, 1]}
        style={StyleSheet.absoluteFill}
      />

      <View pointerEvents="none" style={[styles.absoluteCenter, { opacity: 0.24 }]}>
        <Image source={GLOW_COOL} style={{ width: W * 0.9, height: W * 0.9 }} />
      </View>

      <Rain width={W} height={H} />
      <FallingBits width={W} height={H} kind="lost" />

      <View style={styles.stack}>
        <Animated.View
          style={{
            transform: [
              { translateY: ticketY },
              {
                rotate: ticketRotate.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["-18deg", "-7deg"],
                }),
              },
            ],
            opacity: ticketOpacity,
          }}
        >
          <Image
            source={TICKET_LOST}
            style={{ width: ticketWidth, height: ticketWidth * (768 / 640) }}
            resizeMode="contain"
          />
        </Animated.View>

        <Animated.Image
          source={NO_LUCK_WORD}
          style={{
            width: Math.min(W * 0.8, 340),
            height: Math.min(W * 0.8, 340) * (202 / 1709),
            marginTop: 34,
            opacity: wordOpacity,
            transform: [{ translateY: wordY }],
          }}
          resizeMode="contain"
        />

        <Animated.Text style={[styles.lostSub, { opacity: subOpacity }]}>
          Ce sera pour la prochaine.
        </Animated.Text>

        {stake > 0 ? (
          <Animated.Text style={[styles.lostMeta, { opacity: subOpacity }]}>
            Mise perdue : {eur(stake)}
          </Animated.Text>
        ) : null}

        <Animated.View style={{ opacity: ctaOpacity, marginTop: 30 }}>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.ghostCta, pressed && { transform: [{ scale: 0.97 }] }]}
          >
            <Text style={styles.ghostCtaText}>Voir mon ticket</Text>
          </Pressable>
        </Animated.View>
      </View>

      <Pressable onPress={onClose} hitSlop={12} style={styles.closeBtn}>
        <X size={18} color="#e8eefb" strokeWidth={2.4} />
      </Pressable>
    </Animated.View>
  );
}

/* -------------------------------------------------------------------------- */
/*  Conteneur public                                                          */
/* -------------------------------------------------------------------------- */

export interface CouponCelebrationBet {
  id: number;
  kind: string;
  status: string;
  potentialWin: number;
  stake: number;
  placedAt?: string | null;
  settledAt?: string | null;
}

/** On ne rejoue pas la fête pour un ticket réglé il y a longtemps. */
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function isFresh(bet: CouponCelebrationBet): boolean {
  const raw = bet.settledAt ?? bet.placedAt ?? null;
  if (!raw) return true;
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return true;
  return Date.now() - time <= MAX_AGE_MS;
}

export function CouponCelebration({
  bet,
  onClose,
}: {
  bet: CouponCelebrationBet | null | undefined;
  onClose?: () => void;
}) {
  const [kind, setKind] = useState<Kind | null>(null);
  const [visible, setVisible] = useState(false);
  const exit = useRef(new Animated.Value(1)).current;
  const closedRef = useRef(false);

  const target: Kind | null =
    bet && isFresh(bet) && bet.status === "won"
      ? "won"
      : bet && isFresh(bet) && bet.status === "lost"
        ? "lost"
        : null;
  const storageKey =
    bet && target ? `${SEEN_PREFIX}${bet.kind}:${bet.id}:${target}` : null;

  useEffect(() => {
    if (!target || !storageKey || !bet) {
      setVisible(false);
      setKind(null);
      return;
    }
    let cancelled = false;
    closedRef.current = false;
    exit.setValue(1);

    void (async () => {
      let seen = false;
      try {
        seen = (await AsyncStorage.getItem(storageKey)) === "1";
      } catch {
        seen = false;
      }
      if (cancelled || seen) return;
      try {
        await AsyncStorage.setItem(storageKey, "1");
      } catch {
        /* hors-ligne : on rejoue quand même, l'utilisateur peut fermer */
      }
      if (cancelled) return;
      setKind(target);
      setVisible(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [bet, exit, storageKey, target]);

  const close = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    Animated.timing(exit, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start(() => {
      setVisible(false);
      setKind(null);
      onClose?.();
    });
  }, [exit, onClose]);

  if (!visible || !bet) return null;

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={close}>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: exit }]}>
        {kind === "won" ? (
          <WonStage amount={Math.max(0, Math.round(bet.potentialWin))} onDone={close} onClose={close} />
        ) : (
          <LostStage stake={Math.max(0, Math.round(bet.stake))} onDone={close} onClose={close} />
        )}
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  absoluteCenter: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  stack: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingBottom: 24,
  },
  amount: {
    marginTop: 10,
    fontSize: 34,
    fontWeight: "900",
    color: "#ffd11a",
    letterSpacing: -0.5,
    textShadowColor: "rgba(0,0,0,0.45)",
    textShadowOffset: { width: 0, height: 3 },
    textShadowRadius: 8,
  },
  amountSub: {
    marginTop: 4,
    fontSize: 13.5,
    fontWeight: "700",
    color: "rgba(255,255,255,0.94)",
    textAlign: "center",
    textShadowColor: "rgba(0,0,0,0.35)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  lostSub: {
    marginTop: 16,
    fontSize: 15,
    fontWeight: "600",
    color: "rgba(232,238,251,0.85)",
    textAlign: "center",
  },
  lostMeta: {
    marginTop: 8,
    fontSize: 12.5,
    fontWeight: "600",
    color: "rgba(154,170,196,0.9)",
  },
  cta: {
    paddingHorizontal: 26,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: "#ffffff",
  },
  ctaText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#c4000f",
    letterSpacing: 0.2,
  },
  ghostCta: {
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(232,238,251,0.35)",
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  ghostCtaText: {
    fontSize: 13.5,
    fontWeight: "700",
    color: "#e8eefb",
  },
  closeBtn: {
    position: "absolute",
    top: 54,
    right: 20,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0,0,0,0.22)",
  },
});
