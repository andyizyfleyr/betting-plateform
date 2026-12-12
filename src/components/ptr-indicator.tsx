"use client";

import { cn } from "@/lib/format";
import { usePtr } from "@/lib/ptr-store";

/**
 * Indicateur du pull-to-refresh, rendu par le shell au niveau de la topbar :
 * - **statique** pendant le tirage (apparaît en fondu avec la progression) ;
 * - **tourne uniquement pendant l'actualisation**, calmement (1200 ms/tour) ;
 * - la page n'est jamais poussée : seul cet indicateur bouge.
 * Positionné dans la rangée de la topbar (safe area +8 px, centré horizontalement).
 */
export function PtrIndicator() {
  const { progress, refreshing } = usePtr();
  const opacity = refreshing ? 1 : progress;

  return (
    <div
      aria-live="polite"
      aria-label={refreshing ? "Actualisation…" : "Tirer pour actualiser"}
      className={cn(
        "pointer-events-none absolute left-1/2 top-[calc(env(safe-area-inset-top,0px)+8px)] z-40 -translate-x-1/2 transition-opacity duration-200",
      )}
      style={{ opacity }}
    >
      <div
        className={cn("relative h-8 w-8", refreshing && "animate-spin")}
        style={{ animationDuration: "1200ms" }}
        aria-hidden="true"
      >
        {Array.from({ length: 12 }).map((_, i) => (
          <span
            key={i}
            className="absolute left-1/2 top-1/2 block h-[3px] w-[3px] rounded-full bg-[#e10014]"
            style={{
              transform: `translate(-50%, -50%) rotate(${i * 30}deg) translateY(-13px)`,
              opacity: 0.18 + (i / 12) * 0.82,
            }}
          />
        ))}
      </div>
    </div>
  );
}

export default PtrIndicator;
