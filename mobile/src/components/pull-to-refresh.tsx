import React, { useEffect, useRef } from "react";
import { RefreshControl, View } from "react-native";
import { triggerHaptic } from "@/theme/tokens";
import { setPtr } from "@/lib/ptr-store";
import { usePathname, useScreenActive } from "@/lib/router";

const PULL_THRESHOLD = 52;
/** Si le doigt se lève sans refresh, l'anneau doit retomber rapidement. */
const TOUCH_END_RESET_MS = 400;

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
 *   - uniquement quand le **doigt est posé** (`touchingRef`) ET que le scroll
 *     part en négatif (élastique iOS) → anneau proportionnel au tirage ;
 *   - Android : aucun aperçu pendant le geste — le `SwipeRefreshLayout` natif
 *     tire le contenu en translation (aucun `onScroll` exploitable) et le
 *     signal `touchcancel` arrive aussi à **chaque début de scroll/fling**
 *     (`NativeGestureUtil.notifyNativeGestureStarted`) → l'utiliser pour
 *     afficher l'anneau le faisait apparaître « sans tirer » (plainte t35).
 *     L'anneau apparaît au lâcher, comme demandé.
 * - `touchcancel` ne sert **plus** qu'à terminer l'état du geste, jamais à
 *   déclencher l'anneau.
 * - Aucune translation pilotée par nos soins : le comportement élastique est
 *   celui du système (identique à avant la tâche28).
 */
export function PullToRefresh({
  refreshing,
  onRefresh,
  haptics = true,
  children,
}: PullToRefreshProps) {
  const visible = useScreenActive();
  const pathname = usePathname();
  // Ces parcours restent strictement inchangés à la demande de l'opérateur.
  const protectedSection = ["/parametres/depot", "/parametres/retrait", "/parametres/transfert"].includes(pathname);
  const active = protectedSection || visible;
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const hapticsRef = useRef(haptics);
  hapticsRef.current = haptics;
  /** Doigt posé sur l'écran (le seul moment où un aperçu de tirage a un sens). */
  const touchingRef = useRef(false);
  const progressRef = useRef(0);
  const endTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Écrit l'anneau dans le store (topbar) sans réécritures inutiles. */
  const writePtr = (progress: number) => {
    if (progressRef.current === progress) return;
    progressRef.current = progress;
    setPtr({ progress });
  };

  // État du store = source de vérité de l'indicateur (topbar).
  useEffect(() => {
    if (!active) return;
    progressRef.current = refreshing ? 1 : 0;
    setPtr(
      refreshing
        ? { refreshing: true, progress: 1 }
        : { refreshing: false, progress: 0 },
    );
  }, [active, refreshing]);

  useEffect(
    () => () => {
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      if (active) setPtr({ refreshing: false, progress: 0 });
    },
    [active],
  );

  /** Fin de contact (leve/cancel) : plus d'aperçu, et si pas de refresh → masque. */
  const endTouch = () => {
    touchingRef.current = false;
    if (endTimerRef.current) clearTimeout(endTimerRef.current);
    endTimerRef.current = setTimeout(() => {
      endTimerRef.current = null;
      if (!refreshingRef.current) writePtr(0);
    }, TOUCH_END_RESET_MS);
  };

  const child = React.Children.only(children) as React.ReactElement<{
    style?: unknown;
    onScroll?: (evt: unknown) => void;
    scrollEventThrottle?: number;
    refreshControl?: React.ReactElement;
    keyboardShouldPersistTaps?: "always" | "never" | "handled" | boolean;
  }>;
  const childProps = child.props;

  const cloned = React.cloneElement(child, {
    scrollEventThrottle: childProps.scrollEventThrottle ?? 16,
    keyboardShouldPersistTaps: childProps.keyboardShouldPersistTaps ?? (protectedSection ? undefined : "handled"),
    // Geste natif : le ScrollView pilote lui-même le tirage (fiable partout).
    refreshControl: (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={() => {
          if (endTimerRef.current) {
            clearTimeout(endTimerRef.current);
            endTimerRef.current = null;
          }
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
      if (!refreshingRef.current) {
        if (touchingRef.current && y < -2) {
          // Doigt posé + élastique iOS → anneau atténué, proportionnel.
          writePtr(Math.min(1, -y / PULL_THRESHOLD));
        } else if (progressRef.current > 0) {
          // Défilement normal, rebond sans doigt ou tirage relâché → masque.
          writePtr(0);
        }
      }
      childProps.onScroll?.(evt);
    },
  });

  return (
    <View
      style={styles.container}
      onTouchStart={() => {
        touchingRef.current = true;
      }}
      onTouchEnd={endTouch}
      // Ne déclenche JAMAIS l'anneau : ce signal arrive à chaque scroll natif.
      onTouchCancel={endTouch}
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
