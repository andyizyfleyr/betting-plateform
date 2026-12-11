import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View, type ViewStyle } from "react-native";

/**
 * Squelettes de chargement moulus sur les dimensions réelles du contenu
 * mobile (carte match, ticket, question, fiche) — la page a exactement la
 * mise en page finale pendant le chargement.
 */

const GRAY = "#e8eaee";

function usePulse() {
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
  return pulse;
}

function Block({ style }: { style?: ViewStyle | ViewStyle[] }) {
  return <View style={[styles.block, style]} />;
}

/** Squelette d'une liste de cartes match (accueil, tous, virtuels). */
export function MatchCardSkeleton({ count = 4 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: count }).map((_, i) => (
        <Animated.View key={i} style={[styles.matchCard, { opacity: pulse }]}>
          <View style={styles.rowBetween}>
            <Block style={{ height: 22, width: 112, borderRadius: 6 }} />
            <Block style={{ height: 18, width: 64, borderRadius: 9 }} />
          </View>
          <View style={{ marginTop: 10, gap: 8 }}>
            {[0, 1].map((t) => (
              <View key={t} style={styles.row}>
                <Block style={{ height: 28, width: 28, borderRadius: 14 }} />
                <Block
                  style={{
                    height: 14,
                    width: t === 0 ? 168 : 150,
                    borderRadius: 4,
                  }}
                />
              </View>
            ))}
          </View>
          <View style={styles.spacer} />
          <View style={[styles.row, { gap: 6, marginTop: 10 }]}>
            {[0, 1, 2].map((c) => (
              <Block key={c} style={{ flex: 1, height: 36, borderRadius: 12 }} />
            ))}
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

/** Squelette d'une carte résultat (en-tête, équipes, score). */
export function HistoryCardSkeleton({ count = 4 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: count }).map((_, i) => (
        <Animated.View key={i} style={[styles.historyCard, { opacity: pulse }]}>
          <View style={styles.rowBetween}>
            <Block style={{ height: 14, width: 176, borderRadius: 4 }} />
            <Block style={{ height: 16, width: 56, borderRadius: 8 }} />
          </View>
          <View style={{ marginTop: 10, gap: 8 }}>
            {[0, 1].map((t) => (
              <View key={t} style={styles.row}>
                <Block style={{ height: 24, width: 24, borderRadius: 12 }} />
                <Block
                  style={{
                    height: 14,
                    width: t === 0 ? 184 : 164,
                    borderRadius: 4,
                  }}
                />
                <View style={styles.spacer} />
                <Block style={{ height: 16, width: 24, borderRadius: 4 }} />
              </View>
            ))}
          </View>
          <Block
            style={{ height: 10, width: 128, borderRadius: 4, marginTop: 10 }}
          />
        </Animated.View>
      ))}
    </View>
  );
}

/** Squelette de coupon (en-tête, sélections, pied). */
export function TicketSkeleton({ count = 3 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: count }).map((_, i) => (
        <Animated.View key={i} style={[styles.ticketCard, { opacity: pulse }]}>
          <View style={styles.rowBetween}>
            <View style={styles.row}>
              <Block style={{ height: 18, width: 18, borderRadius: 6 }} />
              <Block style={{ height: 14, width: 96, borderRadius: 4 }} />
            </View>
            <Block style={{ height: 16, width: 64, borderRadius: 8 }} />
          </View>
          <View style={{ marginTop: 10, gap: 8 }}>
            {[0, 1].map((t) => (
              <View key={t} style={styles.row}>
                <Block
                  style={{
                    height: 14,
                    width: t === 0 ? "66%" : "50%",
                    borderRadius: 4,
                  }}
                />
                <View style={styles.spacer} />
                <Block style={{ height: 14, width: 48, borderRadius: 4 }} />
              </View>
            ))}
          </View>
          <View style={styles.ticketFooter}>
            <Block style={{ height: 14, width: 96, borderRadius: 4 }} />
            <Block style={{ height: 14, width: 112, borderRadius: 4 }} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

/** Squelette de question (en-tête, énoncé, 2 options). */
export function PredictionSkeleton({ count = 3 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: count }).map((_, i) => (
        <Animated.View key={i} style={[styles.predCard, { opacity: pulse }]}>
          <View style={styles.rowBetween}>
            <Block style={{ height: 16, width: 80, borderRadius: 6 }} />
            <Block style={{ height: 14, width: 64, borderRadius: 7 }} />
          </View>
          <View style={{ marginTop: 8, gap: 6 }}>
            <Block style={{ height: 14, width: "100%", borderRadius: 4 }} />
            <Block style={{ height: 14, width: "72%", borderRadius: 4 }} />
          </View>
          <View style={[styles.row, { gap: 6, marginTop: 10 }]}>
            <Block style={{ flex: 1, height: 36, borderRadius: 10 }} />
            <Block style={{ flex: 1, height: 36, borderRadius: 10 }} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

/** Squelette de fiche match : hero + groupes de marchés. */
export function MatchDetailSkeleton() {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      <Animated.View style={[styles.detailHero, { opacity: pulse }]}>
        <View style={styles.rowBetween}>
          <Block style={{ height: 18, width: 112, borderRadius: 6 }} />
          <Block style={{ height: 18, width: 64, borderRadius: 9 }} />
        </View>
        <View style={{ marginTop: 16, alignItems: "center", gap: 12 }}>
          <View style={[styles.row, { justifyContent: "center", gap: 14 }]}>
            <Block style={{ height: 40, width: 40, borderRadius: 20 }} />
            <Block style={{ height: 16, width: 96, borderRadius: 4 }} />
            <Block style={{ height: 16, width: 28, borderRadius: 4 }} />
            <Block style={{ height: 16, width: 96, borderRadius: 4 }} />
            <Block style={{ height: 40, width: 40, borderRadius: 20 }} />
          </View>
          <Block style={{ height: 32, width: 200, borderRadius: 8 }} />
        </View>
      </Animated.View>
      {[0, 1].map((g) => (
        <Animated.View key={g} style={[styles.marketCard, { opacity: pulse }]}>
          <Block style={{ height: 14, width: 144, borderRadius: 4 }} />
          <View style={{ marginTop: 10, gap: 6 }}>
            {[0, 1].map((r) => (
              <View key={r} style={[styles.row, { gap: 6 }]}>
                {[0, 1, 2].map((c) => (
                  <Block
                    key={c}
                    style={{ flex: 1, height: 36, borderRadius: 12 }}
                  />
                ))}
              </View>
            ))}
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

/**
 * Squelette générique — filet de sécurité pour les vues sans variante dédiée.
 */
export function PulseSkeleton({ rows = 6 }: { rows?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: rows }).map((_, i) => (
        <Animated.View
          key={i}
          style={[styles.block, { height: 56, borderRadius: 12, opacity: pulse }]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: 10,
    paddingHorizontal: 2,
  },
  block: {
    backgroundColor: GRAY,
    borderRadius: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  spacer: {
    flex: 1,
  },
  matchCard: {
    minHeight: 160,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 13,
  },
  historyCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 14,
  },
  ticketCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 12,
  },
  predCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 14,
  },
  detailHero: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 16,
    minHeight: 170,
  },
  marketCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 12,
  },
  ticketFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "#e6e8ee",
  },
});
