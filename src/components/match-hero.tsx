"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Check,
  List,
  MoreVertical,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  X,
  Zap,
} from "lucide-react";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { formatMatchDateTime } from "@/components/market-sheet";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";
import { cn } from "@/lib/format";

export type MatchHeroTab = "info" | "diffusion";

/** Marché spécifique à une mi-temps (1re période) plutôt qu'au temps réglementaire. */
export function isHalfPeriodMarket(key: string): boolean {
  return key.startsWith("ht_") || key === "highest_scoring_half";
}

/** Score de chaque période, déduit des buts de la chronologie. */
export function computeHalfScores(events: ClientMatchEvent[]): {
  first: [number, number];
  second: [number, number];
  total: number;
} {
  let h1 = 0;
  let a1 = 0;
  let h2 = 0;
  let a2 = 0;
  for (const ev of events) {
    if (ev.type !== "goal") continue;
    const minute = Number.parseInt(String(ev.minute).replace(/\D.*/, ""), 10);
    const isFirst = Number.isFinite(minute) ? minute <= 45 : true;
    if (ev.team === "home") {
      if (isFirst) h1 += 1;
      else h2 += 1;
    } else {
      if (isFirst) a1 += 1;
      else a2 += 1;
    }
  }
  return { first: [h1, a1], second: [h2, a2], total: h1 + a1 + h2 + a2 };
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** Réduit la police des noms très longs : on ne coupe jamais un mot. */
function teamNameStyle(name: string): { fontSize: number } {
  const len = name.trim().length;
  if (len > 17) return { fontSize: 12 };
  if (len > 13) return { fontSize: 13 };
  if (len > 11) return { fontSize: 14 };
  return { fontSize: 15 };
}

/** Écusson 34 × 40 (sans étoile). */
function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  const [broken, setBroken] = useState(false);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span className="relative block h-[40px] w-[34px] shrink-0">
      {logo && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logo}
          alt=""
          className="h-full w-full object-contain"
          onError={() => setBroken(true)}
        />
      ) : (
        <span className="grid h-full w-full place-items-center rounded-md bg-white/15 text-[12px] font-semibold text-white">
          {initials}
        </span>
      )}
    </span>
  );
}

/**
 * Bloc collant du haut de la fiche match : il reste fixé en haut de l'écran,
 * se replie au défilement (variable CSS `--p`) puis laisse passer la liste.
 */
/** Course de repli du bloc collant, alignée sur l'app mobile. */
const COLLAPSE_RANGE = 122;

const emptySubscribe = () => () => undefined;

export function MatchStickyHeader({
  children,
  remeasureKey,
}: {
  children: ReactNode;
  /** Toute valeur qui change la hauteur du bloc (onglet, nombre de filtres…). */
  remeasureKey?: string | number;
}) {
  // Rendu uniquement côté client : le bloc est monté dans <body> (portal) pour
  // rester « fixed » quel que soit le conteneur de page.
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const host =
    isClient && typeof document !== "undefined" ? document.body : null;
  const stickRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const rangeRef = useRef(100);
  const rafRef = useRef(0);

  useEffect(() => {
    const stick = stickRef.current;
    const spacer = spacerRef.current;
    if (!stick || !spacer) return;

    const upd = () => {
      // Même course de repli que l'app mobile (`inputRange: [0, 122]`).
      const p = Math.min(1, Math.max(0, (window.scrollY || 0) / COLLAPSE_RANGE));
      stick.style.setProperty("--p", p.toFixed(4));
    };

    const meas = () => {
      stick.style.setProperty("--p", "0");
      const full = stick.offsetHeight;
      stick.style.setProperty("--p", "1");
      const collapsed = stick.offsetHeight;
      const range = Math.max(1, full - collapsed);
      rangeRef.current = range;
      stick.style.setProperty("--hf", `${full}px`);
      stick.style.setProperty("--r", `${range}`);
      spacer.style.height = `${full}px`;
      upd();
    };

    const onScroll = () => {
      if (rafRef.current) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        upd();
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", meas);
    meas();
    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(meas).catch(() => undefined);
    }

    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", meas);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [host, remeasureKey]);

  return (
    <>
      <div ref={spacerRef} aria-hidden="true" />
      {host
        ? createPortal(
            <div
              ref={stickRef}
              className="fixed left-1/2 top-0 z-[70] w-full max-w-[430px] -translate-x-1/2"
            >
              {children}
            </div>,
            host,
          )
        : null}
    </>
  );
}

/**
 * Barre de filtres, identique à l'app : deux boutons ronds (recherche, tous les
 * marchés) puis les pastilles de catégories, et le champ de recherche déplié.
 */
export function MatchFilterPanel({
  items,
  activeKey,
  onSelect,
  search,
  searchOpen,
  onToggleSearch,
  onChangeSearch,
  onOpenGroups,
}: {
  items: Array<{ key: string; label: string }>;
  activeKey: string;
  onSelect: (key: string) => void;
  search: string;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onChangeSearch: (value: string) => void;
  /** Ouvre la feuille des groupes de marches (icone liste). */
  onOpenGroups: () => void;
}) {
  return (
    // Valeurs reprises une à une du `styles` de l'app mobile (panel/panelRow/chip).
    <div className="relative z-30 -mt-4 overflow-hidden rounded-t-[22px] bg-[#eceef1] pb-[10px] pt-2 shadow-[0_-4px_7px_rgba(0,0,0,0.12)]">
      <div className="flex h-[33px] items-center gap-2 overflow-hidden pl-2 pr-[7px]">
        <button
          type="button"
          onClick={onToggleSearch}
          aria-label="Filtrer les marchés"
          aria-pressed={searchOpen}
          className={cn(
            "grid h-[33px] w-[33px] shrink-0 place-items-center rounded-[17px] transition active:scale-95 active:opacity-[0.82]",
            searchOpen ? "bg-[#f7dedf]" : "bg-white",
          )}
        >
          <Pencil size={16} className="text-[#d73338]" strokeWidth={2.4} />
        </button>

        <button
          type="button"
          onClick={onOpenGroups}
          aria-label="Tous les groupes de marchés"
          className="grid h-[33px] w-[33px] shrink-0 place-items-center rounded-[17px] bg-white transition active:scale-95 active:opacity-[0.82]"
        >
          <List size={17} className="text-[#d73338]" strokeWidth={2.4} />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pr-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {items.map((item) => {
            const active = item.key === activeKey;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelect(item.key)}
                className={cn(
                  "flex h-[33px] shrink-0 items-center justify-center whitespace-nowrap rounded-[17px] px-[18px] text-[14px] leading-none transition-colors active:opacity-90",
                  active
                    ? "bg-[#d73338] font-semibold text-white"
                    : "bg-white font-medium text-[#111111]",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {searchOpen ? (
        <div className="mx-2 mt-2 flex h-[33px] items-center gap-[7px] rounded-[17px] bg-white px-3">
          <Search size={14} className="shrink-0 text-[#9aa1ab]" strokeWidth={2.2} />
          <input
            value={search}
            onChange={(e) => onChangeSearch(e.target.value)}
            placeholder="Rechercher un marché"
            autoFocus
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[#111111] outline-none placeholder:text-[#9aa1ab]"
          />
          {search.length > 0 ? (
            <button
              type="button"
              aria-label="Effacer la recherche"
              onClick={() => onChangeSearch("")}
            >
              <X size={14} className="text-[#9aa1ab]" strokeWidth={2.4} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}


/** Feuille (bottom sheet) des groupes de marches : poignee, recherche, liste. */
export function MatchGroupsSheet({
  open,
  items,
  activeKey,
  onSelect,
  onClose,
}: {
  open: boolean;
  items: Array<{ key: string; label: string }>;
  activeKey: string;
  onSelect: (key: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  const q = query.trim().toLowerCase();
  const rows = items.filter(
    (i) => i.key !== "all" && (!q || i.label.toLowerCase().includes(q)),
  );
  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center">
      <button
        type="button"
        aria-label="Fermer"
        onClick={onClose}
        className="absolute inset-0 bg-black/35"
      />
      <div className="relative flex max-h-[58vh] w-full max-w-[430px] flex-col overflow-hidden rounded-t-[22px] bg-white pb-[max(8px,env(safe-area-inset-bottom,0px))]">
        <div className="flex justify-center pt-2">
          <span className="h-1 w-10 rounded-full bg-[#d7dbe0]" />
        </div>
        <div className="px-3 pb-3 pt-2">
          <div className="flex h-[44px] items-center gap-2 rounded-full bg-[#f1f3f5] px-4">
            <Search size={18} className="shrink-0 text-[#8b93a1]" strokeWidth={2.2} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher des sous-jeux"
              className="min-w-0 flex-1 bg-transparent text-[15px] text-[#111] outline-none placeholder:text-[#8b93a1]"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-[#eceef2]">
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-[14px] text-[#6b7280]">
              Aucun groupe ne correspond.
            </p>
          ) : (
            rows.map((item) => {
              const active = item.key === activeKey;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    onSelect(item.key);
                    onClose();
                  }}
                  className={cn(
                    "flex w-full items-center justify-between border-b border-[#eceef2] px-4 py-[14px] text-left text-[16px] last:border-b-0 active:bg-black/4",
                    active ? "font-semibold text-[#d73338]" : "text-[#111]",
                  )}
                >
                  <span className="truncate">{item.label}</span>
                  {active ? <Check className="h-4 w-4 shrink-0" strokeWidth={2.6} /> : null}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export function MatchHero({
  match,
  tab,
  onChangeTab,
  hideTabs,
  onBack,
  dateLabel,
  onOpenBetslip,
  onRefresh,
  onShare,
}: {
  match: ClientMatch;
  tab: MatchHeroTab;
  onChangeTab: (next: MatchHeroTab) => void;
  /** Masque la barre Information / Statistiques sur mobile (match terminé). */
  hideTabs?: boolean;
  onBack: () => void;
  /** Ligne complémentaire sous le chrono (page résultat : « Officiel FT · date »). */
  dateLabel?: string;
  onOpenBetslip?: () => void;
  onRefresh?: () => void;
  onShare?: () => void;
}) {
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const clock = useLiveMatchClockSnapshot(match, match.minute);
  const [menuOpen, setMenuOpen] = useState(false);

  const gameMinute = Math.max(
    0,
    Math.min(120, Number.isFinite(clock.gameMinute) ? clock.gameMinute : 0),
  );
  const totalSeconds = Math.max(0, Math.round(clock.elapsedSeconds ?? 0));
  const clockMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  const hasScore = isLive || isFinished;

  const periodName = isFinished
    ? "Terminé"
    : match.source === "virtual"
      ? "En cours"
      : clock.isHalfTime
        ? "Mi-temps"
        : gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps";

  const compactLine = isFinished
    ? "Terminé"
    : `${periodName}. temps écoulé : ${pad2(clockMinutes)}:${pad2(seconds)}`;
  const kickoff = useMemo(
    () => formatMatchDateTime(match.startsAt),
    [match.startsAt],
  );

  const country = match.country ?? null;
  const title = country
    ? `Football . ${country}. ${match.league}`
    : `Football . ${match.league}`;

  return (
    <section
      className="relative px-2"
      style={{
        background: "#0aa9c9",
        paddingTop: "calc(env(safe-area-inset-top, 0px) + 6px)",
        paddingBottom: 26,
      }}
    >
      {/* Barre de titre, identique à l'app */}
      <div className="flex items-start pb-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Retour"
          className="grid h-[34px] w-[34px] shrink-0 place-items-start text-white active:scale-95"
        >
          <ArrowLeft className="h-[26px] w-[26px]" strokeWidth={2.2} />
        </button>

        <h1 className="flex-1 px-1.5 text-center text-[17px] font-medium leading-[21px] text-white">
          {title}
        </h1>

        <div className="flex h-[34px] items-center gap-3.5 text-white">
          {onOpenBetslip ? (
            <button
              type="button"
              onClick={onOpenBetslip}
              aria-label="Coupon de pari"
              className="active:opacity-65"
            >
              <Zap
                className="h-[22px] w-[22px]"
                strokeWidth={2.2}
                fill="currentColor"
              />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Plus d'options"
            aria-expanded={menuOpen}
            className="active:opacity-65"
          >
            <MoreVertical className="h-[22px] w-[22px]" strokeWidth={2.6} />
          </button>
        </div>
      </div>

      {/* Carte du match */}
      <div
        className="relative overflow-hidden rounded-2xl bg-[#0c1b22] pb-3.5 text-white"
        style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/match-hero-bg.jpg"
          alt=""
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(4,18,24,0.55), rgba(4,16,14,0.50) 55%, rgba(4,24,12,0.60))",
          }}
        />

        <div className="relative">
          {/* Barre Information / Statistiques */}
          <div
            className={cn(
              "m-[3px] flex h-[31px] rounded-2xl bg-[#0c1b22] p-px",
              hideTabs && "max-lg:hidden",
            )}
          >
            {(
              [
                { key: "info", label: "Information" },
                { key: "diffusion", label: "Statistiques" },
              ] as const
            ).map((item) => {
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onChangeTab(item.key)}
                  className={cn(
                    "flex-1 rounded-[15px] text-[13px] transition-colors",
                    active
                      ? "bg-white font-medium text-[#111] shadow-[0_1px_4px_rgba(0,0,0,0.35)] [text-shadow:none]"
                      : "text-white",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* Compétition : se replie au défilement */}
          <div
            style={{
              height: "calc((1 - var(--p, 0)) * 24px)",
              paddingTop: "calc((1 - var(--p, 0)) * 10px)",
              lineHeight: "14px",
              overflow: "hidden",
              textAlign: "center",
              fontSize: 12,
              color: "#aab3b8",
              whiteSpace: "nowrap",
              opacity: "calc(1 - var(--p, 0) * 1.8)",
            }}
          >
            {match.league}
          </div>

          {/* Ligne compacte : apparaît quand la carte est repliée */}
          <div
            style={{
              height: "calc(var(--p, 0) * 24px)",
              paddingTop: "calc(var(--p, 0) * 10px)",
              lineHeight: "14px",
              overflow: "hidden",
              textAlign: "center",
              fontSize: 12,
              color: "#aab3b8",
              opacity: "calc(var(--p, 0) * 2 - 1)",
              whiteSpace: "nowrap",
            }}
          >
            {hasScore ? compactLine : kickoff}
          </div>

          {/* Grille strictement symétrique : domicile | score central | extérieur */}
          <div className="mt-[10px] grid grid-cols-[1fr_auto_1fr] items-center gap-x-2">
            {/* Domicile : nom puis logo, collés vers le centre */}
            <div className="flex min-w-0 items-center justify-end gap-2">
              <span
                className="min-w-0 break-words text-right text-white line-clamp-2"
                style={teamNameStyle(match.homeTeam)}
              >
                {match.homeTeam}
              </span>
              <TeamLogo name={match.homeTeam} logo={match.homeLogo} />
            </div>

            {/* Score exactement centré sur l'axe de la carte */}
            <span
              className="shrink-0 text-center font-normal tabular-nums text-white"
              style={{
                minWidth: 70,
                fontSize: 27,
                letterSpacing: 3,
                textShadow: "0 2px 6px rgba(0,0,0,0.55)",
              }}
            >
              {hasScore
                ? `${match.homeScore ?? 0}:${match.awayScore ?? 0}`
                : "VS"}
            </span>

            {/* Extérieur : logo puis nom, collés vers le centre */}
            <div className="flex min-w-0 items-center justify-start gap-2">
              <TeamLogo name={match.awayTeam} logo={match.awayLogo} />
              <span
                className="min-w-0 break-words text-left text-white line-clamp-2"
                style={teamNameStyle(match.awayTeam)}
              >
                {match.awayTeam}
              </span>
            </div>
          </div>

          {/* Temps écoulé : se replie au défilement */}
          <div
            style={{
              // Match fini : même hauteur que le direct (80px) — pas de saut
              // de mise en page quand le match bascule sur « Terminé ».
              height: isFinished
                ? "calc((1 - var(--p, 0)) * 80px)"
                : dateLabel
                  ? "calc((1 - var(--p, 0)) * 102px)"
                  : "calc((1 - var(--p, 0)) * 80px)",
              overflow: "hidden",
              opacity: "calc(1 - var(--p, 0) * 1.5)",
              display: "flex",
              flexDirection: "column",
              // Terminé : collé sous le score (même axe central), le vide
              // restant descend vers le bas — hauteur conservée pour que la
              // bascule live → terminé ne fasse pas sauter la carte.
              justifyContent: "flex-start",
            }}
          >
            {!isFinished && (
              <div
                style={{
                  marginTop: 12,
                  fontSize: 12,
                  lineHeight: "14px",
                  textAlign: "center",
                  color: "#aab3b8",
                }}
              >
                {hasScore ? "temps écoulé :" : "Coup d'envoi :"}
              </div>
            )}

            {hasScore && !isFinished && (
              <div className="mt-[6px] flex items-center justify-center gap-[6px] text-[15px]">
                <b
                  className="grid place-items-center font-normal"
                  style={{
                    width: 26,
                    height: 19,
                    borderRadius: 6,
                    background: "linear-gradient(#1b1b1b, #000)",
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.1)",
                  }}
                >
                  {pad2(clockMinutes)}
                </b>
                <span>:</span>
                <b
                  className="grid place-items-center font-normal"
                  style={{
                    width: 26,
                    height: 19,
                    borderRadius: 6,
                    background: "linear-gradient(#1b1b1b, #000)",
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.1)",
                  }}
                >
                  {pad2(seconds)}
                </b>
              </div>
            )}

            <div
              style={{
                marginTop: 14,
                fontSize: isFinished ? 20 : 13,
                lineHeight: isFinished ? "24px" : "15px",
                fontWeight: isFinished ? 700 : 400,
                textAlign: "center",
                color: isFinished ? "#ffffff" : "#aab3b8",
                textShadow: isFinished
                  ? "0 2px 8px rgba(0,0,0,0.55)"
                  : undefined,
                letterSpacing: isFinished ? 1 : undefined,
              }}
            >
              {hasScore ? periodName : kickoff}
            </div>

            {dateLabel && !isFinished ? (
              <div
                style={{
                  marginTop: 6,
                  fontSize: 11,
                  lineHeight: "13px",
                  textAlign: "center",
                  color: "#aab3b8",
                }}
              >
                {dateLabel}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Menu d'options, identique à l'app */}
      {menuOpen ? (
        <>
          <div
            className="fixed inset-0 z-[79]"
            aria-hidden="true"
            onClick={() => setMenuOpen(false)}
          />
          <div className="absolute right-2 top-[calc(env(safe-area-inset-top,0px)+48px)] z-[80] w-[224px] overflow-hidden rounded-xl bg-white shadow-[0_10px_30px_rgba(17,24,39,0.25)]">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onRefresh?.();
              }}
              className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] text-[#111] active:bg-[#f4f5f7]"
            >
              <RefreshCw className="h-4 w-4" strokeWidth={2.2} />
              Actualiser les cotes
            </button>
            <div className="h-px bg-[#eef0f4]" />
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onShare?.();
              }}
              className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] text-[#111] active:bg-[#f4f5f7]"
            >
              <Share2 className="h-4 w-4" strokeWidth={2.2} />
              Partager ce match
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
