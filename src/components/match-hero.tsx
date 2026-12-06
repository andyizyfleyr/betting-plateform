"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Star } from "lucide-react";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { formatMatchDateTime } from "@/components/market-sheet";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";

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

/** Réduit la police des noms très longs : on ne coupe jamais un mot. */
function teamNameSize(name: string): string {
  const len = name.trim().length;
  if (len > 16) return "text-[13px]";
  if (len > 13) return "text-[14px]";
  return "text-[15px]";
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

const SHADOW = "[text-shadow:0_1px_3px_rgba(0,0,0,0.6)]";

/** Écusson 34 × 40 avec l'étoile « favori » en bas à droite. */
function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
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
        <div className="grid h-10 w-[34px] place-items-center rounded-[10px] bg-white/18 font-display text-[12px] font-bold text-white">
          {initials(name)}
        </div>
      )}
      <span className="absolute -bottom-2 -right-2.5 grid h-6 w-6 place-items-center rounded-full bg-[rgba(200,40,50,0.72)]">
        <Star className="h-3 w-3 fill-white text-white" strokeWidth={0} />
      </span>
    </div>
  );
}

export function MatchHero({
  match,
  events,
  tab,
  onChangeTab,
  onBack,
}: {
  match: ClientMatch;
  events: ClientMatchEvent[];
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

  return (
    <section className="relative -mx-2 overflow-hidden px-2 pb-11 pt-10">
      {/* Fond : stade illustré, pleine largeur et pleine hauteur de la section */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/match-hero-bg.jpg"
        alt=""
        aria-hidden="true"
        className="absolute inset-0 h-full w-full object-cover"
      />

      {/* Carte translucide */}
      <div
        className="relative rounded-3xl border border-white/10 p-3 shadow-[0_8px_24px_rgba(0,0,0,0.25)]"
        style={{
          background:
            "linear-gradient(180deg,rgba(8,14,22,0.34),rgba(6,16,14,0.40) 55%,rgba(4,20,10,0.48))",
        }}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Retour"
            className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-white/14 text-white transition-transform active:scale-95"
          >
            <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={2.4} />
          </button>

          <div className="flex h-[34px] flex-1 rounded-[14px] bg-black/50 p-0.5">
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
                  className={
                    "grid flex-1 place-items-center rounded-xl font-display text-[14px] transition-colors " +
                    (active
                      ? "bg-white font-medium text-[#111111] shadow-[0_1px_4px_rgba(0,0,0,0.35)]"
                      : "text-white " + SHADOW)
                  }
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <p
          className={
            "h-6 overflow-hidden pt-2.5 text-center font-display text-[12px] leading-[14px] text-[#aab3b8] " +
            SHADOW
          }
        >
          {match.league}
        </p>

        <div className="mt-2.5 flex items-center gap-2">
          <span
            className={
              "min-w-0 flex-1 break-words text-right font-display leading-[17px] text-white " +
              SHADOW +
              " " +
              teamNameSize(match.homeTeam)
            }
          >
            {match.homeTeam}
          </span>

          <TeamLogo name={match.homeTeam} logo={match.homeLogo} />

          <span
            className={
              "min-w-[70px] shrink-0 text-center font-display text-[27px] tracking-[3px] text-white " +
              SHADOW
            }
          >
            {hasScore
              ? `${match.homeScore ?? 0}:${match.awayScore ?? 0}`
              : "VS"}
          </span>

          <TeamLogo name={match.awayTeam} logo={match.awayLogo} />

          <span
            className={
              "min-w-0 flex-1 break-words text-left font-display leading-[17px] text-white " +
              SHADOW +
              " " +
              teamNameSize(match.awayTeam)
            }
          >
            {match.awayTeam}
          </span>
        </div>

        {hasScore ? (
          <div>
            <p
              className={
                "mt-3 text-center font-display text-[12px] leading-[14px] text-[#aab3b8] " +
                SHADOW
              }
            >
              temps écoulé :
            </p>
            <div className="mt-1.5 flex items-center justify-center gap-1.5">
              <span className="grid h-[19px] w-[26px] place-items-center rounded-md bg-[linear-gradient(#1b1b1b,#000)] font-display text-[15px] leading-none text-white tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                {pad2(gameMinute)}
              </span>
              <span className="font-display text-[15px] text-white">:</span>
              <span className="grid h-[19px] w-[26px] place-items-center rounded-md bg-[linear-gradient(#1b1b1b,#000)] font-display text-[15px] leading-none text-white tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
                {pad2(seconds)}
              </span>
            </div>
            <p
              className={
                "mt-3.5 text-center font-display text-[13px] leading-[15px] text-[#aab3b8] " +
                SHADOW
              }
            >
              {periodName}
            </p>
          </div>
        ) : (
          <p
            className={
              "mt-3.5 text-center font-display text-[13px] leading-[15px] text-[#aab3b8] " +
              SHADOW
            }
          >
            {formatMatchDateTime(match.startsAt)}
          </p>
        )}
      </div>

      {/* Points du carrousel, posés sur le fond sous la carte */}
      <div className="absolute inset-x-0 bottom-[22px] flex justify-center gap-2.5">
        {Array.from({ length: 7 }).map((_, i) => (
          <span
            key={i}
            className={
              "block h-0.5 w-[9px] rounded-full " +
              (i === 0 ? "bg-white" : "bg-white/40")
            }
          />
        ))}
      </div>
    </section>
  );
}
