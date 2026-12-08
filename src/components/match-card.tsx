"use client";

import { memo, useState } from "react";
import { BarChart3, ChevronRight, Lock, Radio } from "lucide-react";
import type { ClientMatch, ClientMatchEvent } from "@/lib/api";
import { rememberSingleMatch } from "@/lib/client-entity-cache";
import { useLongPressOdds } from "@/lib/use-long-press-odds";
import { CardOverlayLink } from "./card-overlay-link";
import type { ComboSelection } from "./combo-slip";
import {
  OddsTrendCorner,
  oddsTrendTextClass,
  useOddsTrend,
} from "./odds-trend-corner";
import { useApp } from "./providers";
import { TeamAvatar } from "./team-avatar";
import { SportIcon } from "./sport-icon";
import { KickoffCountdown } from "./kickoff-countdown";
import { useLiveMatchClock } from "./live-match-clock";
import { LiveMatchTracker } from "./live-match-tracker";
import type { LiveClockSource } from "@/lib/live-clock";
import { hasAnyRealStats, RealMatchStatsCard } from "./real-match-stats-card";
import { formatGoalSummaryStrings } from "@/lib/match-events";
import { cn, formatKickoff, formatOdds } from "@/lib/format";

export function LiveStatusBadge({
  minute,
  suspended,
  match,
}: {
  minute: string | null;
  suspended?: boolean;
  match?: LiveClockSource | null;
}) {
  const clockLabel = useLiveMatchClock(match, minute, "badge");
  const isHalfTime =
    clockLabel === "Mi-temps" || clockLabel === "MT" || clockLabel === "HT";

  if (suspended) {
    // Marché suspendu : le cadenas **et** un mot, pour que la carte grisée s'explique toute seule.
    return (
      <span
        role="img"
        aria-label="Marché suspendu"
        title="Marché suspendu"
        className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-[2.5px] font-display text-[9.5px] font-medium text-amber-700"
      >
        <Lock className="h-2.5 w-2.5" strokeWidth={2.4} />
        Suspendu
      </span>
    );
  }

  if (isHalfTime) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-[2.5px] font-display text-[9.5px] font-medium text-amber-700">
        Mi-temps
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-betclic-red/15 px-2.5 py-0.5 font-display text-[10px] font-semibold tabular-nums text-betclic-red-deep">
      <span className="live-dot h-1.5 w-1.5 rounded-full bg-betclic-red shadow-[0_0_6px_rgba(225,0,20,0.85)]" />
      {clockLabel || "LIVE"}
    </span>
  );
}

export function formatGoalSummary(
  events?: ClientMatchEvent[],
  homeScore?: number | null,
  awayScore?: number | null,
): {
  homeGoals: string[];
  awayGoals: string[];
} {
  return formatGoalSummaryStrings(events, homeScore, awayScore);
}

function MatchCardInner({
  match,
  nextUp,
  className,
}: {
  match: ClientMatch;
  index?: number;
  nextUp?: boolean;
  className?: string;
}) {
  const [showTracker, setShowTracker] = useState(false);
  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const isReal = match.source === "manual";
  const realStatsAvailable = isReal && hasAnyRealStats(match.realStats);
  const marketCount = match.marketCount ?? match.markets?.length ?? 0;
  const detailHref = isFinished
    ? `/resultats/${match.id}`
    : `/matchs/${match.id}`;

  return (
    <article
      className={cn(
        "relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white px-3 py-3 shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] transition-shadow hover:shadow-[0_2px_4px_rgba(17,24,39,0.06),0_16px_32px_-10px_rgba(17,24,39,0.16)] active:bg-[#f7f8fa] lg:p-3",
        !isFinished && "max-lg:min-h-[156px]",
        className,
      )}
    >
      <CardOverlayLink
        href={detailHref}
        label={`${match.homeTeam} – ${match.awayTeam}`}
        onBeforeNavigate={() => rememberSingleMatch(match)}
      />

      {/* En-tête : ligue + statut (compact sur mobile, sans bouton Stats mobile) */}
      <div className="pointer-events-none relative z-[1] flex items-center justify-between gap-2 text-[10.5px]">
        <div className="flex min-w-0 items-center gap-1.5 text-mist">
          {isReal && (
            <span className="hidden shrink-0 rounded-md bg-emerald-600/12 px-1.5 py-0.5 font-display text-[9.5px] font-medium uppercase tracking-wide text-emerald-700 lg:inline-block">
              Réel
            </span>
          )}
          <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[7px] bg-betclic-red/8 lg:h-[19px] lg:w-[19px]">
            <SportIcon
              sport={match.sport}
              className="h-[13px] w-[13px] text-betclic-red lg:h-3 lg:w-3"
            />
          </span>
          <span className="truncate text-[11px] font-semibold text-outer-space">
            {match.league}
          </span>
          {match.source === "virtual" && (
            <span className="shrink-0 rounded-[5px] bg-emerald-600/15 px-1.5 py-0.5 text-[9px] font-semibold text-win">
              FIFA
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isLive ? (
            <>
              {isReal ? (
                realStatsAvailable && (
                  <button
                    type="button"
                    onClick={() => setShowTracker((s) => !s)}
                    className={cn(
                      "pointer-events-auto relative z-10 hidden items-center gap-1 rounded-full px-2 py-0.5 font-display text-[9.5px] font-medium transition-colors lg:inline-flex",
                      showTracker
                        ? "bg-emerald-700 text-white"
                        : "bg-elev text-mist",
                    )}
                  >
                    <BarChart3 className="h-2.5 w-2.5" strokeWidth={2.4} />
                    Stats
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => setShowTracker((s) => !s)}
                  className={cn(
                    "pointer-events-auto relative z-10 hidden items-center gap-1 rounded-full px-2 py-0.5 font-display text-[9.5px] font-medium transition-colors lg:inline-flex",
                    showTracker
                      ? "bg-emerald-700 text-white"
                      : "bg-elev text-mist",
                  )}
                >
                  <Radio className="h-2.5 w-2.5" strokeWidth={2.4} />
                  2D
                </button>
              )}
              <LiveStatusBadge
                match={match}
                minute={match.minute}
                suspended={match.suspended}
              />
            </>
          ) : isFinished ? (
            <span className="inline-flex items-center gap-0.5 rounded-md bg-white/70 px-2 py-[2.5px] font-display text-[9.5px] font-semibold text-dim ring-1 ring-edge">
              Terminé
              <ChevronRight className="h-3 w-3" strokeWidth={2.3} />
            </span>
          ) : isReal && match.postponed ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-[2.5px] font-display text-[9.5px] font-semibold text-amber-700">
              <Lock className="h-2.5 w-2.5" strokeWidth={2.4} />
              Reporté
            </span>
          ) : isReal && match.kickoffReached ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-[2.5px] font-display text-[9.5px] font-semibold text-amber-700">
              <Lock className="h-2.5 w-2.5" strokeWidth={2.4} />
              Coup d&apos;envoi atteint
            </span>
          ) : isReal ? (
            <span className="rounded-full bg-ink px-2 py-[2.5px] font-display text-[10px] font-semibold text-white">
              {formatKickoff(match.startsAt)}
            </span>
          ) : (
            <>
              {nextUp && (
                <span className="rounded-full bg-ink/8 px-2 py-[2.5px] font-display text-[9.5px] font-semibold text-ink">
                  Suivant
                </span>
              )}
              <KickoffCountdown startsAt={match.startsAt} />
            </>
          )}
        </div>
      </div>

      {/* Équipes & scores aérés */}
      <div className="pointer-events-none relative z-[1] mt-[9px] flex flex-col gap-1.5 lg:mt-2.5">
        <TeamRow
          name={match.homeTeam}
          logo={match.homeLogo}
          score={match.homeScore}
          redCards={match.redHome ?? 0}
          winner={isFinished && (match.homeScore ?? 0) > (match.awayScore ?? 0)}
          isLive={isLive}
        />
        <TeamRow
          name={match.awayTeam}
          logo={match.awayLogo}
          score={match.awayScore}
          redCards={match.redAway ?? 0}
          winner={isFinished && (match.awayScore ?? 0) > (match.homeScore ?? 0)}
          isLive={isLive}
        />
      </div>

      {/* Tracker 2D virtuel ou statistiques officielles (desktop uniquement) */}
      {!isReal && isLive && showTracker && (
        <div className="pointer-events-auto relative z-10 hidden lg:block">
          <LiveMatchTracker match={match} className="mt-2.5" />
        </div>
      )}
      {isReal && isLive && showTracker && realStatsAvailable && (
        <div className="pointer-events-auto relative z-10 hidden lg:block">
          <RealMatchStatsCard
            stats={match.realStats}
            homeTeam={match.homeTeam}
            awayTeam={match.awayTeam}
            homeLogo={match.homeLogo}
            awayLogo={match.awayLogo}
            htHomeScore={match.htHomeScore}
            htAwayScore={match.htAwayScore}
            compact
            className="mt-2.5"
          />
        </div>
      )}

      {/* Cotes 1x2 (V1 / X / V2) + accès aux marchés sur desktop */}
      {!isFinished && (
        <div className="pointer-events-none relative z-[1] mt-auto pt-[9px] lg:pt-3">
          <ResultOdds match={match} />
          {marketCount > 1 && (
            <div className="mt-2 hidden items-center justify-between gap-2 border-t border-edge/60 pt-1.5 text-[10px] lg:flex">
              <span className="truncate text-dim">
                Cotes du book · tous les marchés
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5 font-display font-medium text-ink">
                <ChevronRight
                  className="h-3.5 w-3.5 text-betclic-red"
                  strokeWidth={2.4}
                />
              </span>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function areMatchCardPropsEqual(
  prev: {
    match: ClientMatch;
    index?: number;
    nextUp?: boolean;
    className?: string;
  },
  next: {
    match: ClientMatch;
    index?: number;
    nextUp?: boolean;
    className?: string;
  },
): boolean {
  if (prev.nextUp !== next.nextUp || prev.className !== next.className)
    return false;
  const a = prev.match;
  const b = next.match;
  if (a === b) return true;
  const aResultCount =
    a.markets?.find((g) => g.key === "result" || g.key === "1x2")?.outcomes
      .length ?? -1;
  const bResultCount =
    b.markets?.find((g) => g.key === "result" || g.key === "1x2")?.outcomes
      .length ?? -1;
  const aLastEv =
    a.events && a.events.length > 0 ? a.events[a.events.length - 1] : null;
  const bLastEv =
    b.events && b.events.length > 0 ? b.events[b.events.length - 1] : null;
  return (
    a.id === b.id &&
    a.status === b.status &&
    a.minute === b.minute &&
    a.homeScore === b.homeScore &&
    a.awayScore === b.awayScore &&
    a.oddsHome === b.oddsHome &&
    a.oddsDraw === b.oddsDraw &&
    a.oddsAway === b.oddsAway &&
    a.suspended === b.suspended &&
    a.kickoffReached === b.kickoffReached &&
    a.postponed === b.postponed &&
    a.startsAt === b.startsAt &&
    a.redHome === b.redHome &&
    a.redAway === b.redAway &&
    a.homeTeam === b.homeTeam &&
    a.awayTeam === b.awayTeam &&
    a.homeLogo === b.homeLogo &&
    a.awayLogo === b.awayLogo &&
    aResultCount === bResultCount &&
    a.clockAnchor?.anchorSeconds === b.clockAnchor?.anchorSeconds &&
    a.clockAnchor?.syncedAtMs === b.clockAnchor?.syncedAtMs &&
    a.clockAnchor?.phase === b.clockAnchor?.phase &&
    (a.marketCount ?? a.markets?.length ?? 0) ===
      (b.marketCount ?? b.markets?.length ?? 0) &&
    (a.markets?.length ?? 0) === (b.markets?.length ?? 0) &&
    (a.events?.length ?? 0) === (b.events?.length ?? 0) &&
    aLastEv?.minute === bLastEv?.minute &&
    aLastEv?.type === bLastEv?.type &&
    aLastEv?.player === bLastEv?.player &&
    Boolean(a.telemetry) === Boolean(b.telemetry) &&
    a.realStats?.updatedAt === b.realStats?.updatedAt
  );
}

export const MatchCard = memo(MatchCardInner, areMatchCardPropsEqual);

const TeamRow = memo(function TeamRow({
  name,
  logo,
  score,
  redCards,
  winner,
  isLive,
}: {
  name: string;
  logo?: string | null;
  score: number | null;
  redCards: number;
  winner: boolean;
  isLive: boolean;
}) {
  const isFinished = score != null && !isLive;
  return (
    <div className="flex items-center gap-2">
      <TeamAvatar name={name} logo={logo} size="sm" className="lg:h-7 lg:w-7" />
      <span
        className={cn(
          "truncate font-display text-[11.5px] font-semibold leading-4",
          isFinished && !winner ? "text-mist" : "text-ink",
        )}
      >
        {name}
      </span>

      {redCards > 0 && (
        <span
          className="inline-flex shrink-0 items-center gap-0.5"
          title={`${redCards} carton${redCards > 1 ? "s" : ""} rouge${redCards > 1 ? "s" : ""}`}
        >
          {Array.from({ length: redCards }).map((_, i) => (
            <span
              key={i}
              className="inline-block h-3 w-2 rounded-[2px] bg-betclic-red shadow-xs"
            />
          ))}
        </span>
      )}

      {score != null && (
        <span
          className={cn(
            "ml-auto min-w-[22px] rounded-[7px] px-[5px] py-[1.5px] text-center font-display text-[11.5px] font-semibold leading-[14px] tabular-nums",
            isLive
              ? "bg-betclic-red/12 text-betclic-red-deep"
              : isFinished && winner
                ? "bg-ink text-white"
                : "text-mist",
          )}
        >
          {score}
        </span>
      )}
    </div>
  );
});

export function ResultOdds({ match }: { match: ClientMatch }) {
  const { openBet, target, isInCombo, comboQuickMode, toggleComboLeg, toast } =
    useApp();
  const comboUid = `sport-${match.id}`;

  // Si en fin de match une issue 1x2 est déjà fermée dans markets, on reflète exactement les issues ouvertes
  const resGroup = match.markets?.find((g) => g.key === "result");
  const openKeys = resGroup
    ? new Set(resGroup.outcomes.map((o) => o.key))
    : match.status === "live" && Array.isArray(match.markets)
      ? new Set<string>()
      : null;

  const cells: {
    key: string;
    tag: string;
    odds: number;
    label: string;
    closed: boolean;
  }[] = [
    {
      key: "home",
      tag: "V1",
      odds: match.oddsHome,
      label: `V1 (${match.homeTeam})`,
      closed: openKeys ? !openKeys.has("home") : false,
    },
    ...(match.oddsDraw != null
      ? [
          {
            key: "draw",
            tag: "X",
            odds: match.oddsDraw,
            label: "X (Match nul)",
            closed: openKeys ? !openKeys.has("draw") : false,
          },
        ]
      : []),
    {
      key: "away",
      tag: "V2",
      odds: match.oddsAway,
      label: `V2 (${match.awayTeam})`,
      closed: openKeys ? !openKeys.has("away") : false,
    },
  ];

  return (
    <div
      className={cn(
        "pointer-events-auto relative z-10 grid gap-[5px]",
        cells.length === 3 ? "grid-cols-3" : "grid-cols-2",
      )}
    >
      {cells.map((c) => {
        const isSelected =
          target?.match.id === match.id &&
          target?.market === "result" &&
          target?.selection === c.key;
        const inCombo = isInCombo(comboUid, "result", c.key);
        const locked = match.suspended || c.closed;

        const comboSel: ComboSelection = {
          uid: comboUid,
          kind: "sport",
          matchId: match.id,
          matchSource: match.source,
          title: `${match.homeTeam} – ${match.awayTeam}`,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          homeLogo: match.homeLogo,
          awayLogo: match.awayLogo,
          league: match.league,
          market: "result",
          selection: c.key,
          selectionLabel: c.label,
          odds: c.odds,
          startsAt: match.startsAt,
          isLive: match.status === "live",
        };

        return (
          <OddsCell
            key={c.key}
            tag={c.tag}
            odds={c.odds}
            suspended={locked}
            selected={isSelected}
            inCombo={inCombo}
            comboSelection={comboSel}
            onPick={() => {
              if (comboQuickMode) {
                const res = toggleComboLeg(comboSel);
                if (res === "full") {
                  toast({ kind: "error", title: "Betslip complet" });
                } else if (res === "source_conflict") {
                  toast({
                    kind: "error",
                    title: "Mélange interdit",
                    description:
                      "Impossible de mélanger match réel et match virtuel.",
                  });
                }
                return;
              }
              openBet({
                match,
                selection: c.key,
                odds: c.odds,
                label: c.label,
                market: "result",
                marketLabel: "1x2",
              });
            }}
          />
        );
      })}
    </div>
  );
}

function OddsCell({
  tag,
  odds,
  suspended,
  selected,
  inCombo,
  comboSelection,
  onPick,
}: {
  tag: string;
  odds: number;
  suspended: boolean;
  selected?: boolean;
  inCombo?: boolean;
  comboSelection: ComboSelection;
  onPick: () => void;
}) {
  const { oddsFormat } = useApp();
  const trend = useOddsTrend(odds);
  const active = selected || inCombo;
  const { pressing, handlers, style } = useLongPressOdds({
    disabled: suspended,
    comboSelection,
    onTap: () => onPick(),
  });

  return (
    <button
      type="button"
      {...handlers}
      style={style}
      aria-disabled={suspended}
      className={cn(
        "relative flex h-[35px] items-center justify-between rounded-[12px] border px-[9px] transition-colors lg:h-10.5 lg:rounded-xl lg:px-3",
        selected
          ? "border-[#c40011] bg-gradient-to-b from-[#e10014] to-[#c40011] text-white shadow-[0_4px_12px_rgba(225,0,20,0.35)]"
          : inCombo
            ? "border-ink bg-ink text-white shadow-[0_4px_12px_rgba(17,24,39,0.3)] ring-2 ring-betclic-red/35"
            : "border-[#e1e4ea] bg-[#eef1f5] hover:border-ink/20 active:border-betclic-red/50 active:bg-betclic-red/8",
        pressing && !suspended && "ring-2 ring-betclic-red/50",
        suspended && "cursor-not-allowed opacity-50",
      )}
    >
      {!suspended && <OddsTrendCorner trend={trend} inverted={active} />}
      <span
        className={cn(
          "rounded-[5px] px-1.5 py-[1px] font-display text-[9px] font-semibold lg:text-[9.5px]",
          active ? "bg-white/20 text-white" : "bg-white/80 text-mist",
        )}
      >
        {tag}
      </span>
      {suspended ? (
        <Lock
          className="h-3 w-3 text-dim lg:h-3.5 lg:w-3.5"
          strokeWidth={2.3}
        />
      ) : (
        <span
          className={cn(
            "font-display text-[12px] font-semibold tabular-nums transition-colors duration-200",
            oddsTrendTextClass(trend, active),
          )}
        >
          {formatOdds(odds, oddsFormat)}
        </span>
      )}
    </button>
  );
}
