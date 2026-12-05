import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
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
import Svg, { Circle, Defs, Polygon, RadialGradient, Stop } from "react-native-svg";

import { useApp } from "@/context/app-context";
import { eur, formatOdds } from "@/lib/format";
import { triggerHaptic } from "@/theme/tokens";

/* -------------------------------------------------------------------------- */
/*  Assets                                                                    */
/* -------------------------------------------------------------------------- */

const MONEY = require("../../assets/boom/money-wings.png");
const TICKET_LOST = require("../../assets/boom/no-luck.png");
const NO_LUCK_WORD = require("../../assets/boom/pas-de-chance.png");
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

function Halo({
  size,
  color,
  opacity = 0.9,
}: {
  size: number;
  color: string;
  opacity?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Defs>
        <RadialGradient id="pulse-halo" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor={color} stopOpacity={opacity} />
          <Stop offset="0.4" stopColor={color} stopOpacity={opacity * 0.5} />
          <Stop offset="0.72" stopColor={color} stopOpacity={opacity * 0.16} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx="50" cy="50" r="50" fill="url(#pulse-halo)" />
    </Svg>
  );
}

/* -------------------------------------------------------------------------- */
/*  BOOOOM écrit lettre par lettre                                            */
/* -------------------------------------------------------------------------- */

const BOOM_LETTERS = ["B", "O", "O", "O", "O", "M"];

function BoomWord({ startDelay, fontSize }: { startDelay: number; fontSize: number }) {
  const values = useRef(BOOM_LETTERS.map(() => new Animated.Value(0))).current;

  useEffect(() => {
    const animation = Animated.stagger(
      105,
      values.map((value) =>
        Animated.spring(value, {
          toValue: 1,
          friction: 5,
          tension: 130,
          useNativeDriver: true,
        })
      )
    );
    const timer = setTimeout(() => {
      triggerHaptic("light");
      animation.start();
    }, startDelay);
    return () => {
      clearTimeout(timer);
      animation.stop();
    };
  }, [startDelay, values]);

  return (
    <View style={styles.boomRow}>
      {BOOM_LETTERS.map((letter, index) => (
        <Animated.Text
          key={`${letter}-${index}`}
          style={[
            styles.boomLetter,
            {
              fontSize,
              opacity: values[index],
              transform: [
                {
                  scale: values[index].interpolate({
                    inputRange: [0, 1],
                    outputRange: [2.1, 1],
                  }),
                },
                {
                  translateY: values[index].interpolate({
                    inputRange: [0, 1],
                    outputRange: [-18, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {letter}
        </Animated.Text>
      ))}
    </View>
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
      const asset: BitConfig["asset"] = kind === "won" && r5 > 0.78 ? "coin" : null;
      const palette = kind === "won" ? WON_COLORS : LOST_COLORS;
      return {
        key: i,
        left: r1 * width,
        size: asset === "coin" ? 16 + r3 * 12 : 5 + r3 * 9,
        delay: r2 * 2400,
        duration: 2500 + r4 * 2300,
        drift: (r3 - 0.5) * 130,
        spin: r4 > 0.5 ? 1 : -1,
        color: palette[Math.floor(r5 * palette.length)],
        asset,
        round: r2 > 0.35,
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
  odds,
  stake,
  firstName,
  onClose,
}: {
  amount: number;
  odds: number;
  stake: number;
  firstName: string | null;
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

    // Le mot finit de s'écrire : impact, éclair et secousse.
    at(1160, () => {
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

      Animated.sequence([
        Animated.timing(shake, { toValue: 1, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: -0.8, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0.55, duration: 50, useNativeDriver: true }),
        Animated.timing(shake, { toValue: -0.35, duration: 55, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0.18, duration: 55, useNativeDriver: true }),
        Animated.timing(shake, { toValue: 0, duration: 60, useNativeDriver: true }),
      ]).start();

    });

    at(1300, () => {
      Animated.parallel([
        Animated.timing(amountOpacity, {
          toValue: 1,
          duration: 260,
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

    at(1380, () => {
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

    at(2150, () => {
      Animated.timing(ctaOpacity, {
        toValue: 1,
        duration: 320,
        useNativeDriver: true,
      }).start();
    });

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
    raysOpacity,
    raysSpin,
    shake,
  ]);

  const moneyWidth = Math.min(W * 0.46, 210);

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
        <Halo size={Math.max(W, H) * 1.15} color="#ffb377" opacity={0.75} />
      </Animated.View>

      <FallingBits width={W} height={H} kind="won" />

      <Animated.View
        style={[
          styles.stack,
          {
            paddingTop: 38,
            paddingBottom: 40,
            paddingHorizontal: 0,
            justifyContent: "space-between",
            transform: [
              {
                translateX: shake.interpolate({
                  inputRange: [-1, 0, 1],
                  outputRange: [-11, 0, 11],
                }),
              },
            ],
          },
        ]}
      >
        {/* L'argent, en haut au milieu */}
        <Animated.View
          style={{
            marginTop: 18,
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
                { translateY: bob.interpolate({ inputRange: [0, 1], outputRange: [0, -9] }) },
                { rotate: bob.interpolate({ inputRange: [0, 1], outputRange: ["-2deg", "2deg"] }) },
              ],
            }}
            resizeMode="contain"
          />
        </Animated.View>

        <View style={styles.middleGroup}>
        {/* BOOOOM écrit lettre par lettre */}
        <BoomWord startDelay={650} fontSize={Math.min(W * 0.17, 74)} />

        {/* Bien joué + prénom, en grand */}
        <Animated.View
          style={{
            opacity: amountOpacity,
            transform: [{ translateY: amountY }],
            alignItems: "center",
            paddingHorizontal: 10,
          }}
        >
          <Text style={styles.cheer}>
            {firstName ? `Bien joué, ${firstName} !` : "Bien joué !"}
          </Text>
          <Text style={styles.amount}>+{eur(shown)}</Text>
          <Text style={styles.amountSub}>Ton ticket est gagné.</Text>

          <Text style={styles.oddsLine}>
            Cote {formatOdds(odds)} · Mise {eur(stake)}
          </Text>
        </Animated.View>
        </View>

        <Animated.View style={{ opacity: ctaOpacity }}>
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
    </Animated.View>
  );
}

/* -------------------------------------------------------------------------- */
/*  Scène « pas de chance »                                                   */
/* -------------------------------------------------------------------------- */

function LostStage({
  stake,
  odds,
  potentialWin,
  firstName,
  onClose,
  onRetry,
}: {
  stake: number;
  odds: number;
  potentialWin: number;
  firstName: string | null;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const { width: W, height: H } = useWindowDimensions();

  const fade = useRef(new Animated.Value(0)).current;
  const halo = useRef(new Animated.Value(0)).current;
  const ticketY = useRef(new Animated.Value(-170)).current;
  const ticketOpacity = useRef(new Animated.Value(0)).current;
  const ticketRotate = useRef(new Animated.Value(0)).current;
  const wordOpacity = useRef(new Animated.Value(0)).current;
  const wordY = useRef(new Animated.Value(24)).current;
  const subOpacity = useRef(new Animated.Value(0)).current;
  const ctaOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, fn: () => void) => {
      timers.push(setTimeout(fn, ms));
    };

    Animated.timing(fade, { toValue: 1, duration: 300, useNativeDriver: true }).start();
    Animated.timing(halo, {
      toValue: 1,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();

    at(160, () => {
      triggerHaptic("warning");
      Animated.parallel([
        Animated.spring(ticketY, {
          toValue: 0,
          friction: 7,
          tension: 52,
          useNativeDriver: true,
        }),
        Animated.timing(ticketOpacity, { toValue: 1, duration: 340, useNativeDriver: true }),
        Animated.timing(ticketRotate, {
          toValue: 1,
          duration: 700,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    });

    at(800, () => {
      Animated.parallel([
        Animated.timing(wordOpacity, { toValue: 1, duration: 400, useNativeDriver: true }),
        Animated.spring(wordY, { toValue: 0, friction: 8, tension: 55, useNativeDriver: true }),
      ]).start();
    });

    at(1200, () => {
      Animated.timing(subOpacity, { toValue: 1, duration: 460, useNativeDriver: true }).start();
    });

    at(1680, () => {
      Animated.timing(ctaOpacity, { toValue: 1, duration: 340, useNativeDriver: true }).start();
    });

    return () => {
      timers.forEach(clearTimeout);
    };
  }, [ctaOpacity, fade, halo, subOpacity, ticketOpacity, ticketRotate, ticketY, wordOpacity, wordY]);

  const ticketWidth = Math.min(W * 0.5, 215);
  const wordWidth = Math.min(W * 0.82, 345);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: fade }]}>
      <LinearGradient
        colors={["#1d2a44", "#101827", "#05080f"]}
        locations={[0, 0.52, 1]}
        style={StyleSheet.absoluteFill}
      />

      <Animated.View pointerEvents="none" style={[styles.absoluteCenter, { opacity: halo }]}>
        <Halo size={Math.max(W, H) * 0.95} color="#6f8fc4" opacity={0.55} />
      </Animated.View>

      <Rain width={W} height={H} />
      <FallingBits width={W} height={H} kind="lost" />

      <View
        style={[
          styles.stack,
          { paddingTop: 26, paddingBottom: 38, justifyContent: "space-between" },
        ]}
      >
        <Animated.View
          style={{
            transform: [
              { translateY: ticketY },
              {
                rotate: ticketRotate.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["-20deg", "-8deg"],
                }),
              },
            ],
            opacity: ticketOpacity,
          }}
        >
          <Image
            source={TICKET_LOST}
            style={{
              width: ticketWidth,
              height: ticketWidth * (768 / 640),
              shadowColor: "#000000",
              shadowOpacity: 0.45,
              shadowRadius: 18,
              shadowOffset: { width: 0, height: 10 },
            }}
            resizeMode="contain"
          />
        </Animated.View>

        <View style={styles.middleGroup}>
        <Animated.Image
          source={NO_LUCK_WORD}
          style={{
            width: wordWidth,
            height: wordWidth * (202 / 1709),
            marginTop: 0,
            opacity: wordOpacity,
            transform: [{ translateY: wordY }],
          }}
          resizeMode="contain"
        />

        <Animated.View style={{ opacity: subOpacity, alignItems: "center", paddingHorizontal: 12 }}>
          <Text style={styles.lostName}>
            {firstName ? `Dommage, ${firstName}.` : "Dommage."}
          </Text>
          <Text style={styles.lostSub}>Ce sera pour la prochaine.</Text>

          {stake > 0 ? (
            <View style={styles.lostCard}>
              <View style={styles.lostCol}>
                <Text style={styles.lostLabel}>MISE</Text>
                <Text style={styles.lostValue}>{eur(stake)}</Text>
              </View>
              <View style={styles.lostSep} />
              <View style={styles.lostCol}>
                <Text style={styles.lostLabel}>COTE</Text>
                <Text style={styles.lostValue}>{formatOdds(odds)}</Text>
              </View>
              {potentialWin > 0 ? (
                <>
                  <View style={styles.lostSep} />
                  <View style={styles.lostCol}>
                    <Text style={styles.lostLabel}>GAIN VISÉ</Text>
                    <Text style={styles.lostValue}>{eur(potentialWin)}</Text>
                  </View>
                </>
              ) : null}
            </View>
          ) : null}
        </Animated.View>
        </View>

        <Animated.View style={[styles.lostActions, { opacity: ctaOpacity }]}>
          {onRetry ? (
            <Pressable
              onPress={onRetry}
              style={({ pressed }) => [styles.retryCta, pressed && { transform: [{ scale: 0.97 }] }]}
            >
              <Text style={styles.retryCtaText}>Réessayer</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.ghostCta, pressed && { transform: [{ scale: 0.97 }] }]}
          >
            <Text style={styles.ghostCtaText}>Voir mon ticket</Text>
          </Pressable>
        </Animated.View>
      </View>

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
  odds?: number;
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

/** Prénom affiché dans la fête : « Bien joué, Koffi ! ». */
function friendlyFirstName(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value || value.includes("@") || /\d{4,}/.test(value)) return null;
  const first = value.split(/\s+/)[0];
  if (!first) return null;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function CouponCelebration({
  bet,
  onClose,
  onRetry,
  replayToken,
}: {
  bet: CouponCelebrationBet | null | undefined;
  onClose?: () => void;
  onRetry?: () => void;
  /** Incrémenter ce nombre rejoue l'animation, même si le ticket a déjà été vu. */
  replayToken?: number;
}) {
  const { user } = useApp();
  const firstName = useMemo(() => friendlyFirstName(user?.name), [user?.name]);
  const [kind, setKind] = useState<Kind | null>(null);
  const [visible, setVisible] = useState(false);
  const exit = useRef(new Animated.Value(1)).current;
  const closedRef = useRef(false);

  const autoTarget: Kind | null =
    bet && isFresh(bet) && bet.status === "won"
      ? "won"
      : bet && isFresh(bet) && bet.status === "lost"
        ? "lost"
        : null;
  const anyTarget: Kind | null =
    bet && bet.status === "won" ? "won" : bet && bet.status === "lost" ? "lost" : null;
  const storageKey =
    bet && anyTarget ? `${SEEN_PREFIX}${bet.kind}:${bet.id}:${anyTarget}` : null;
  const forcedRef = useRef(0);

  // 1) Lecture automatique : une seule fois par ticket, et seulement s'il est récent.
  useEffect(() => {
    if (!autoTarget || !storageKey || !bet) return;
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
      setKind(autoTarget);
      setVisible(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [autoTarget, bet, exit, storageKey]);

  // 2) Le joueur appuie sur « Rejouer l'animation ».
  useEffect(() => {
    const token = replayToken ?? 0;
    if (!token || !anyTarget || !bet || !storageKey) return;
    if (token <= forcedRef.current) return;
    forcedRef.current = token;
    closedRef.current = false;
    exit.setValue(1);
    setKind(anyTarget);
    setVisible(true);
  }, [anyTarget, bet, exit, replayToken, storageKey]);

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
          <WonStage
            amount={Math.max(0, Math.round(bet.potentialWin))}
            odds={typeof bet.odds === "number" && Number.isFinite(bet.odds) ? bet.odds : 0}
            stake={Math.max(0, Math.round(bet.stake))}
            firstName={firstName}
            onClose={close}
          />
        ) : (
          <LostStage
            stake={Math.max(0, Math.round(bet.stake))}
            odds={typeof bet.odds === "number" && Number.isFinite(bet.odds) ? bet.odds : 0}
            potentialWin={Math.max(0, Math.round(bet.potentialWin))}
            firstName={firstName}
            onClose={close}
            onRetry={onRetry}
          />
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
  boomRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-6deg" }],
    paddingVertical: 4,
  },
  boomLetter: {
    color: "#ffffff",
    fontWeight: "900",
    letterSpacing: 1,
    textShadowColor: "rgba(96,0,8,0.95)",
    textShadowOffset: { width: 0, height: 5 },
    textShadowRadius: 6,
  },
  middleGroup: {
    width: "100%",
    alignItems: "center",
    paddingVertical: 8,
  },
  stack: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingBottom: 24,
  },
  amount: {
    marginTop: 6,
    fontSize: 33,
    fontWeight: "900",
    color: "#ffd11a",
    letterSpacing: -0.5,
    textShadowColor: "rgba(0,0,0,0.45)",
    textShadowOffset: { width: 0, height: 3 },
    textShadowRadius: 8,
  },
  cheer: {
    marginTop: 20,
    fontSize: 25,
    fontWeight: "800",
    color: "#ffffff",
    textAlign: "center",
    letterSpacing: 0.2,
    textShadowColor: "rgba(0,0,0,0.4)",
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 6,
  },
  amountSub: {
    marginTop: 8,
    fontSize: 13.5,
    fontWeight: "700",
    color: "rgba(255,255,255,0.94)",
    textAlign: "center",
    textShadowColor: "rgba(0,0,0,0.35)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  lostName: {
    marginTop: 22,
    fontSize: 22,
    fontWeight: "800",
    color: "#f4f7ff",
    textAlign: "center",
    letterSpacing: 0.2,
  },
  lostSub: {
    marginTop: 6,
    fontSize: 14.5,
    fontWeight: "600",
    color: "rgba(214,224,242,0.72)",
    textAlign: "center",
  },
  lostCard: {
    marginTop: 24,
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(190,210,240,0.18)",
    backgroundColor: "rgba(255,255,255,0.05)",
  },
  lostCol: {
    alignItems: "center",
    paddingHorizontal: 8,
    minWidth: 72,
  },
  lostSep: {
    width: StyleSheet.hairlineWidth,
    alignSelf: "stretch",
    backgroundColor: "rgba(190,210,240,0.22)",
  },
  lostLabel: {
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 1,
    color: "rgba(170,190,220,0.75)",
  },
  lostValue: {
    marginTop: 3,
    fontSize: 14,
    fontWeight: "800",
    color: "#eef3ff",
  },
  lostActions: {
    marginTop: 0,
    alignItems: "center",
    gap: 10,
  },
  retryCta: {
    paddingHorizontal: 30,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: "#eef3ff",
  },
  retryCtaText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#101827",
    letterSpacing: 0.2,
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
  oddsLine: {
    marginTop: 20,
    fontSize: 13,
    fontWeight: "700",
    color: "rgba(255,255,255,0.92)",
    letterSpacing: 0.2,
  },
});
