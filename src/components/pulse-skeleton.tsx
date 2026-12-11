import { cn } from "@/lib/format";

/**
 * Squelettes de chargement moulus sur les dimensions réelles du contenu
 * (carte match, ticket, question, fiche) — pas de barres génériques :
 * pendant le chargement, la page a exactement la mise en page finale.
 * Chaque bloc gris pulse doucement (animate-pulse).
 */

function MatchCardSkeletonItem({ keySuffix }: { keySuffix: number }) {
  return (
    <div
      key={keySuffix}
      className="flex min-h-[156px] flex-col rounded-2xl border border-[#e6e8ee] bg-white px-3 py-3 animate-pulse"
    >
      {/* En-tête : ligue + heure */}
      <div className="flex items-center justify-between gap-2">
        <div className="h-[22px] w-28 rounded-md bg-[#e8eaee]" />
        <div className="h-[18px] w-16 rounded-full bg-[#e8eaee]" />
      </div>
      {/* Équipes : avatar + nom */}
      <div className="mt-2.5 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 shrink-0 rounded-full bg-[#e8eaee]" />
          <div className="h-3.5 w-44 max-w-[65%] rounded bg-[#e8eaee]" />
        </div>
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 shrink-0 rounded-full bg-[#e8eaee]" />
          <div className="h-3.5 w-40 max-w-[60%] rounded bg-[#e8eaee]" />
        </div>
      </div>
      {/* Rangée de 3 cotes (cellules h-9 comme les vraies) */}
      <div className="mt-auto grid grid-cols-3 gap-1.5 pt-2.5">
        <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
        <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
        <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
      </div>
    </div>
  );
}

/** Squelette d'une liste de cartes match (accueil, tous, virtuels). */
export function MatchCardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Chargement" className="space-y-2.5">
      {Array.from({ length: count }).map((_, i) => (
        <MatchCardSkeletonItem keySuffix={i} />
      ))}
    </div>
  );
}

/** Squelette d'une carte résultat (MatchHistoryCard : en-tête, équipes, score). */
export function HistoryCardSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Chargement" className="space-y-2.5">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl border border-[#e6e8ee] bg-white p-3.5 animate-pulse"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="h-[14px] w-44 rounded bg-[#e8eaee]" />
            <div className="h-[16px] w-14 rounded-full bg-[#e8eaee]" />
          </div>
          <div className="mt-2.5 flex flex-col gap-2">
            {[0, 1].map((t) => (
              <div key={t} className="flex items-center gap-2">
                <div className="h-6 w-6 shrink-0 rounded-full bg-[#e8eaee]" />
                <div
                  className={cn(
                    "h-3.5 rounded bg-[#e8eaee]",
                    t === 0 ? "w-48 max-w-[60%]" : "w-44 max-w-[55%]",
                  )}
                />
                <div className="ml-auto h-4 w-6 rounded bg-[#e8eaee]" />
              </div>
            ))}
          </div>
          <div className="mt-2.5 h-[10px] w-32 rounded bg-[#e8eaee]" />
        </div>
      ))}
    </div>
  );
}

/** Squelette de coupon (BetTicket : en-tête, lignes de sélections, pied). */
export function TicketSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Chargement" className="space-y-2.5">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl border border-[#e6e8ee] bg-white p-3 animate-pulse"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <div className="h-[18px] w-[18px] rounded-[6px] bg-[#e8eaee]" />
              <div className="h-3.5 w-24 rounded bg-[#e8eaee]" />
            </div>
            <div className="h-4 w-16 rounded-full bg-[#e8eaee]" />
          </div>
          <div className="mt-2.5 flex flex-col gap-2">
            {[0, 1].map((t) => (
              <div key={t} className="flex items-center gap-2">
                <div
                  className={cn(
                    "h-3.5 rounded bg-[#e8eaee]",
                    t === 0 ? "w-2/3" : "w-1/2",
                  )}
                />
                <div className="ml-auto h-3.5 w-12 rounded bg-[#e8eaee]" />
              </div>
            ))}
          </div>
          <div className="mt-2.5 flex items-center justify-between border-t border-[#e6e8ee] pt-2">
            <div className="h-3.5 w-24 rounded bg-[#e8eaee]" />
            <div className="h-3.5 w-28 rounded bg-[#e8eaee]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Squelette de question (carte prédiction : en-tête, énoncé, 2 options). */
export function PredictionSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Chargement" className="space-y-2.5">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl border border-[#e6e8ee] bg-white p-3.5 animate-pulse"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="h-4 w-20 rounded-md bg-[#e8eaee]" />
            <div className="h-[14px] w-16 rounded-full bg-[#e8eaee]" />
          </div>
          <div className="mt-2 flex flex-col gap-1.5">
            <div className="h-3.5 w-full rounded bg-[#e8eaee]" />
            <div className="h-3.5 w-3/4 rounded bg-[#e8eaee]" />
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            <div className="h-9 rounded-lg bg-[#e8eaee]" />
            <div className="h-9 rounded-lg bg-[#e8eaee]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Squelette de fiche match : hero + groupes de marchés (cellules h-9). */
export function MatchDetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Chargement" className="space-y-3">
      {/* Hero : équipes + chrono (hauteur du hero final) */}
      <div className="flex h-[150px] flex-col rounded-2xl border border-[#e6e8ee] bg-white p-4 animate-pulse">
        <div className="flex items-center justify-between">
          <div className="h-[18px] w-28 rounded-md bg-[#e8eaee]" />
          <div className="h-[18px] w-16 rounded-full bg-[#e8eaee]" />
        </div>
        <div className="mt-4 flex flex-col items-center gap-3">
          <div className="flex w-full items-center justify-center gap-4">
            <div className="h-10 w-10 rounded-full bg-[#e8eaee]" />
            <div className="h-4 w-32 rounded bg-[#e8eaee]" />
            <div className="h-4 w-8 rounded bg-[#e8eaee]" />
            <div className="h-4 w-32 rounded bg-[#e8eaee]" />
            <div className="h-10 w-10 rounded-full bg-[#e8eaee]" />
          </div>
          <div className="h-8 w-52 rounded-lg bg-[#e8eaee]" />
        </div>
      </div>
      {/* Groupes de marchés */}
      {[0, 1].map((g) => (
        <div
          key={g}
          className="rounded-2xl border border-[#e6e8ee] bg-white p-3 animate-pulse"
        >
          <div className="h-3.5 w-36 rounded bg-[#e8eaee]" />
          <div className="mt-2.5 flex flex-col gap-1.5">
            {[0, 1].map((r) => (
              <div key={r} className="grid grid-cols-3 gap-1.5">
                <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
                <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
                <div className="h-9 rounded-[12px] bg-[#e8eaee]" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Squelette générique (dimensions standards) — filets de sécurité pour les
 * vues sans variante dédiée.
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
