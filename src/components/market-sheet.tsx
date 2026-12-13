"use client";

import { useSelectionOdds } from "@/lib/use-selection-odds";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useDragControls } from "framer-motion";
import {
  BarChart3,
  ChevronDown,
  Lock,
  Paintbrush,
  Radio,
  X,
} from "lucide-react";
import type { ClientMatch, MarketGroup, MarketOutcome } from "@/lib/api";
import { useMatchDetailQuery } from "@/lib/party-realtime";
import { useLiveMatchClockSnapshot } from "./live-match-clock";
import { useLongPressOdds } from "@/lib/use-long-press-odds";
import type { ComboSelection } from "./combo-slip";
import {
  OddsTrendCorner,
  oddsTrendTextClass,
  useOddsTrend,
  useOddsDisplay,
} from "./odds-trend-corner";
import { useApp, useFeedMatches } from "./providers";
import { TeamAvatar } from "./team-avatar";
import { SportIcon } from "./sport-icon";
import { LiveMatchTracker } from "./live-match-tracker";
import { hasAnyRealStats, RealMatchStatsCard } from "./real-match-stats-card";
import { formatGoalSummary, LiveStatusBadge } from "./match-card";
import { ShrinkToFit } from "./shrink-to-fit";
import { cn, formatOdds } from "@/lib/format";

export type SheetCategory =
  | "all"
  | "main"
  | "halftime"
  | "secondhalf"
  | "goals"
  | "teams"
  | "scores"
  // Filtres dynamiques : `fam:<famille bookmaker>` (voir `marketFamilyLabel`).
  | (string & {});

export const CATEGORY_TABS: Array<{ key: SheetCategory; label: string }> = [
  { key: "all", label: "Tous" },
  { key: "main", label: "Principaux" },
  { key: "halftime", label: "1ère mi-temps" },
  { key: "secondhalf", label: "2ème mi-temps" },
  { key: "goals", label: "Buts" },
  { key: "teams", label: "Équipes" },
  { key: "scores", label: "Scores" },
];

const TWO_COL_MARKETS = new Set([
  "dnb",
  "btts",
  "odd_even",
  "result_total",
  "result_btts",
  "result_total_lines",
  "total_three_way",
  "team_total_exact",
  "btts_total_lines",
  "team_goal_band",
  "score_group",
  "draw_with_goals",
  "dc_btts",
  "goal_range",
  "winning_margin",
  "home_to_nil",
  "away_to_nil",
  "home_clean_sheet",
  "away_clean_sheet",
]);

export function formatMatchDateTime(iso: string | Date): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "short",
  }).format(date);
  const time = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  return `${day} · ${time}`;
}

/**
 * Famille bookmaker d'un marché : « Corners. 1ère mi-temps » → « Corners »,
 * « Cartons jaunes. 2ème mi-temps » → « Cartons jaunes ». C'est le regroupement
 * utilisé par les books (888starz, 1xbet) pour filtrer les marchés d'un match.
 */
export function marketFamilyLabel(label: string): string {
  return label
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\.?\s*(?:1ère|2ème|1re|2e)\s*mi-temps\s*$/i, "")
    .replace(/\s*[–—]\s*.*$/, "")
    .trim();
}

/** Clé de filtre d'une famille. */
export function familyCategoryKey(label: string): string {
  return `fam:${marketFamilyLabel(label)}`;
}

/** Un marché appartient-il à la catégorie/famille sélectionnée ? */
export function matchesCategory(g: MarketGroup, category: string): boolean {
  if (category === "all") return true;
  if (category.startsWith("fam:")) {
    return marketFamilyLabel(g.label) === category.slice(4);
  }
  return inferCategory(g) === category;
}

/**
 * Pastilles de filtres : uniquement les familles réellement présentes sur ce match,
 * les plus fournies d'abord (« si disponibles »).
 */
export function familyFilterItems(
  groups: MarketGroup[],
): Array<{ key: string; label: string }> {
  const counts = new Map<string, { label: string; count: number; order: number }>();
  groups.forEach((g, index) => {
    const label = marketFamilyLabel(g.label);
    if (!label) return;
    const hit = counts.get(label);
    if (hit) hit.count += 1;
    else counts.set(label, { label, count: 1, order: index });
  });
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .map((entry) => ({ key: `fam:${entry.label}`, label: entry.label }));
}

export function inferCategory(g: MarketGroup): Exclude<SheetCategory, "all"> {
  // Les grilles mémorisées peuvent encore porter « halftime » pour les clés
  // `h2_*` : la clé prime (2e mi-temps) tant que l'ancienne classification
  // traîne en base, sinon l'onglet « 2ème mi-temps » reste vide et disparaît.
  if (g.key.startsWith("h2_")) return "secondhalf";
  if (g.category) return g.category;
  if (
    [
      "result",
      "dnb",
      "double_chance",
      "handicap_euro",
      "total_ou",
      "btts",
      "result_total",
      "result_btts",
      "result_total_lines",
      "total_three_way",
      "team_total_exact",
      "btts_total_lines",
      "team_goal_band",
      "score_group",
      "draw_with_goals",
      "dc_btts",
    ].includes(g.key)
  ) {
    return "main";
  }
  if (["ht_result", "ht_total_ou", "highest_scoring_half"].includes(g.key)) {
    return "halftime";
  }
  if (["score_exact", "winning_margin", "ht_ft"].includes(g.key))
    return "scores";
  if (["total_exact", "odd_even", "goal_range"].includes(g.key)) return "goals";
  return "teams";
}

export function sanitizeMatchMarkets(
  raw: MarketGroup[] | undefined,
): MarketGroup[] {
  if (!raw) return [];
  // Parité stricte avec l'app et avec le bookmaker : « autre score » reste affiché
  // (le book le cote, il fait donc partie de la grille de score exact).
  return raw.filter((g) => (g.rows ? g.rows.length > 0 : g.outcomes.length > 0));
}

export function MarketSheet() {
  const {
    marketMatch,
    closeMarkets,
    openBet,
    oddsFormat,
    target,
    comboLegs,
    comboQuickMode,
    toggleComboLeg,
    toast,
  } = useApp();
  const feedMatches = useFeedMatches();
  const dragControls = useDragControls();
  const [category, setCategory] = useState<SheetCategory>("all");
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [prevMatchId, setPrevMatchId] = useState<number | null>(null);
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    null,
  );
  const [showTracker, setShowTracker] = useState(false);

  const sharedFromFeed = useMemo(
    () =>
      marketMatch && feedMatches
        ? (feedMatches.find((m) => m.id === marketMatch.id) ?? null)
        : null,
    [marketMatch, feedMatches],
  );

  const detailQuery = useMatchDetailQuery(marketMatch?.id ?? 0, {
    enabled: Boolean(marketMatch),
    initialMatch:
      marketMatch &&
      (marketMatch.status === "finished" ||
        (marketMatch.markets?.length ?? 0) > 1)
        ? marketMatch
        : null,
    isFinished:
      marketMatch?.status === "finished" ||
      sharedFromFeed?.status === "finished",
  });

  const match = useMemo(() => {
    if (!marketMatch) return null;
    const fetched = detailQuery.data?.match;
    if (fetched && fetched.id === marketMatch.id) return fetched;
    return sharedFromFeed ?? marketMatch;
  }, [detailQuery.data?.match, marketMatch, sharedFromFeed]);

  // Anti-vidage : pendant un rafraîchissement, `match` peut momentanément
  // revenir sans marchés — on conserve le dernier groupe connu pour ce match
  // au lieu de vider le sheet à chaque poll.
  const lastGroupsRef = useRef<MarketGroup[]>([]);
  const lastGroupsMatchIdRef = useRef<number | null>(null);
  const groups = useMemo(() => {
    const next = sanitizeMatchMarkets(match?.markets);
    if (next.length > 0) {
      lastGroupsRef.current = next;
      lastGroupsMatchIdRef.current = match?.id ?? null;
      return next;
    }
    if (
      match &&
      match.id === lastGroupsMatchIdRef.current &&
      lastGroupsRef.current.length > 0
    ) {
      return lastGroupsRef.current;
    }
    return next;
  }, [match]);

  if (match && match.id !== prevMatchId) {
    setPrevMatchId(match.id);
    setFullMarketsOpenedId(groups.length > 1 ? match.id : null);
    setCategory("all");
    setShowTracker(typeof window !== "undefined" && window.innerWidth >= 1024);
    const initialOpen: Record<string, boolean> = {};
    // Ouvre par défaut Résultat + Total de buts (ou les 2 premiers marchés disponibles)
    for (const key of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === key)) initialOpen[key] = true;
    }
    if (Object.keys(initialOpen).length === 0) {
      for (const g of groups.slice(0, 2)) initialOpen[g.key] = true;
    }
    setOpenMap(initialOpen);
  } else if (match && groups.length > 1 && fullMarketsOpenedId !== match.id) {
    setFullMarketsOpenedId(match.id);
    const initialOpen: Record<string, boolean> = {};
    for (const key of ["result", "total_ou"]) {
      if (groups.some((g) => g.key === key)) initialOpen[key] = true;
    }
    if (Object.keys(initialOpen).length === 0) {
      for (const g of groups.slice(0, 2)) initialOpen[g.key] = true;
    }
    setOpenMap((prev) => ({ ...initialOpen, ...prev }));
  } else if (!match && prevMatchId !== null) {
    setPrevMatchId(null);
    setFullMarketsOpenedId(null);
    setOpenMap({});
  }

  useEffect(() => {
    document.body.style.overflow = match || target ? "hidden" : "";
    return () => {
      document.body.style.overflow = target ? "hidden" : "";
    };
  }, [match, target]);

  // En direct, un seul onglet de période : celui du temps écoulé (« regarde le
  // temps écoulé »). Un onglet de période non courant est masqué au lieu d'être
  // affiché à côté de son contenu (« 1ère mi-temps » pendant la 2e période).
  const clock = useLiveMatchClockSnapshot(match, match?.minute ?? null);
  const livePeriodKey: SheetCategory | null =
    match?.status !== "live"
      ? null
      : clock.isHalfTime
        ? "halftime"
        : clock.gameMinute > 45
          ? "secondhalf"
          : "halftime";
  const effectiveCategory: SheetCategory =
    livePeriodKey == null ||
    (category !== "halftime" && category !== "secondhalf") ||
    category === livePeriodKey
      ? category
      : "all";

  const filteredGroups = useMemo(() => {
    if (effectiveCategory === "all") return groups;
    return groups.filter((g) => inferCategory(g) === effectiveCategory);
  }, [groups, effectiveCategory]);

  if (!match) return null;

  const isLive = match.status === "live";
  const isFinished = match.status === "finished";
  const isReal = match.source === "manual";
  const realStatsAvailable = isReal && hasAnyRealStats(match.realStats);
  const suspended = Boolean(match.suspended);
  const { homeGoals, awayGoals } = formatGoalSummary(
    match.events,
    match.homeScore,
    match.awayScore,
  );
  const hasGoals = homeGoals.length > 0 || awayGoals.length > 0;

  return (
    <AnimatePresence>
      {match && (
        <div className="fixed inset-0 z-[60]">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={closeMarkets}
            className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
          />

          <motion.div
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            drag="y"
            dragListener={false}
            dragControls={dragControls}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.5 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 120 || info.velocity.y > 550) closeMarkets();
            }}
            className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[88dvh] w-full max-w-[440px] flex-col rounded-t-3xl border-t border-edge bg-surface shadow-2xl lg:inset-0 lg:m-auto lg:h-[85dvh] lg:max-h-[820px] lg:max-w-[780px] lg:rounded-3xl lg:border"
          >
            {/* En-tête fixe de la feuille */}
            <div className="shrink-0 rounded-t-3xl border-b border-edge bg-surface px-4 pb-2.5 pt-2 lg:px-6 lg:pt-3.5">
              {/* Zone de glissement vertical uniquement sur la barre supérieure */}
              <div
                onPointerDown={(e) => dragControls.start(e)}
                className="touch-none cursor-grab pb-1 active:cursor-grabbing lg:cursor-default"
              >
                <div className="mx-auto h-1 w-10 rounded-full bg-edge lg:hidden" />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-mist">
                    {isReal && (
                      <span className="hidden shrink-0 rounded-md bg-emerald-600/12 px-1.5 py-0.5 font-display text-[9.5px] font-medium uppercase tracking-wide text-emerald-700 lg:inline-block">
                        Match réel
                      </span>
                    )}
                    <SportIcon
                      sport={match.sport}
                      className="h-3.5 w-3.5 shrink-0 text-dim"
                    />
                    <span className="truncate font-medium">{match.league}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="inline-flex h-7 items-center rounded-full bg-elev px-2.5 font-display text-[10px] font-medium tabular-nums text-ink">
                      {formatMatchDateTime(match.startsAt)}
                    </span>
                    {(isLive || isFinished) &&
                      (isReal ? realStatsAvailable : true) && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => setShowTracker((s) => !s)}
                          className={cn(
                            "inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-display text-[10px] font-medium transition-colors",
                            showTracker
                              ? "bg-emerald-700 text-white"
                              : "bg-elev text-mist",
                          )}
                        >
                          {isReal ? (
                            <>
                              <BarChart3
                                className="h-3 w-3"
                                strokeWidth={2.4}
                              />
                              {isLive ? "Stats live" : "Stats"}
                            </>
                          ) : (
                            <>
                              <Radio className="h-3 w-3" strokeWidth={2.4} />
                              {isLive ? "Terrain 2D" : "Stats"}
                            </>
                          )}
                        </button>
                      )}
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={closeMarkets}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-elev text-mist active:scale-95"
                      aria-label="Fermer"
                    >
                      <X className="h-4 w-4" strokeWidth={2.2} />
                    </button>
                  </div>
                </div>
              </div>

              {/* Tableau de score avec affichage complet des noms de clubs */}
              <div className="mt-1.5 rounded-2xl border border-edge/80 bg-elev/55 px-3 py-2.5">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <TeamAvatar
                      name={match.homeTeam}
                      logo={match.homeLogo}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="font-display text-[11px] font-medium leading-tight break-words text-ink lg:text-[11.5px]">
                        {match.homeTeam}
                      </p>
                      {(match.redHome ?? 0) > 0 && (
                        <span className="mt-0.5 inline-flex items-center gap-1 text-[9.5px] font-medium text-betclic-red">
                          <span className="inline-block h-2.5 w-1.5 rounded-[1.5px] bg-betclic-red" />
                          {match.redHome} rouge
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col items-center px-1">
                    {isLive || isFinished ? (
                      <>
                        <div className="mb-1">
                          {isFinished ? (
                            <span className="text-[9.5px] font-medium text-dim">
                              Terminé
                            </span>
                          ) : (
                            <LiveStatusBadge
                              match={match}
                              minute={match.minute}
                              suspended={suspended}
                            />
                          )}
                        </div>
                        <span className="font-display text-[14.5px] font-medium leading-none tabular-nums text-ink">
                          {match.homeScore ?? 0} – {match.awayScore ?? 0}
                        </span>
                        {isReal &&
                          match.htHomeScore != null &&
                          match.htAwayScore != null && (
                            <span className="mt-0.5 text-[9.5px] font-medium tabular-nums text-dim">
                              MT {match.htHomeScore} - {match.htAwayScore}
                            </span>
                          )}
                      </>
                    ) : (
                      <span className="font-display text-[10px] font-medium uppercase tracking-wide text-dim">
                        vs
                      </span>
                    )}
                  </div>

                  <div className="flex min-w-0 items-center justify-end gap-2 text-right">
                    <div className="min-w-0">
                      <p className="font-display text-[11px] font-medium leading-tight break-words text-ink lg:text-[11.5px]">
                        {match.awayTeam}
                      </p>
                      {(match.redAway ?? 0) > 0 && (
                        <span className="mt-0.5 inline-flex items-center justify-end gap-1 text-[9.5px] font-medium text-betclic-red">
                          {match.redAway} rouge
                          <span className="inline-block h-2.5 w-1.5 rounded-[1.5px] bg-betclic-red" />
                        </span>
                      )}
                    </div>
                    <TeamAvatar
                      name={match.awayTeam}
                      logo={match.awayLogo}
                      size="sm"
                    />
                  </div>
                </div>

                {hasGoals && (
                  <div className="mt-2 grid grid-cols-2 gap-2 border-t border-edge/60 pt-1.5 text-[10px] text-mist">
                    <div className="min-w-0 truncate">
                      {homeGoals.length > 0 ? `⚽ ${homeGoals.join(", ")}` : ""}
                    </div>
                    <div className="min-w-0 truncate text-right">
                      {awayGoals.length > 0 ? `${awayGoals.join(", ")} ⚽` : ""}
                    </div>
                  </div>
                )}
              </div>

              {suspended && (
                <div className="mt-2 flex items-center gap-2 rounded-xl bg-amber-500/12 px-3 py-1.5 text-[10px] font-medium text-amber-800">
                  <Lock className="h-3.5 w-3.5 shrink-0" strokeWidth={2.3} />
                  <span>
                    {isReal && !isLive && match.postponed
                      ? "Match officiellement reporté — paris suspendus jusqu'à la nouvelle programmation."
                      : isReal && !isLive && match.kickoffReached
                        ? "Coup d'envoi officiel atteint — paris pré-match clôturés en attente du direct."
                        : isReal && isLive
                          ? "Action décisive ou actualisation en direct — cotes momentanément suspendues."
                          : isReal
                            ? "Marchés temporairement suspendus par l'opérateur."
                            : "Action en cours — réouverture automatique des cotes…"}
                  </span>
                </div>
              )}

              {/* Onglets de catégories horizontaux fluides */}
              {groups.length > 0 && (
                <div className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto py-0.5">
                  {CATEGORY_TABS.map((tab) => {
                    const count =
                      tab.key === "all"
                        ? groups.length
                        : groups.filter((g) => inferCategory(g) === tab.key)
                            .length;
                    if (tab.key !== "all" && count === 0) return null;
                    if (
                      livePeriodKey != null &&
                      (tab.key === "halftime" || tab.key === "secondhalf") &&
                      tab.key !== livePeriodKey
                    ) {
                      return null;
                    }
                    const active = effectiveCategory === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setCategory(tab.key)}
                        className={cn(
                          "flex h-7.5 shrink-0 items-center gap-1 rounded-full border px-2.5 font-display text-[10px] transition-colors",
                          active
                            ? "border-ink bg-ink font-medium text-white"
                            : "border-edge bg-white font-medium text-mist active:bg-elev",
                        )}
                      >
                        <span>{tab.label}</span>
                        <span
                          className={cn(
                            "text-[9.5px]",
                            active ? "text-white/75" : "text-dim",
                          )}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Zone scrollable en bloc standard : aucune compression verticale possible */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-8 pt-3">
              {!isReal && (isLive || isFinished) && showTracker && (
                <LiveMatchTracker
                  key={match.id}
                  match={match}
                  defaultTab={isFinished ? "stats" : "pitch"}
                  className="mb-3"
                />
              )}
              {isReal &&
                (isLive || isFinished) &&
                showTracker &&
                realStatsAvailable && (
                  <RealMatchStatsCard
                    key={`real-stats-${match.id}`}
                    stats={match.realStats}
                    homeTeam={match.homeTeam}
                    awayTeam={match.awayTeam}
                    homeLogo={match.homeLogo}
                    awayLogo={match.awayLogo}
                    htHomeScore={match.htHomeScore}
                    htAwayScore={match.htAwayScore}
                    className="mb-3"
                  />
                )}
              {isFinished || filteredGroups.length === 0 ? (
                <div className="py-10 text-center text-[11px] text-mist">
                  {isFinished
                    ? "Cette rencontre est terminée — les marchés sont clôturés."
                    : "Aucun marché ouvert dans cette catégorie pour le moment."}
                </div>
              ) : (
                <div className="space-y-2.5 pb-safe lg:grid lg:grid-cols-2 lg:items-start lg:gap-3 lg:space-y-0">
                  {filteredGroups.map((g) => {
                    const isOpen =
                      effectiveCategory !== "all"
                        ? (openMap[g.key] ?? true)
                        : Boolean(openMap[g.key]);
                    const comboSelectedKey =
                      comboLegs.find(
                        (l) =>
                          l.uid === `sport-${match.id}` && l.market === g.key,
                      )?.selection ?? null;
                    return (
                      <AccordionItem
                        key={g.key}
                        match={match}
                        group={g}
                        suspended={suspended}
                        open={isOpen}
                        oddsFormat={oddsFormat}
                        selectedKey={
                          target &&
                          target.match.id === match.id &&
                          target.market === g.key
                            ? target.selection
                            : null
                        }
                        comboSelectedKey={comboSelectedKey}
                        onToggle={() =>
                          setOpenMap((prev) => ({
                            ...prev,
                            [g.key]: !(effectiveCategory !== "all"
                              ? (prev[g.key] ?? true)
                              : Boolean(prev[g.key])),
                          }))
                        }
                        onPick={(outcome) => {
                          if (comboQuickMode) {
                            const res = toggleComboLeg({
                              uid: `sport-${match.id}`,
                              kind: "sport",
                              matchId: match.id,
                              matchSource: match.source,
                              title: `${match.homeTeam} – ${match.awayTeam}`,
                              homeTeam: match.homeTeam,
                              awayTeam: match.awayTeam,
                              homeLogo: match.homeLogo,
                              awayLogo: match.awayLogo,
                              league: match.league,
                              market: g.key,
                              selection: outcome.key,
                              selectionLabel: outcome.label,
                              odds: outcome.odds,
                              startsAt: match.startsAt,
                              isLive: match.status === "live",
                            });
                            if (res === "full") {
                              toast({
                                kind: "error",
                                title: "Betslip complet",
                              });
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
                            selection: outcome.key,
                            odds: outcome.odds,
                            label: outcome.label,
                            market: g.key,
                            marketLabel: g.label,
                          });
                        }}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function AccordionItem({
  match,
  group,
  suspended,
  open,
  oddsFormat,
  selectedKey,
  comboSelectedKey,
  onToggle,
  onPick,
  variant = "card",
}: {
  match: ClientMatch;
  group: MarketGroup;
  suspended: boolean;
  open: boolean;
  oddsFormat: "decimal" | "fractional";
  selectedKey: string | null;
  comboSelectedKey: string | null;
  onToggle: () => void;
  onPick: (o: MarketOutcome) => void;
  /** `list` : ligne de liste pleine largeur (fiche match), `card` : carte arrondie. */
  variant?: "card" | "list";
}) {
  const isList = variant === "list";
  const outcomesCount =
    group.outcomes.length ||
    (group.rows ? group.rows.reduce((n, r) => n + r.outcomes.length, 0) : 0);
  const isScoreExact = group.key === "score_exact";
  const twoCols =
    !group.rows &&
    !isScoreExact &&
    (TWO_COL_MARKETS.has(group.key) || group.outcomes.length <= 2);

  const makeComboSelection = (o: MarketOutcome): ComboSelection => ({
    uid: `sport-${match.id}`,
    kind: "sport",
    matchId: match.id,
    matchSource: match.source,
    title: `${match.homeTeam} – ${match.awayTeam}`,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    homeLogo: match.homeLogo,
    awayLogo: match.awayLogo,
    league: match.league,
    market: group.key,
    selection: o.key,
    selectionLabel: o.label,
    odds: o.odds,
    startsAt: match.startsAt,
    isLive: match.status === "live",
  });

  const body = (
    <>
      {group.rows ? (
        <div className="space-y-1.5 lg:space-y-2">
          {(group.rows[0]?.outcomes.length ?? 2) === 3 ? (
            <div className="grid grid-cols-[44px_1fr_1fr_1fr] items-center gap-1.5 px-1 text-[9.5px] font-medium uppercase tracking-wider text-dim lg:grid-cols-[50px_1fr_1fr_1fr] lg:gap-2 lg:text-[9.5px]">
              <span className="text-center">Hcap</span>
              <span className="text-center">V1</span>
              <span className="text-center">X</span>
              <span className="text-center">V2</span>
            </div>
          ) : (
            <div className="grid grid-cols-[44px_1fr_1fr] items-center gap-1.5 px-1 text-[9.5px] font-medium uppercase tracking-wider text-dim lg:grid-cols-[50px_1fr_1fr] lg:gap-2 lg:text-[9.5px]">
              <span className="text-center">Total</span>
              <span className="text-center">Plus de</span>
              <span className="text-center">Moins de</span>
            </div>
          )}
          {group.rows.map((row) => (
            <div
              key={row.label}
              className={cn(
                "grid items-center gap-1.5 lg:gap-2",
                row.outcomes.length === 3
                  ? "grid-cols-[44px_1fr_1fr_1fr] lg:grid-cols-[50px_1fr_1fr_1fr]"
                  : "grid-cols-[44px_1fr_1fr] lg:grid-cols-[50px_1fr_1fr]",
              )}
            >
              <span className="flex h-9 items-center justify-center rounded-lg bg-elev font-display text-[10px] font-medium tabular-nums text-ink lg:h-11 lg:rounded-xl lg:text-[10.5px]">
                {row.label}
              </span>
              {row.outcomes.map((o) => (
                <OutcomeCell
                  key={o.key}
                  o={o}
                  suspended={suspended}
                  selected={selectedKey === o.key}
                  inCombo={comboSelectedKey === o.key}
                  oddsFormat={oddsFormat}
                  comboSelection={makeComboSelection(o)}
                  onPick={(odds) => onPick({ ...o, odds })}
                />
              ))}
            </div>
          ))}
        </div>
      ) : isScoreExact ? (
        <div className="grid grid-cols-3 gap-1.5 lg:gap-2">
          {group.outcomes.map((o) => (
            <OutcomeCell
              key={o.key}
              o={o}
              suspended={suspended}
              selected={selectedKey === o.key}
              inCombo={comboSelectedKey === o.key}
              oddsFormat={oddsFormat}
              comboSelection={makeComboSelection(o)}
              onPick={(odds) => onPick({ ...o, odds })}
            />
          ))}
        </div>
      ) : (
        <div
          className={cn(
            "grid gap-1.5 lg:gap-2",
            twoCols ? "grid-cols-2" : "grid-cols-3",
          )}
        >
          {group.outcomes.map((o, idx) => {
            // Si marché à 2 colonnes avec un nombre impair d'issues ouvertes, la dernière prend toute la ligne
            const spanFull =
              twoCols &&
              group.outcomes.length > 2 &&
              group.outcomes.length % 2 === 1 &&
              idx === group.outcomes.length - 1;
            return (
              <OutcomeCell
                key={o.key}
                o={o}
                suspended={suspended}
                selected={selectedKey === o.key}
                inCombo={comboSelectedKey === o.key}
                oddsFormat={oddsFormat}
                className={spanFull ? "col-span-2" : undefined}
                comboSelection={makeComboSelection(o)}
                onPick={(odds) => onPick({ ...o, odds })}
              />
            );
          })}
        </div>
      )}
    </>
  );

  return (
    <div
      className={cn(
        isList
          ? "bg-white"
          : "rounded-xl border border-edge bg-white lg:rounded-2xl",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "flex w-full items-center justify-between text-left transition-colors",
          isList
            ? "min-h-[45px] py-1.5 pl-2.5 pr-3 hover:bg-[#f7f8fa] active:bg-[#f2f4f7]"
            : "min-h-[38px] bg-elev/40 px-3 py-2 active:bg-elev/80 lg:min-h-[46px] lg:px-3.5 lg:py-2.5",
          !isList &&
            (open
              ? "rounded-t-xl lg:rounded-t-2xl"
              : "rounded-xl lg:rounded-2xl"),
        )}
      >
        <span
          className={
            isList
              ? "flex-1 pr-2 font-display text-[14px] font-medium leading-[1.25] text-ink"
              : "pr-2 font-display text-[10.5px] font-medium leading-snug text-ink lg:text-[11px]"
          }
        >
          {group.label}
        </span>
        {isList ? (
          <span className="flex shrink-0 items-center gap-2">
            {!open && (
              <span className="font-display text-[13px] font-medium tabular-nums text-[#9aa0a8]">
                ({outcomesCount})
              </span>
            )}
            <Paintbrush className="h-4 w-4 text-[#9aa1ad]" strokeWidth={2} />
            <ChevronDown
              className={cn(
                "h-[18px] w-[18px] text-betclic-red transition-transform duration-200",
                open && "rotate-180",
              )}
              strokeWidth={2.4}
            />
          </span>
        ) : (
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-dim transition-transform duration-200 lg:h-4 lg:w-4",
              open && "rotate-180 text-ink",
            )}
            strokeWidth={2.2}
          />
        )}
      </button>

      {open && (
        <div
          className={
            isList
              ? "bg-white px-2 pb-2.5"
              : "rounded-b-xl border-t border-edge/70 bg-white p-2 lg:rounded-b-2xl lg:p-3"
          }
        >
          {body}
        </div>
      )}
    </div>
  );
}

function OutcomeCell({
  o,
  suspended,
  selected,
  inCombo,
  oddsFormat,
  className,
  comboSelection,
  onPick,
}: {
  o: MarketOutcome;
  suspended: boolean;
  selected?: boolean;
  inCombo?: boolean;
  oddsFormat: "decimal" | "fractional";
  className?: string;
  comboSelection: ComboSelection;
  onPick: (odds: number) => void;
}) {
  const active = selected || inCombo;
  const currentOdds = useSelectionOdds(comboSelection.matchId ?? 0, comboSelection.market, comboSelection.selection, o.odds);
  const { shown, trend } = useOddsDisplay(currentOdds);
  const { pressing, handlers, style } = useLongPressOdds({
    disabled: suspended,
    comboSelection: { ...comboSelection, odds: currentOdds },
    onTap: () => onPick(currentOdds),
  });
  return (
    <button
      type="button"
      {...handlers}
      style={style}
      aria-disabled={suspended}
      className={cn(
        "relative flex h-9 items-center justify-between gap-1.5 rounded-xl border px-2.5 transition-colors lg:h-11 lg:gap-2 lg:rounded-xl lg:px-3",
        selected
          ? "border-betclic-red bg-betclic-red text-white shadow-xs"
          : inCombo
            ? "border-betclic-red bg-betclic-red text-white shadow-xs"
            : "border-[#e0e3e8] bg-[#eceef2] active:border-betclic-red/50 active:bg-betclic-red/8",
        pressing && !suspended && "ring-2 ring-betclic-red/50",
        suspended && "cursor-not-allowed opacity-50",
        className,
      )}
    >
      {!suspended && <OddsTrendCorner trend={trend} inverted={active} />}
      <ShrinkToFit
        text={o.short}
        className={cn(
          "min-w-0 flex-1 overflow-hidden font-medium",
          active ? "text-white/90" : "text-mist",
        )}
      />
      {suspended ? (
        <Lock
          className="h-3 w-3 shrink-0 text-dim lg:h-3.5 lg:w-3.5"
          strokeWidth={2.3}
        />
      ) : (
        <span
          className={cn(
            "shrink-0 font-display text-[13px] font-medium tabular-nums transition-colors duration-200",
            oddsTrendTextClass(trend, active),
          )}
        >
          {formatOdds(shown, oddsFormat)}
        </span>
      )}
    </button>
  );
}
