"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Lock, Star } from "lucide-react";
import { TeamAvatar } from "@/components/team-avatar";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { formatMatchDateTime } from "@/components/market-sheet";
import { cn } from "@/lib/format";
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

/** Réduit légèrement la police des noms longs pour éviter toute coupure de mot. */
function teamNameSize(name: string): string {
  const len = name.trim().length;
  if (len > 14) return "text-[12.5px]";
  if (len > 11) return "text-[13.5px]";
  if (len > 8) return "text-[14.5px]";
  return "text-[15px]";
}

function TeamLogo({ name, logo }: { name: string; logo?: string | null }) {
  return (
    <div className="relative h-12 w-12 shrink-0">
      <TeamAvatar name={name} logo={logo} size="hero" />
      {/* Étoile « favori » décorative, comme sur la maquette */}
      <span className="absolute -bottom-1 -right-1.5 grid h-7 w-7 place-items-center rounded-full border-2 border-[#0a0c10]/90 bg-betclic-red">
        <Star className="h-3.5 w-3.5 fill-white text-white" strokeWidth={0} />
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
  const suspended = Boolean(match.suspended);
  const clock = useLiveMatchClockSnapshot(match, match.minute);

  const gameMinute = Math.max(
    0,
    Math.min(120, Number.isFinite(clock.gameMinute) ? clock.gameMinute : 0)
  );
  const seconds = useElapsedSeconds(gameMinute, isLive && !clock.isHalfTime);

  const halves = useMemo(() => computeHalfScores(events), [events]);
  const hasScore = isLive || isFinished;
  const isSecondHalf = isLive && !clock.isHalfTime && gameMinute > 45;

  const periodName = isFinished
    ? "Terminé"
    : isLive
      ? clock.isHalfTime
        ? "Mi-temps"
        : gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps"
      : formatMatchDateTime(match.startsAt);

  const periodLine =
    isSecondHalf && halves.total > 0
      ? `${periodName}, (${halves.first[0]}-${halves.first[1]}, ${halves.second[0]}-${halves.second[1]})`
      : periodName;

  return (
    <section className="relative -mx-2 mt-[5px] overflow-hidden rounded-b-3xl pb-1.5">
      {/* COUCHE 1 — photo du stade, derrière la carte ET les points */}
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/stadium-bg.jpg"
          alt=""
          className="absolute bottom-0 left-0 w-full object-cover"
          style={{ height: "150%" }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#040a0e]/55 via-[#040c0a]/25 to-[#041a0e]/35" />
      </div>

      {/* COUCHE 2 — carte translucide : le stade reste visible au travers */}
      <div className="relative z-10 mx-3 mt-3 rounded-3xl shadow-[0_8px_18px_rgba(0,0,0,0.32)]">
        <div className="relative overflow-hidden rounded-3xl border border-white/8 bg-gradient-to-b from-black/40 to-black/58 p-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Retour"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/16 text-white transition-transform active:scale-95"
          >
            <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={2.4} />
          </button>

          <div className="flex flex-1 items-center gap-1 rounded-[14px] bg-white/10 p-0.5">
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
                    "h-10 flex-1 rounded-xl text-center font-display text-[15px] font-bold transition-colors",
                    active
                      ? "bg-white text-[#0b0d12]"
                      : "text-white/88 hover:text-white"
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <p className="mt-2 text-center font-display text-[13px] font-medium leading-4 text-white/62">
          {match.league}
        </p>

        <div className="mt-2 flex items-center gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 break-words text-right font-display font-semibold leading-tight text-white",
              teamNameSize(match.homeTeam)
            )}
          >
            {match.homeTeam}
          </span>

          <TeamLogo name={match.homeTeam} logo={match.homeLogo} />

          <div className="grid min-w-[62px] place-items-center">
            {hasScore ? (
              <div className="flex items-center font-display font-bold tabular-nums text-white">
                <span className="text-[30px] leading-[32px]">
                  {match.homeScore ?? 0}
                </span>
                <span className="mx-1 text-[24px] leading-[30px] text-white/90">
                  :
                </span>
                <span className="text-[30px] leading-[32px]">
                  {match.awayScore ?? 0}
                </span>
              </div>
            ) : (
              <span className="font-display text-[20px] font-extrabold text-white/90">
                VS
              </span>
            )}
          </div>

          <TeamLogo name={match.awayTeam} logo={match.awayLogo} />

          <span
            className={cn(
              "min-w-0 flex-1 break-words text-left font-display font-semibold leading-tight text-white",
              teamNameSize(match.awayTeam)
            )}
          >
            {match.awayTeam}
          </span>
        </div>

        {hasScore && (
          <>
            <p className="mt-2 text-center font-display text-[13px] font-medium leading-4 text-white/62">
              temps écoulé :
            </p>
            <div className="mt-1 flex items-center justify-center gap-1">
              {suspended && (
                <span className="grid h-5 w-5 place-items-center rounded-lg bg-amber-500/35">
                  <Lock className="h-3 w-3 text-white" strokeWidth={2.6} />
                </span>
              )}
              <span className="min-w-[30px] rounded-md bg-black/85 px-1 py-0 text-center font-display text-[18px] font-bold leading-[22px] tabular-nums text-white">
                {pad2(gameMinute)}
              </span>
              <span className="mx-0.5 font-display text-[13px] font-bold text-white/85">
                :
              </span>
              <span className="min-w-[30px] rounded-md bg-black/85 px-1 py-0 text-center font-display text-[18px] font-bold leading-[22px] tabular-nums text-white">
                {pad2(seconds)}
              </span>
            </div>
          </>
        )}

        <p className="mt-2 text-center font-display text-[14px] font-medium leading-[17px] text-white/70">
          {periodLine}
        </p>
        </div>
      </div>

      {/* COUCHE 3 — points du carrousel, sur la photo sous la carte */}
      <div className="relative z-10 mt-2.5 flex items-center justify-center gap-1.5">
        {Array.from({ length: 7 }).map((_, i) => (
          <span
            key={i}
            className={cn(
              "block h-[3px] w-5 rounded-full",
              i === 0 ? "bg-white" : "bg-white/32"
            )}
          />
        ))}
      </div>
    </section>
  );
}
