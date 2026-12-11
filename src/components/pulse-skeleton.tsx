import { cn } from "@/lib/format";

/**
 * Squelette de chargement stable : blocs gris qui remplacent le contenu froid.
 * Contrairement à `PulseFlashLoader` (foudre plein écran), il ne « clignote »
 * pas quand des données déjà connues sont en cours de rafraîchissement.
 */
export function PulseSkeleton({
  rows = 6,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      aria-busy="true"
      aria-label="Chargement"
      className={cn("min-h-[240px] space-y-2.5", className)}
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-14 animate-pulse rounded-xl bg-[#e8eaee]"
          style={{ animationDelay: `${i * 60}ms` }}
        />
      ))}
    </div>
  );
}
