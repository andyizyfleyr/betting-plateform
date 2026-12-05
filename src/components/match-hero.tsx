"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Lock } from "lucide-react";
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
    const id = setInterval(() => {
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
    return () => clearInterval(id);
  }, [running, gameMinute]);

  if (!running) return 0;
  return tick.minute === gameMinute ? tick.seconds : 0;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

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

  const periodName = isFinished
    ? "Terminé"
    : isLive
      ? clock.isHalfTime
        ? "Mi-temps"
        : gameMinute > 45
          ? "2ème mi-temps"
          : "1ère mi-temps"
      : "À venir";

  const periodLine = hasScore
    ? halves.total > 0
      ? `${periodName} (${halves.first[0]}-${halves.first[1]}, ${halves.second[0]}-${halves.second[1]})`
      : periodName
    : formatMatchDateTime(match.startsAt);

  return (
    <section className="relative min-h-[214px] overflow-hidden rounded-2xl bg-[#0a1a12] pb-3.5 lg:min-h-[240px] lg:rounded-3xl">
      {/* Photo du stade en arrière-plan */}
      {/* Photo ancrée en bas : on voit les tribunes puis la pelouse, jamais le toit */}
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/stadium-bg.jpg"
          alt=""
          className="absolute bottom-0 left-0 w-full object-cover"
          style={{ height: "195%" }}
        />
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-[#030a10]/92 via-[#051612]/42 to-[#062e18]/18" />

      <div className="relative z-10 flex items-center gap-2 px-2.5 pt-2.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Retour"
          className="grid h-8.5 w-8.5 shrink-0 place-items-center rounded-full bg-white/15 text-white backdrop-blur-sm transition-transform active:scale-95"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={2.4} />
        </button>

        <div className="flex flex-1 items-center gap-1 rounded-2xl bg-[#040a0e]/72 p-[3px] backdrop-blur-sm">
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
                  "flex-1 rounded-xl py-1.5 text-center font-display text-[12px] transition-colors",
                  active
                    ? "bg-white font-bold text-[#111827]"
                    : "font-semibold text-white/80 hover:text-white"
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="relative z-10 px-3.5 pt-3">
        <p className="text-center font-display text-[11.5px] font-medium text-white/75 [text-shadow:0_1px_6px_rgba(0,0,0,0.5)]">
          {match.league}
        </p>

        <div className="mt-4 flex items-center gap-2">
          <div className="flex flex-1 items-center justify-end gap-2">
            <span className="max-w-[104px] shrink text-right font-display text-[15px] font-bold leading-tight text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.5)]">
              {match.homeTeam}
            </span>
            <TeamAvatar name={match.homeTeam} logo={match.homeLogo} size="md" />
          </div>

          <div className="flex flex-col items-center px-1">
            {hasScore ? (
              <div className="flex items-center font-display font-extrabold tabular-nums text-white">
                <span className="text-[30px] leading-none">
                  {match.homeScore ?? 0}
                </span>
                <span className="mx-2 text-[26px] leading-none text-white/90">
                  :
                </span>
                <span className="text-[30px] leading-none">
                  {match.awayScore ?? 0}
                </span>
              </div>
            ) : (
              <span className="font-display text-[20px] font-extrabold text-white/90">
                VS
              </span>
            )}
          </div>

          <div className="flex flex-1 items-center gap-2">
            <TeamAvatar name={match.awayTeam} logo={match.awayLogo} size="md" />
            <span className="max-w-[104px] shrink font-display text-[15px] font-bold leading-tight text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.5)]">
              {match.awayTeam}
            </span>
          </div>
        </div>

        {hasScore && (
          <>
            <p className="mt-4 text-center font-display text-[11px] font-medium text-white/60">
              temps écoulé :
            </p>
            <div className="mt-1 flex items-center justify-center gap-1.5">
              {suspended && (
                <span className="grid h-6 w-6 place-items-center rounded-lg bg-amber-500/30">
                  <Lock className="h-3 w-3 text-white" strokeWidth={2.6} />
                </span>
              )}
              <span className="min-w-[46px] rounded-lg bg-[#04060a]/90 px-2 py-1 text-center font-display text-[16px] font-bold tabular-nums text-white">
                {pad2(gameMinute)}
              </span>
              <span className="font-display text-[14px] font-bold text-white/85">
                :
              </span>
              <span className="min-w-[46px] rounded-lg bg-[#04060a]/90 px-2 py-1 text-center font-display text-[16px] font-bold tabular-nums text-white">
                {pad2(seconds)}
              </span>
            </div>
          </>
        )}

        <p
          className={cn(
            "text-center font-display text-[11.5px] font-medium text-white/88",
            hasScore ? "mt-3.5" : "mt-4 text-white/78"
          )}
        >
          {periodLine}
        </p>

        <div className="mt-4 flex items-center justify-center gap-[5px]">
          {Array.from({ length: 8 }).map((_, i) => (
            <span
              key={i}
              className={cn(
                "block h-1 rounded-full",
                i === 0 ? "w-3.5 bg-white" : "w-[7px] bg-white/32"
              )}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
