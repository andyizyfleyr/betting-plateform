import { cn } from "@/lib/format";

/**
 * Squelettes de chargement moulus sur les dimensions réelles du contenu
 * (carte match, ticket, question, fiche) — pas de barres génériques :
 * pendant le chargement, la page a exactement la mise en page finale.
 * Chaque bloc gris pulse doucement (animate-pulse).
 */

function MatchCardSkeletonItem() {
  return (
    <div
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
        <MatchCardSkeletonItem key={i} />
      ))}
    </div>
  );
}

/**
 * Squelette de l'accueil : reproduit exactement la mise en page réelle —
 * en-tête desktop, hero, barre de recherche, puis une ligne de carrousel par
 * section avec UNE carte visible (mêmes classes que la vraie carte du
 * carrousel : pleine largeur en mobile, 89vw/max-328 en desktop).
 * `rows` = nombre de lignes réellement affichées (EN DIRECT conditionnelle +
 * avant-match toujours présent → 1 ou 2 au refresh).
 */
export function HomeFeedSkeleton({
  rows = 2,
  chrome = false,
}: {
  rows?: number;
  chrome?: boolean;
}) {
  return (
    <div
      aria-busy="true"
      aria-label="Chargement"
      className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-2.5 lg:px-0 lg:py-0"
    >
      {chrome ? (
        <>
          {/* En-tête desktop */}
          <div className="hidden items-baseline justify-between gap-2 lg:flex">
            <div className="h-4 w-28 rounded bg-[#e8eaee] animate-pulse" />
            <div className="h-3.5 w-36 rounded bg-[#e8eaee] animate-pulse" />
          </div>
          {/* Hero publicitaire (masqué en desktop, comme le réel) */}
          <div className="h-[118px] w-full shrink-0 overflow-hidden rounded-2xl bg-[#e8eaee] animate-pulse lg:hidden" />
          {/* Barre de recherche */}
          <div className="mb-3 lg:mb-4 lg:mt-3">
            <div className="flex h-10 items-center gap-2 rounded-xl border border-edge bg-white px-3">
              <div className="h-4 w-4 rounded bg-[#e8eaee]" />
              <div className="h-3.5 w-52 max-w-[60%] rounded bg-[#e8eaee]" />
            </div>
          </div>
        </>
      ) : null}

      <div className="flex flex-col gap-4">
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r}>
            {/* En-tête de ligne : accent + titre + pill « Voir tout » */}
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-[#e8eaee]" />
                <span
                  className="block h-4 rounded bg-[#e8eaee] animate-pulse"
                  style={{ width: r === 0 ? 148 : 176 }}
                />
              </div>
              <span className="h-[22px] w-16 shrink-0 rounded-full bg-[#e8eaee] animate-pulse" />
            </div>
            {/* Piste carrousel : une seule carte visible, mêmes classes que la vraie */}
            <div className="-mx-2 flex snap-x snap-mandatory scroll-px-2 items-stretch gap-2.5 overflow-hidden px-2 pb-1">
              <div className="w-full max-w-[328px] shrink-0 snap-start max-lg:w-full max-lg:max-w-none max-lg:min-h-[166px]">
                <MatchCardSkeletonItem />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SkDiv({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div
      className={`bg-[#e8eaee] animate-pulse ${className ?? ""}`}
      style={style}
    />
  );
}

/**
 * Squelette du détail « Pari Combiné » : en-tête, carte récap (Progression +
 * segments + Mise/Cote/Gain), libellé de section, une carte par sélection.
 */
export function CombineBetSkeleton({
  segments = 7,
  selections = 3,
}: {
  segments?: number;
  selections?: number;
}) {
  return (
    <div
      aria-busy="true"
      aria-label="Chargement"
      className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-2.5 lg:px-0 lg:py-0"
    >
      {/* En-tête : retour + titre + partage */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <SkDiv className="h-9 w-9 shrink-0 rounded-full" />
          <div className="min-w-0" style={{ display: "grid", gap: 6 }}>
            <SkDiv className="h-4 w-32 rounded" />
            <SkDiv className="h-3 w-44 rounded" />
          </div>
        </div>
        <SkDiv className="h-8 w-24 shrink-0 rounded-full" />
      </div>

      {/* Carte récapitulative */}
      <div className="mt-3.5 rounded-2xl border border-edge bg-white p-3.5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <SkDiv className="h-3 w-20 rounded" />
          <SkDiv className="h-5 w-28 rounded-full" />
        </div>
        {/* Piste de progression : un segment par sélection (comme le réel) */}
        <div className="mt-2 flex h-2 items-stretch gap-1">
          {Array.from({ length: Math.max(1, segments) }).map((_, i) => (
            <SkDiv key={i} className="h-full flex-1 rounded-full" />
          ))}
        </div>
        {/* Mise / Cote / Gain */}
        <div className="mt-3.5 flex items-start justify-between gap-2 border-t border-[rgba(229,231,235,0.7)] pt-3">
          {[0, 1, 2].map((c) => (
            <div
              key={c}
              className={`flex flex-1 flex-col gap-1 ${
                c === 1 ? "items-center" : c === 2 ? "items-end" : "items-start"
              }`}
            >
              <SkDiv className="h-2.5 w-9 rounded" />
              <SkDiv className="h-4 w-16 rounded" />
            </div>
          ))}
        </div>
      </div>

      {/* Libellé de section */}
      <div className="mt-4 px-0.5">
        <SkDiv className="h-3 w-44 rounded" />
      </div>

      {/* Une carte par sélection */}
      <div className="mt-2.5 flex flex-col gap-2.5">
        {Array.from({ length: Math.max(1, selections) }).map((_, i) => (
          <div
            key={i}
            className="rounded-2xl border border-edge bg-white p-3.5 shadow-xs animate-pulse"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SkDiv className="h-[18px] w-[18px] rounded-full" />
                <SkDiv className="h-3.5 w-24 rounded" />
              </div>
              <SkDiv className="h-3 w-24 rounded" />
            </div>
            <div className="mt-3 flex flex-col gap-2.5">
              {[0, 1].map((t) => (
                <div key={t} className="flex items-center gap-2.5">
                  <SkDiv className="h-6 w-6 shrink-0 rounded-full" />
                  <SkDiv
                    className="h-3.5 rounded"
                    style={{ width: t === 0 ? 168 : 148 }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between gap-2.5 rounded-xl bg-[#f4f5f7] px-3 py-2.5">
              <SkDiv className="h-3.5 rounded" style={{ width: "58%" }} />
              <SkDiv className="h-7 w-14 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Squelette du détail « Pari Simple » : récap + carte RENCONTRE. */
export function SimpleBetSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Chargement"
      className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-2.5 lg:px-0 lg:py-0"
    >
      {/* En-tête */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <SkDiv className="h-9 w-9 shrink-0 rounded-full" />
          <SkDiv className="h-4 w-32 rounded" />
        </div>
        <SkDiv className="h-8 w-24 shrink-0 rounded-full" />
      </div>

      {/* Carte récapitulative financière */}
      <div className="mt-3.5 rounded-2xl border border-edge bg-white p-3.5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SkDiv className="h-3.5 w-3.5 rounded-full" />
            <SkDiv className="h-3.5 w-24 rounded" />
          </div>
          <SkDiv className="h-3 w-24 rounded" />
        </div>
        <div className="mt-3.5 flex items-start justify-between gap-2 border-t border-[rgba(229,231,235,0.7)] pt-3">
          {[0, 1, 2].map((c) => (
            <div
              key={c}
              className={`flex flex-1 flex-col gap-1 ${
                c === 1 ? "items-center" : c === 2 ? "items-end" : "items-start"
              }`}
            >
              <SkDiv className="h-2.5 w-9 rounded" />
              <SkDiv className="h-4 w-16 rounded" />
            </div>
          ))}
        </div>
      </div>

      {/* Carte RENCONTRE */}
      <div className="mt-3.5 rounded-2xl border border-edge bg-white p-3.5 shadow-xs animate-pulse">
        <div className="flex items-center justify-between gap-2">
          <SkDiv className="h-3 w-28 rounded" />
          <SkDiv className="h-5 w-12 rounded-full" />
        </div>
        <div className="mt-3.5 flex flex-col gap-3">
          {[0, 1].map((t) => (
            <div key={t} className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <SkDiv className="h-6 w-6 shrink-0 rounded-full" />
                <SkDiv
                  className="h-3.5 rounded"
                  style={{ width: t === 0 ? 160 : 136 }}
                />
              </div>
              <SkDiv className="h-5 w-8 rounded-lg" />
            </div>
          ))}
        </div>
        <div className="mt-3.5 flex items-center justify-between gap-2.5 rounded-xl bg-[#f4f5f7] px-3 py-2.5">
          <SkDiv className="h-3.5 rounded" style={{ width: "58%" }} />
          <SkDiv className="h-7 w-14 rounded-lg" />
        </div>
      </div>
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
