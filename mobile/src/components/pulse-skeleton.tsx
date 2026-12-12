import React, { useEffect, useRef } from "react";
import {
  Animated,
  Dimensions,
  Easing,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";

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
function MatchCardBody({
  pulse,
  style,
}: {
  pulse: Animated.Value;
  style?: ViewStyle | ViewStyle[];
}) {
  return (
    <Animated.View style={[styles.matchCard, style, { opacity: pulse }]}>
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
  );
}

export function MatchCardSkeleton({ count = 4 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={styles.list}>
      {Array.from({ length: count }).map((_, i) => (
        <MatchCardBody key={i} pulse={pulse} />
      ))}
    </View>
  );
}

/**
 * Squelette de l'accueil : reproduit exactement la mise en page réelle —
 * en-tête de ligne (accent + titre + pill « Voir tout ») puis UNE carte
 * pleine largeur visible par ligne, comme le carrousel réel
 * (cardWidth = fenêtre − 16). `rows` = nombre de lignes réellement affichées.
 */
export function HomeFeedSkeleton({ rows = 2 }: { rows?: number }) {
  const pulse = usePulse();
  const cardWidth = Dimensions.get("window").width - 16;
  return (
    <View accessibilityLabel="Chargement" style={{ gap: 16 }}>
      {Array.from({ length: rows }).map((_, r) => (
        <View key={r} style={{ gap: 10 }}>
          {/* En-tête de ligne : accent + titre + pill « Voir tout » */}
          <View style={styles.rowBetween}>
            <View style={[styles.row, { gap: 6 }]}>
              <Block style={{ height: 14, width: 3, borderRadius: 2 }} />
              <Block
                style={{ height: 15, width: r === 0 ? 148 : 172, borderRadius: 4 }}
              />
            </View>
            <Block style={{ height: 22, width: 76, borderRadius: 11 }} />
          </View>
          {/* Carte unique, mêmes dimensions que la carte du carrousel */}
          <MatchCardBody
            pulse={pulse}
            style={{ width: cardWidth, alignSelf: "center" }}
          />
        </View>
      ))}
    </View>
  );
}

/** Carte squelette générique (bordure + rayon + padding des cartes réelles). */
function SkeletonCard({
  pulse,
  style,
  children,
}: {
  pulse: Animated.Value;
  style?: ViewStyle | ViewStyle[];
  children?: React.ReactNode;
}) {
  return (
    <Animated.View style={[styles.skCard, style, { opacity: pulse }]}>
      {children}
    </Animated.View>
  );
}

function SkBlock({
  pulse,
  style,
}: {
  pulse: Animated.Value;
  style?: ViewStyle | ViewStyle[];
}) {
  return (
    <Animated.View style={[styles.block, style, { opacity: pulse }]} />
  );
}

/**
 * Squelette du détail « Pari Combiné » : en-tête, carte récap (Progression +
 * segments + Mise/Cote/Gain), libellé de section, puis UNE carte par sélection
 * (dimensions des vraies ComboLegCard).
 */
export function CombineBetSkeleton({
  segments = 7,
  selections = 3,
}: {
  segments?: number;
  selections?: number;
}) {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={{ gap: 12 }}>
      {/* En-tête : retour + titre + partage */}
      <View style={styles.rowBetween}>
        <View style={[styles.row, { gap: 10 }]}>
          <SkBlock pulse={pulse} style={{ height: 36, width: 36, borderRadius: 18 }} />
          <View style={{ gap: 6 }}>
            <SkBlock pulse={pulse} style={{ height: 16, width: 132, borderRadius: 4 }} />
            <SkBlock pulse={pulse} style={{ height: 11, width: 176, borderRadius: 4 }} />
          </View>
        </View>
        <SkBlock pulse={pulse} style={{ height: 32, width: 92, borderRadius: 16 }} />
      </View>

      {/* Carte récapitulative */}
      <SkeletonCard pulse={pulse}>
        <View style={styles.rowBetween}>
          <SkBlock pulse={pulse} style={{ height: 12, width: 84, borderRadius: 4 }} />
          <SkBlock pulse={pulse} style={{ height: 20, width: 104, borderRadius: 10 }} />
        </View>
        {/* Piste de progression : un segment par sélection (comme le réel) */}
        <View style={{ marginTop: 8, height: 8, flexDirection: "row", gap: 3 }}>
          {Array.from({ length: Math.max(1, segments) }).map((_, i) => (
            <SkBlock
              key={i}
              pulse={pulse}
              style={{ flex: 1, height: "100%", borderRadius: 999 }}
            />
          ))}
        </View>
        {/* Mise / Cote / Gain */}
        <View
          style={{
            marginTop: 14,
            borderTopWidth: 1,
            borderTopColor: "rgba(229,231,235,0.7)",
            paddingTop: 12,
            flexDirection: "row",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          {[0, 1, 2].map((c) => (
            <View
              key={c}
              style={{
                flex: 1,
                gap: 4,
                alignItems: c === 1 ? "center" : c === 2 ? "flex-end" : "flex-start",
              }}
            >
              <SkBlock pulse={pulse} style={{ height: 10, width: 36, borderRadius: 4 }} />
              <SkBlock pulse={pulse} style={{ height: 15, width: 68, borderRadius: 4 }} />
            </View>
          ))}
        </View>
      </SkeletonCard>

      {/* Libellé de section */}
      <SkBlock pulse={pulse} style={{ height: 12, width: 178, borderRadius: 4, marginHorizontal: 2 }} />

      {/* Une carte par sélection */}
      {Array.from({ length: Math.max(1, selections) }).map((_, i) => (
        <SkeletonCard key={i} pulse={pulse} style={{ padding: 14 }}>
          <View style={styles.rowBetween}>
            <View style={[styles.row, { gap: 8 }]}>
              <SkBlock pulse={pulse} style={{ height: 18, width: 18, borderRadius: 9 }} />
              <SkBlock pulse={pulse} style={{ height: 14, width: 104, borderRadius: 4 }} />
            </View>
            <SkBlock pulse={pulse} style={{ height: 12, width: 92, borderRadius: 4 }} />
          </View>
          <View style={{ marginTop: 12, gap: 10 }}>
            {[0, 1].map((t) => (
              <View key={t} style={styles.row}>
                <SkBlock pulse={pulse} style={{ height: 26, width: 26, borderRadius: 13 }} />
                <SkBlock
                  pulse={pulse}
                  style={{ height: 14, width: t === 0 ? 168 : 148, borderRadius: 4 }}
                />
              </View>
            ))}
          </View>
          {/* Boîte « Choix : … » + cote */}
          <View
            style={{
              marginTop: 12,
              borderRadius: 12,
              backgroundColor: "#f4f5f7",
              paddingHorizontal: 12,
              paddingVertical: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <SkBlock pulse={pulse} style={{ height: 14, width: "58%", borderRadius: 4 }} />
            <SkBlock pulse={pulse} style={{ height: 30, width: 58, borderRadius: 9 }} />
          </View>
        </SkeletonCard>
      ))}
    </View>
  );
}

/**
 * Squelette du détail « Pari Simple » : en-tête, carte récap (ligue +
 * Mise/Cote/Gain), carte RENCONTRE (équipes + score + choix).
 */
export function SimpleBetSkeleton() {
  const pulse = usePulse();
  return (
    <View accessibilityLabel="Chargement" style={{ gap: 14 }}>
      {/* En-tête : retour + titre + partage */}
      <View style={styles.rowBetween}>
        <View style={[styles.row, { gap: 10 }]}>
          <SkBlock pulse={pulse} style={{ height: 36, width: 36, borderRadius: 18 }} />
          <SkBlock pulse={pulse} style={{ height: 17, width: 128, borderRadius: 4 }} />
        </View>
        <SkBlock pulse={pulse} style={{ height: 32, width: 96, borderRadius: 16 }} />
      </View>

      {/* Carte récapitulative financière */}
      <SkeletonCard pulse={pulse}>
        <View style={styles.rowBetween}>
          <View style={[styles.row, { gap: 8 }]}>
            <SkBlock pulse={pulse} style={{ height: 14, width: 14, borderRadius: 7 }} />
            <SkBlock pulse={pulse} style={{ height: 14, width: 92, borderRadius: 4 }} />
          </View>
          <SkBlock pulse={pulse} style={{ height: 12, width: 86, borderRadius: 4 }} />
        </View>
        <View
          style={{
            marginTop: 14,
            borderTopWidth: 1,
            borderTopColor: "rgba(229,231,235,0.7)",
            paddingTop: 12,
            flexDirection: "row",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          {[0, 1, 2].map((c) => (
            <View
              key={c}
              style={{
                flex: 1,
                gap: 4,
                alignItems: c === 1 ? "center" : c === 2 ? "flex-end" : "flex-start",
              }}
            >
              <SkBlock pulse={pulse} style={{ height: 10, width: 36, borderRadius: 4 }} />
              <SkBlock pulse={pulse} style={{ height: 15, width: 68, borderRadius: 4 }} />
            </View>
          ))}
        </View>
      </SkeletonCard>

      {/* Carte RENCONTRE */}
      <SkeletonCard pulse={pulse} style={{ padding: 14 }}>
        <View style={styles.rowBetween}>
          <SkBlock pulse={pulse} style={{ height: 12, width: 108, borderRadius: 4 }} />
          <SkBlock pulse={pulse} style={{ height: 20, width: 48, borderRadius: 10 }} />
        </View>
        <View style={{ marginTop: 14, gap: 12 }}>
          {[0, 1].map((t) => (
            <View key={t} style={styles.rowBetween}>
              <View style={[styles.row, { gap: 10 }]}>
                <SkBlock pulse={pulse} style={{ height: 26, width: 26, borderRadius: 13 }} />
                <SkBlock
                  pulse={pulse}
                  style={{ height: 14, width: t === 0 ? 160 : 136, borderRadius: 4 }}
                />
              </View>
              <SkBlock pulse={pulse} style={{ height: 22, width: 30, borderRadius: 8 }} />
            </View>
          ))}
        </View>
        <View
          style={{
            marginTop: 14,
            borderRadius: 12,
            backgroundColor: "#f4f5f7",
            paddingHorizontal: 12,
            paddingVertical: 10,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <SkBlock pulse={pulse} style={{ height: 14, width: "58%", borderRadius: 4 }} />
          <SkBlock pulse={pulse} style={{ height: 30, width: 58, borderRadius: 9 }} />
        </View>
      </SkeletonCard>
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
  skCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 12,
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
