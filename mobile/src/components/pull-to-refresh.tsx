import React, { useEffect, useRef } from "react";
import { RefreshControl, View } from "react-native";
import { triggerHaptic } from "@/theme/tokens";
import { setPtr } from "@/lib/ptr-store";

const PULL_THRESHOLD = 52;
/** Délai au-delà duquel un signal de tirage sans refresh est consideré fini. */
const DRAG_GONE_MS = 1000;

interface PullToRefreshProps {
  /** État piloté par l'écran (setRefreshing). */
  refreshing: boolean;
  onRefresh: () => void | Promise<void>;
  haptics?: boolean;
  /** Un seul enfant : le ScrollView (cloné pour y brancher le geste natif). */
  children: React.ReactNode;
}

/**
 * Pull-to-refresh à geste **natif** (`RefreshControl` du ScrollView) :
 * le seul mécanisme fiable sur toutes les pages — sur Android, une ScrollView
 * native intercepte les tirages vers ~8 dp sur l'UI thread et un geste en JS
 * (PanResponder) perd systématiquement la course (doc RN « Gesture Responder
 * System » ; c'est aussi pourquoi toutes les bibliothèques sérieuses
 * s'appuient sur RefreshControl). Avant la tâche28, l'app utilisait déjà
 * RefreshControl — sans ce bug.
 *
 * - Le spinner natif est rendu invisible : **l'indicateur vit dans la
 *   topbar** (store partagé), jamais dans la page.
 * - `refreshing` → store : anneau plein + rotation pendant le rechargement.
 * - Feedback de tirage (opacité réduite, statique) :
 *   - iOS : l'offset négatif du scroll pendant l'élastique (onScroll y<0) ;
 *   - Android : l'annulation native du touch (interception du swipe) →
 *   anneau attéru jusqu'au seuil ou disparition après DRAG_GONE_MS.
 * - Aucune translation pilotée par nos soins : le comportement élastique est
 *   celui du système (identique à avant la tâche28).
 */
export function PullToRefresh({
  refreshing,
  onRefresh,
  haptics = true,
  children,
}: PullToRefreshProps) {
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;
  const dragTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // État du store = source de vérité de l'indicateur (topbar).
  useEffect(() => {
    setPtr(
      refreshing
        ? { refreshing: true, progress: 1 }
        : { refreshing: false, progress: 0 },
    );
  }, [refreshing]);

  useEffect(
    () => () => {
      if (dragTimerRef.current) clearTimeout(dragTimerRef.current);
      setPtr({ refreshing: false, progress: 0 });
    },
    [],
  );

  const clearDragTimer = () => {
    if (dragTimerRef.current) {
      clearTimeout(dragTimerRef.current);
      dragTimerRef.current = null;
    }
  };

  /** Tirage détecté (iOS élastique / Android intercepté) → anneau atténué. */
  const showDragHint = () => {
    if (refreshingRef.current) return;
    setPtr({ progress: 0.4 });
    clearDragTimer();
    dragTimerRef.current = setTimeout(() => {
      dragTimerRef.current = null;
      if (!refreshingRef.current) setPtr({ progress: 0 });
    }, DRAG_GONE_MS);
  };

  const child = React.Children.only(children) as React.ReactElement<{
    style?: unknown;
    onScroll?: (evt: unknown) => void;
    scrollEventThrottle?: number;
    refreshControl?: React.ReactElement;
  }>;
  const childProps = child.props;

  const cloned = React.cloneElement(child, {
    scrollEventThrottle: childProps.scrollEventThrottle ?? 16,
    // Geste natif : le ScrollView pilote lui-même le tirage (fiable partout).
    refreshControl: (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={() => {
          clearDragTimer();
          triggerHaptic("medium", hapticsRef.current);
          void onRefreshRef.current();
        }}
        // Spinner natif invisible — l'indicateur est dans la topbar.
        colors={["rgba(0,0,0,0)"]}
        tintColor="rgba(0,0,0,0)"
        progressBackgroundColor="rgba(0,0,0,0)"
        progressViewOffset={-9999}
      />
    ),
    onScroll: (evt: unknown) => {
      const e = evt as { nativeEvent: { contentOffset: { y: number } } };
      const y = e.nativeEvent.contentOffset.y;
      // iOS : pendant l'élastique le scroll part en négatif → progression.
      if (y < -2 && !refreshingRef.current) {
        setPtr({
          progress: Math.min(1, -y / PULL_THRESHOLD),
        });
      }
      childProps.onScroll?.(evt);
    },
  });

  return (
    <View
      style={styles.container}
      // Android : l'interception native annule le touch JS → c'est le signal
      // « l'utilisateur tire » (le reste du tirage est géré par la native).
      onTouchCancel={() => showDragHint()}
    >
      {cloned}
    </View>
  );
}

const styles = {
  container: {
    flex: 1 as const,
  },
};
