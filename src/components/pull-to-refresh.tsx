"use client";

import { useRef, useState, type ReactNode } from "react";
import { WifiOff } from "lucide-react";
import { triggerHaptic } from "@/lib/feedback";
import { useNetworkQuality } from "@/lib/network-saver";
import { cn } from "@/lib/format";

/** Seuil de déclenchement — aussi la position de repos pendant le refresh. */
const PULL_THRESHOLD = 52;
/** Amorti maximum du tirage (px). */
const MAX_PULL = 76;
/** Repos du contenu pendant l'actualisation : le doigt lâche à ~52, pas de saut. */
const REST_PULL = 52;
/** Opacité du spinner pleine à partir de ce tirage (fondu progressif). */
const SPINNER_FULL_AT = 40;

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  haptics?: boolean;
  children: ReactNode;
  /** Skeleton animé affiché pendant l'actualisation (sensation de page rechargée). */
  skeleton?: ReactNode;
}

/**
 * Anneau `CupertinoActivityIndicator` (rayon 22,12 points) — le widget
 * demandé initialement, tel quel : la couronne tourne en continu (900 ms),
 * opacité des points en dégradé.
 */
function CupertinoSpinner() {
  return (
    <div
      className="relative h-11 w-11 animate-spin"
      style={{ animationDuration: "900ms" }}
      aria-hidden="true"
    >
      {Array.from({ length: 12 }).map((_, i) => (
        <span
          key={i}
          className="absolute left-1/2 top-1/2 block h-[3.5px] w-[3.5px] rounded-full bg-[#8e8e93]"
          style={{
            transform: `translate(-50%, -50%) rotate(${i * 30}deg) translateY(-19px)`,
            opacity: 0.18 + (i / 12) * 0.82,
          }}
        />
      ))}
    </div>
  );
}

/**
 * Pull-to-refresh synchronisé :
 * - Le contenu suit le doigt **1:1** (`translateY = tirage amorti` en px) :
 *   aucun doublement de vitesse, aucun figement avant le lâcher.
 * - L'indicateur — l'anneau Cupertino demandé — est en haut totalement
 *   (`top-0`), centré.
 * - Pendant l'actualisation le contenu se repose à `REST_PULL` (52 px) en
 *   douceur — le doigt lâche pile à cette valeur, zéro saut.
 * - Ne s'active que tout en haut de la page (`window.scrollY <= 2`) et sur un
 *   geste vertical franc (carrousels/défilement intouchés).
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

  const [pullPx, setPullPx] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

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
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!startRef.current || refreshing || typeof window === "undefined") return;
    if (window.scrollY > 2) {
      startRef.current = null;
      if (pullingRef.current) {
        pullingRef.current = false;
        setIsPulling(false);
      }
      if (pullPx !== 0) setPullPx(0);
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
        setIsPulling(true);
      } else {
        return;
      }
    }

    if (dy <= 0) {
      setPullPx(0);
      return;
    }

    // Amorti doux : le contenu descend exactement avec le doigt (1:1 en px).
    const damped = Math.min(MAX_PULL, Math.round(Math.pow(dy, 0.84) * 1.35));
    setPullPx(damped);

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
      setIsPulling(false);
    }

    if (refreshing) return;

    if (pullPx >= PULL_THRESHOLD) {
      setRefreshing(true);
      // Repos pile là où le doigt a lâché (~52) : transition douce, pas de saut.
      setPullPx(REST_PULL);
      triggerHaptic(haptics, [12, 20]);
      void Promise.resolve(onRefresh()).finally(() => {
        setTimeout(() => {
          setRefreshing(false);
          setPullPx(0);
          armedRef.current = false;
        }, 220);
      });
    } else {
      setPullPx(0);
      armedRef.current = false;
    }
  };

  // Contenu = tirage amorti en px, 1:1 avec le doigt ; repos à52 pendant le
  // refresh puis retour à0 (transition douce à la fin).
  const offset = refreshing ? REST_PULL : pullPx;
  const spinnerOpacity = refreshing ? 1 : Math.min(1, pullPx / SPINNER_FULL_AT);

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className="relative"
    >
      {/* Contenu qui descend avec le doigt */}
      <div
        className={cn(!isPulling && "transition-transform duration-200")}
        style={{ transform: `translateY(${offset}px)` }}
      >
        {/* Bandeau ultra-léger uniquement si hors-ligne */}
        {isOffline && (
          <div className="mb-2 flex items-center justify-center gap-1.5 rounded-xl bg-amber-500/12 px-3 py-1.5 text-[10.5px] font-medium text-amber-800 lg:hidden">
            <WifiOff className="h-3.5 w-3.5 shrink-0" strokeWidth={2.3} />
            <span>Connexion interrompue · Actualisation dès le retour du réseau</span>
          </div>
        )}

        {refreshing && skeleton ? skeleton : children}
      </div>

      {/* Indicateur en haut totalement, fondu progressif avec le tirage */}
      <div
        aria-live="polite"
        aria-label={refreshing ? "Actualisation…" : "Tirer pour actualiser"}
        className={cn(
          "pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 lg:hidden",
          !isPulling && "transition-opacity duration-200",
        )}
        style={{ opacity: spinnerOpacity }}
      >
        <CupertinoSpinner />
      </div>
    </div>
  );
}
