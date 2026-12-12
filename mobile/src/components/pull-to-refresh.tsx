import React, { useEffect, useMemo, useRef } from "react";
import { PanResponder, View } from "react-native";
import { triggerHaptic } from "@/theme/tokens";
import { setPtr } from "@/lib/ptr-store";

const PULL_THRESHOLD = 52;
const MAX_PULL = 76;

interface PullToRefreshProps {
  /** État piloté par l'écran (setRefreshing). */
  refreshing: boolean;
  onRefresh: () => void | Promise<void>;
  haptics?: boolean;
  /** Un seul enfant : le ScrollView (cloné pour pister le scroll). */
  children: React.ReactNode;
}

/**
 * Pull-to-refresh sans poussée de page :
 * - la page ne bouge **jamais** (pas de translation du contenu) ;
 * - le geste écrit dans le store partagé → l'indicateur s'affiche dans la
 *   **topbar** du shell (statique en tirage, rotation pendant le refresh) ;
 * - seuil52 px amorti, haptiques, actif uniquement tout en haut de la liste et
 *   sur un geste vertical franc (carrousels/défilement intouchés).
 * - capture du geste : l'indicateur gagne la négociation du réservoir face aux
 *   scrollViews imbriquées (fiabilise toutes les pages, pas seulement l'accueil).
 */
export function PullToRefresh({
  refreshing,
  onRefresh,
  haptics = true,
  children,
}: PullToRefreshProps) {
  const scrollYRef = useRef(0);
  const armedRef = useRef(false);
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;

  // L'écran a (re)pris la main : l'état du store suit son prop `refreshing`.
  useEffect(() => {
    setPtr(
      refreshing
        ? { refreshing: true, progress: 1 }
        : { refreshing: false, progress: 0 },
    );
    return () => {
      // Démontage (navigation) : on ne laisse pas un écran fantôme tourner.
      setPtr({ refreshing: false, progress: 0 });
    };
  }, [refreshing]);

  const shouldStart = (_evt: unknown, g: { dx: number; dy: number }) => {
    if (refreshingRef.current) return false;
    if (scrollYRef.current > 2) return false;
    // Gestes latéraux (carrousel hero/lignes) → on n'intervient pas.
    if (Math.abs(g.dx) > 10 && Math.abs(g.dx) >= Math.abs(g.dy)) {
      return false;
    }
    // Seuil BAS (5 px) : il faut réclamer le geste AVANT que la ScrollView
    // native (interception ~8 dp Android) n'annule la séquence tactile —
    // sinon le swipe meurt sur tous les écrans sauf ceux où le doigt démarre
    // sur un carrousel horizontal (l'accueil).5 px > gigue de tap (<3 px).
    return g.dy > 5 && g.dy > Math.abs(g.dx) * 1.35;
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        // Capture : le conteneur prime sur les scrollViews imbriquées dès
        // qu'il s'agit d'un tirage vertical franc en haut de liste.
        onMoveShouldSetPanResponderCapture: shouldStart,
        onMoveShouldSetPanResponder: shouldStart,
        // L'utilisateur remonte le doigt → on rend la main à la ScrollView.
        onPanResponderTerminationRequest: (_evt, g) => g.dy <= 0,
        onPanResponderMove: (_evt, g) => {
          if (g.dy <= 0) {
            armedRef.current = false;
            setPtr({ progress: 0 });
            return;
          }
          const damped = Math.min(MAX_PULL, Math.pow(g.dy, 0.84) * 1.35);
          const progress = Math.min(1, damped / PULL_THRESHOLD);
          if (!armedRef.current && progress >= 1) {
            armedRef.current = true;
            triggerHaptic("light", hapticsRef.current);
          } else if (armedRef.current && progress < 1) {
            armedRef.current = false;
          }
          setPtr({ progress });
        },
        onPanResponderRelease: () => {
          if (armedRef.current) {
            armedRef.current = false;
            triggerHaptic("medium", hapticsRef.current);
            setPtr({ progress: 1 });
            // L'écran met refreshing=true → l'indicateur se met à tourner.
            void onRefreshRef.current();
          } else {
            setPtr({ progress: 0 });
          }
        },
        onPanResponderTerminate: () => {
          armedRef.current = false;
          setPtr({ progress: 0 });
        },
      }),
    [],
  );

  const child = React.Children.only(children) as React.ReactElement<{
    style?: unknown;
    onScroll?: (evt: unknown) => void;
    scrollEventThrottle?: number;
  }>;
  const childProps = child.props;

  const cloned = React.cloneElement(child, {
    scrollEventThrottle: childProps.scrollEventThrottle ?? 16,
    onScroll: (evt: unknown) => {
      const e = evt as { nativeEvent: { contentOffset: { y: number } } };
      scrollYRef.current = e.nativeEvent.contentOffset.y;
      childProps.onScroll?.(evt);
    },
  });

  // Aucune translation : la page reste en place, seul l'indicateur (topbar)
  // réagit au geste.
  return (
    <View style={styles.container} {...pan.panHandlers}>
      {cloned}
    </View>
  );
}

const styles = {
  container: {
    flex: 1 as const,
  },
};
