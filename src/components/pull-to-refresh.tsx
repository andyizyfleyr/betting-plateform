"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { triggerHaptic } from "@/lib/feedback";
import { useNetworkQuality } from "@/lib/network-saver";
import { cn } from "@/lib/format";
import { setPtr } from "@/lib/ptr-store";

const PULL_THRESHOLD = 52;
const MAX_PULL = 76;

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  haptics?: boolean;
  children: ReactNode;
  /** Skeleton animé affiché pendant l'actualisation (sensation de page rechargée). */
  skeleton?: ReactNode;
}

/**
 * Pull-to-refresh sans poussée de page :
 * - la page ne bouge **jamais** (pas de translation du contenu) ;
 * - le geste écrit dans le store partagé → l'indicateur s'affiche dans la
 *   **topbar** du shell (statique en tirage, rotation pendant le refresh) ;
 * - seuil52 px amorti, haptiques, actif uniquement tout en haut de la page.
 */
export function PullToRefresh({
  onRefresh,
  haptics = true,
  children,
  skeleton,
}: PullToRefreshProps) {
  const { isOffline } = useNetworkQuality();
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const pullingRef = useRef(false);
  const armedRef = useRef(false);
  const pullPxRef = useRef(0);

  const [refreshing, setRefreshing] = useState(false);

  // L'état du store suit le prop `refreshing` local (skeleton + indicateur).
  useEffect(() => {
    setPtr(
      refreshing
        ? { refreshing: true, progress: 1 }
        : { refreshing: false, progress: 0 },
    );
    return () => {
      setPtr({ refreshing: false, progress: 0 });
    };
  }, [refreshing]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (refreshing || typeof window === "undefined") return;
    if (window.scrollY > 2) {
      startRef.current = null;
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    startRef.current = { x: t.clientX, y: t.clientY };
    pullingRef.current = false;
    armedRef.current = false;
    pullPxRef.current = 0;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!startRef.current || refreshing || typeof window === "undefined") return;
    if (window.scrollY > 2) {
      startRef.current = null;
      if (pullingRef.current) {
        pullingRef.current = false;
        setPtr({ progress: 0 });
      }
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - startRef.current.x;
    const dy = t.clientY - startRef.current.y;

    if (!pullingRef.current) {
      // Si geste latéral (carrousel hero ou matchs), on abandonne immédiatement
      if (Math.abs(dx) > 10 && Math.abs(dx) >= dy) {
        startRef.current = null;
        return;
      }
      if (dy > 10 && dy > Math.abs(dx) * 1.35) {
        pullingRef.current = true;
      } else {
        return;
      }
    }

    if (dy <= 0) {
      pullPxRef.current = 0;
      setPtr({ progress: 0 });
      return;
    }

    // Amorti doux : feedback proportionnel au doigt, seuil à52.
    const damped = Math.min(MAX_PULL, Math.round(Math.pow(dy, 0.84) * 1.35));
    pullPxRef.current = damped;
    setPtr({ progress: Math.min(1, damped / PULL_THRESHOLD) });

    if (damped >= PULL_THRESHOLD && !armedRef.current) {
      armedRef.current = true;
      triggerHaptic(haptics, 10);
    } else if (damped < PULL_THRESHOLD && armedRef.current) {
      armedRef.current = false;
    }
  };

  const handleTouchEnd = () => {
    startRef.current = null;
    if (pullingRef.current) {
      pullingRef.current = false;
    }

    if (refreshing) return;

    if (pullPxRef.current >= PULL_THRESHOLD) {
      setRefreshing(true);
      triggerHaptic(haptics, [12, 20]);
      void Promise.resolve(onRefresh()).finally(() => {
        setTimeout(() => {
          setRefreshing(false);
          armedRef.current = false;
        }, 220);
      });
    } else {
      setPtr({ progress: 0 });
      armedRef.current = false;
    }
  };

  // Annulation (navigateur qui reprend le geste, doigt hors zone) : on
  // RESET uniquement — le refresh ne se déclenche QUE sur relâcher volontaire.
  const handleTouchCancel = () => {
    startRef.current = null;
    pullingRef.current = false;
    armedRef.current = false;
    pullPxRef.current = 0;
    setPtr({ progress: 0 });
  };

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      className="relative"
    >
      {/* Page immobile — seul l'indicateur (topbar) réagit au geste */}
      <div data-ptr-content>
        {/* Bandeau ultra-léger uniquement si hors-ligne */}
        {isOffline && (
          <div className="mb-2 flex items-center justify-center gap-1.5 rounded-xl bg-amber-500/12 px-3 py-1.5 text-[10.5px] font-medium text-amber-800 lg:hidden">
            <WifiOff className="h-3.5 w-3.5 shrink-0" strokeWidth={2.3} />
            <span>Connexion interrompue · Actualisation dès le retour du réseau</span>
          </div>
        )}

        {refreshing && skeleton ? skeleton : children}
      </div>
    </div>
  );
}
