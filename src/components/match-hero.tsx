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
import { ArrowLeft, Star } from "lucide-react";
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

/** Compteur « minute : seconde » vivant, calé sur la minute du flux live. */
function useElapsedSeconds(gameMinute: number, running: boolean): number {
  const [tick, setTick] = useState({ minute: gameMinute, seconds: 0 });
  const startRef = useRef(0);

  useEffect(() => {
    if (!running) return;
    startRef.current = Date.now();
    const id = window.setInterval(() => {
      const seconds = Math.min(
        59,
        Math.floor((Date.now() - startRef.current) / 1_000)
      );
      setTick((prev) =>
        prev.minute === gameMinute && prev.seconds === seconds
          ? prev
          : { minute: gameMinute, seconds }
      );
    }, 1_000);
    return () => window.clearInterval(id);
  }, [running, gameMinute]);

  if (!running) return 0;
  return tick.minute === gameMinute ? tick.seconds : 0;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/**
 * Bloc collant du haut de la fiche match : il reste fixé en haut de l'écran,
 * se replie au défilement (variable CSS `--p`) puis laisse passer la liste.
 * Portage direct du prototype `Pulse Bet – page match.html`.
 */
const emptySubscribe = () => () => undefined;

export function MatchStickyHeader({ children }: { children: ReactNode }) {
  // Rendu uniquement côté client : le bloc est monté dans <body> (portal) pour
  // rester « fixed » quel que soit le conteneur de page.
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const host = isClient && typeof document !== "undefined" ? document.body : null;
  const stickRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const rangeRef = useRef(100);
  const rafRef = useRef(0);

  useEffect(() => {
    const stick = stickRef.current;
    const spacer = spacerRef.current;
    if (!stick || !spacer) return;

    const upd = () => {
      const p = Math.min(
        1,
        Math.max(0, (window.scrollY || 0) / rangeRef.current)
      );
      stick.style.setProperty("--p", p.toFixed(4));
    };

    const meas = () => {
      lastMeasure = Date.now();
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

    let lastMeasure = 0;
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const now = Date.now();
            if (now - lastMeasure < 250) return;
            lastMeasure = now;
            meas();
          })
        : null;
    observer?.observe(stick);

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", meas);
    meas();
    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(meas).catch(() => undefined);
    }

    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", meas);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [host]);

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
            host
          )
        : null}
    </>
  );
}

/** Barre de filtres (`.panel` du prototype) : feuille blanche sur le stade. */
export function MatchFilterPanel({
  items,
  activeKey,
  onSelect,
}: {
  items: Array<{ key: string; label: string }>;
  activeKey: string;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="relative z-10 -mt-5 flex items-center gap-[8px] overflow-x-auto rounded-t-[24px] bg-white px-2 pb-3 pt-2 shadow-[0_-4px_14px_rgba(0,0,0,0.12)] no-scrollbar">
      {items.map((item) => {
        const active = item.key === activeKey;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelect(item.key)}
            className={cn(
              "flex h-[33px] shrink-0 items-center justify-center rounded-[17px] px-[13px] text-[13px] transition-colors",
              active
                ? "bg-[#d92d3a] text-white"
                : "bg-white text-[#111111] shadow-[0_1px_5px_rgba(0,0,0,0.18)]"
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/** Écusson 34 × 40 avec l'étoile « favori » en bas à droite. */
function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <div className="relative h-10 w-[34px] shrink-0">
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logo}
          alt=""
          className="h-10 w-[34px] object-contain [filter:drop-shadow(0_2px_3px_rgba(0,0,0,0.5))]"
        />
      ) : (
        <div className="grid h-10 w-[34px] place-items-center rounded-[10px] bg-white/20 text-[12px] font-bold text-white">
          {initials}
        </div>
      )}
      <span
        className="absolute grid h-6 w-6 place-items-center rounded-full bg-[rgba(200,40,50,0.72)]"
        style={{
          right: -10,
          bottom: -8,
          opacity: "calc(1 - var(--p, 0) * 2.5)",
        }}
      >
        <Star className="h-3 w-3 fill-white text-white" strokeWidth={0} />
      </span>
    </div>
  );
}

/** Réduit la police des noms très longs : on ne coupe jamais un mot. */
function teamNameStyle(name: string): { fontSize: number; lineHeight: string } {
  const len = name.trim().length;
  const size = len > 16 ? 13 : len > 13 ? 14 : 15;
  return { fontSize: size, lineHeight: "1.15" };
}

export function MatchHero({
  match,
  tab,
  onChangeTab,
  onBack,
}: {
  match: ClientMatch;
  tab: MatchHeroTab;
  onChangeTab: (next: MatchHeroTab) => void;
  onBack: () => void;
}) {
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const clock = useLiveMatchClockSnapshot(match, match.minute);

  const gameMinute = Math.max(
    0,
    Math.min(120, Number.isFinite(clock.gameMinute) ? clock.gameMinute : 0)
  );
  const seconds = useElapsedSeconds(gameMinute, isLive && !clock.isHalfTime);

  const hasScore = isLive || isFinished;

  const periodName = isFinished
    ? "Terminé"
    : clock.isHalfTime
      ? "Mi-temps"
      : gameMinute > 45
        ? "2ème mi-temps"
        : "1ère mi-temps";

  const compactLine = `${periodName}. temps écoulé : ${pad2(gameMinute)}:${pad2(seconds)}`;
  const kickoff = useMemo(
    () => formatMatchDateTime(match.startsAt),
    [match.startsAt]
  );

  return (
    <section
      className="relative overflow-hidden px-2"
      style={{
        paddingTop:
          "calc(env(safe-area-inset-top, 0px) + 40px - var(--p, 0) * 28px)",
        paddingBottom: "calc(44px - var(--p, 0) * 14px)",
      }}
    >
      {/* Fond : stade, plein cadre, avec léger glissement au défilement */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/match-hero-bg.jpg"
        alt=""
        aria-hidden="true"
        className="absolute left-0 top-0 block w-full object-cover"
        style={{
          height: "var(--hf, 340px)",
          transform: "translateY(calc(var(--p, 0) * var(--r, 100) * -0.4px))",
          willChange: "transform",
        }}
      />

      {/* Carte translucide */}
      <div
        className="relative rounded-[24px] p-3 text-white"
        style={{
          background:
            "linear-gradient(180deg, rgba(8,14,22,0.34), rgba(6,16,14,0.40) 55%, rgba(4,20,10,0.48))",
          border: "1px solid rgba(255,255,255,0.1)",
          boxShadow:
            "0 8px 24px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.1)",
          textShadow: "0 1px 3px rgba(0,0,0,0.6)",
        }}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Retour"
            className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-white/14 transition-transform active:scale-95"
          >
            <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={2.4} />
          </button>

          <div className="flex h-[34px] flex-1 rounded-[14px] bg-black/50 p-0.5 shadow-[inset_0_1px_3px_rgba(0,0,0,0.5)]">
            {(
              [
                { key: "info", label: "Information" },
                { key: "diffusion", label: "Diffusion" },
              ] as const
            ).map((item) => {
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onChangeTab(item.key)}
                  className={cn(
                    "grid flex-1 place-items-center rounded-[12px] text-[14px] transition-colors",
                    active
                      ? "bg-white font-medium text-[#111] shadow-[0_1px_4px_rgba(0,0,0,0.35)] [text-shadow:none]"
                      : "text-white"
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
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

        <div className="mt-[10px] flex items-center gap-2">
          <span
            className="min-w-0 flex-1 break-words text-right text-white"
            style={teamNameStyle(match.homeTeam)}
          >
            {match.homeTeam}
          </span>

          <TeamLogo name={match.homeTeam} logo={match.homeLogo} />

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

          <TeamLogo name={match.awayTeam} logo={match.awayLogo} />

          <span
            className="min-w-0 flex-1 break-words text-left text-white"
            style={teamNameStyle(match.awayTeam)}
          >
            {match.awayTeam}
          </span>
        </div>

        {/* Temps écoulé : se replie au défilement */}
        <div
          style={{
            height: "calc((1 - var(--p, 0)) * 80px)",
            overflow: "hidden",
            opacity: "calc(1 - var(--p, 0) * 1.5)",
          }}
        >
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

          {hasScore && (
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
                {pad2(gameMinute)}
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
              fontSize: 13,
              lineHeight: "15px",
              textAlign: "center",
              color: "#aab3b8",
            }}
          >
            {hasScore ? periodName : kickoff}
          </div>
        </div>
      </div>

      {/* Points du carrousel, sur le fond sous la carte */}
      <div
        className="absolute inset-x-0 bottom-[22px] flex justify-center gap-[10px]"
        style={{ opacity: "calc(1 - var(--p, 0) * 3)" }}
      >
        {Array.from({ length: 7 }).map((_, i) => (
          <i
            key={i}
            className={cn(
              "block h-0.5 w-[9px] rounded-full",
              i === 0 ? "bg-white" : "bg-white/40"
            )}
          />
        ))}
      </div>
    </section>
  );
}
