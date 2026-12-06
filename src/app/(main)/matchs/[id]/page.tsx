"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiRequestError, type ClientMatch, type MarketGroup } from "@/lib/api";
import { getCachedClientMatch } from "@/lib/client-entity-cache";
import { formatEventMinute, sanitizeMatchEvents } from "@/lib/match-events";
import {
  forceRefreshMatchDetail,
  useMatchDetailQuery,
} from "@/lib/party-realtime";
import { LiveMatchTracker } from "@/components/live-match-tracker";
import {
  CATEGORY_TABS,
  inferCategory,
  sanitizeMatchMarkets,
  type SheetCategory,
} from "@/components/market-sheet";
import {
  MatchFilterPanel,
  MatchHero,
  MatchStickyHeader,
  type MatchHeroTab,
} from "@/components/match-hero";
import {
  MatchMarketsList,
  type MatchMarketCell,
} from "@/components/match-market-rows";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import { useApp, useFeedMatches } from "@/components/providers";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { cn } from "@/lib/format";

const GROUPS_CACHE_MAX = 24;
const groupsCache = new Map<number, MarketGroup[]>();

function cacheGroups(id: number, groups: MarketGroup[]) {
  groupsCache.delete(id);
  groupsCache.set(id, groups);
  while (groupsCache.size > GROUPS_CACHE_MAX) {
    const oldest = groupsCache.keys().next().value;
    if (oldest === undefined) break;
    groupsCache.delete(oldest);
  }
}

function cachedGroups(id: number): MarketGroup[] {
  return groupsCache.get(id) ?? [];
}

function detailQueryStatusFinished(
  a?: ClientMatch | null,
  b?: ClientMatch | null,
): boolean {
  return a?.status === "finished" || b?.status === "finished";
}

function defaultOpenMarkets(
  match: ClientMatch | null | undefined,
): Record<string, boolean> {
  const groups = match?.markets ?? [];
  const initial: Record<string, boolean> = {};
  // Comme la maquette : les deux premiers marchés sont dépliés.
  for (const g of groups.slice(0, 2)) initial[g.key] = true;
  return initial;
}

export default function MatchDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const rawParamId = params?.id;
  const paramPending = rawParamId === undefined;
  const matchId = Number(rawParamId);
  const invalidId =
    !paramPending && (!Number.isInteger(matchId) || matchId <= 0);

  const {
    openBet,
    oddsFormat,
    target,
    comboLegs,
    comboQuickMode,
    toggleComboLeg,
    toast,
  } = useApp();
  const feedMatches = useFeedMatches();

  // IMPORTANT : renvoie `undefined` (et jamais `null`) tant que le flux global ou
  // `/api/matches/[id]` n'a pas résolu la rencontre, afin d'éviter que `undefined ?? null`
  // n'affiche brièvement « Match introuvable » avant l'arrivée des données.
  const sharedFromFeed = useMemo<ClientMatch | undefined>(
    () =>
      !paramPending && !invalidId && feedMatches
        ? feedMatches.find((m) => m.id === matchId)
        : undefined,
    [paramPending, invalidId, feedMatches, matchId],
  );

  const [prevId, setPrevId] = useState(matchId);
  const [topTab, setTopTab] = useState<MatchHeroTab>("info");
  const [category, setCategory] = useState<SheetCategory>("all");
  const [initializedMatchId, setInitializedMatchId] = useState<number | null>(
    () => {
      const c =
        paramPending || invalidId ? null : getCachedClientMatch(matchId);
      return c && (c.markets?.length ?? 0) > 0 ? matchId : null;
    },
  );
  const [fullMarketsOpenedId, setFullMarketsOpenedId] = useState<number | null>(
    () => {
      const c =
        paramPending || invalidId ? null : getCachedClientMatch(matchId);
      return c && (c.markets?.length ?? 0) > 1 ? matchId : null;
    },
  );
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() =>
    defaultOpenMarkets(
      paramPending || invalidId ? null : getCachedClientMatch(matchId),
    ),
  );

  if (matchId !== prevId) {
    setPrevId(matchId);
    const cached =
      paramPending || invalidId
        ? null
        : (getCachedClientMatch(matchId) ?? undefined);
    setTopTab("info");
    setCategory("all");
    setInitializedMatchId(
      cached && (cached.markets?.length ?? 0) > 0 ? matchId : null,
    );
    setFullMarketsOpenedId(
      cached && (cached.markets?.length ?? 0) > 1 ? matchId : null,
    );
    setOpenMap(defaultOpenMarkets(cached));
  }

  const cachedInitialMatch = useMemo<ClientMatch | undefined>(
    () =>
      paramPending || invalidId
        ? undefined
        : (getCachedClientMatch(matchId) ?? undefined),
    [paramPending, invalidId, matchId],
  );

  const fallbackMatch = cachedInitialMatch ?? sharedFromFeed;

  // Maintient toujours `useMatchDetailQuery` actif sur `/matchs/[id]` jusqu'à la fin du match :
  // - Reçoit instantanément (< 50 ms) les frames WebSocket PartyKit fusionnées dans `pulseQueryKeys.matchDetail(matchId)`
  // - Polle `/api/matches/[id]` (~3 Ko) toutes les 3.5 s pour actualiser les 19 marchés, les stats réelles et le terrain 2D.
  const detailQuery = useMatchDetailQuery(matchId, {
    enabled: !paramPending && !invalidId,
    initialMatch:
      cachedInitialMatch &&
      (cachedInitialMatch.status === "finished" ||
        (cachedInitialMatch.markets?.length ?? 0) > 1)
        ? cachedInitialMatch
        : null,
    isFinished: detailQueryStatusFinished(cachedInitialMatch, sharedFromFeed),
  });

  const isNotFoundError =
    invalidId ||
    (detailQuery.error instanceof ApiRequestError &&
      (detailQuery.error.status === 404 || detailQuery.error.status === 400));

  const fetchedMatch: ClientMatch | null | undefined = paramPending
    ? undefined
    : invalidId
      ? null
      : detailQuery.data !== undefined
        ? (detailQuery.data.match ?? null)
        : detailQuery.isError
          ? null
          : undefined;

  const loadError =
    !isNotFoundError && !detailQuery.data && detailQuery.error instanceof Error
      ? detailQuery.error.message
      : !isNotFoundError && detailQuery.isError && !detailQuery.data
        ? "Impossible de charger ce match."
        : null;

  const match = useMemo<ClientMatch | null | undefined>(() => {
    if (paramPending) return undefined;
    if (invalidId) return null;
    if (fetchedMatch !== undefined) {
      return fetchedMatch ?? fallbackMatch ?? null;
    }
    return fallbackMatch;
  }, [paramPending, fetchedMatch, invalidId, fallbackMatch]);

  // Un rafraîchissement live peut arriver sans les marchés (frame « slim ») :
  // on conserve la dernière liste connue pour que les marchés ne clignotent pas.
  const groups = useMemo(() => {
    const live = sanitizeMatchMarkets(match?.markets);
    if (!match) return live;
    if (live.length > 0) {
      cacheGroups(match.id, live);
      return live;
    }
    if (match.status === "finished") return live;
    return cachedGroups(match.id);
  }, [match]);

  if (match && groups.length > 0 && initializedMatchId !== match.id) {
    setInitializedMatchId(match.id);
    if (groups.length > 1) {
      setFullMarketsOpenedId(match.id);
    }
    setOpenMap(defaultOpenMarkets(match));
  } else if (match && groups.length > 1 && fullMarketsOpenedId !== match.id) {
    setFullMarketsOpenedId(match.id);
    setOpenMap((prev) =>
      Object.keys(prev).length >= 2 ? prev : defaultOpenMarkets(match),
    );
  }

  const fetchMatch = useCallback(async () => {
    if (invalidId) return;
    try {
      await forceRefreshMatchDetail(queryClient, matchId);
    } catch {
      await detailQuery.refetch();
    }
  }, [detailQuery, invalidId, matchId, queryClient]);

  const filteredGroups = useMemo(() => {
    if (category === "all") return groups;
    return groups.filter((g) => inferCategory(g) === category);
  }, [groups, category]);

  const cleanEvents = useMemo(
    () => (match ? sanitizeMatchEvents(match.events) : []),
    [match],
  );

  // « Buteur » pour un seul but, « Buteurs » dès qu'il y a plusieurs buteurs (parité mobile).
  const scorersTitle = useMemo(() => {
    const goals = cleanEvents.filter((ev) => ev.type === "goal");
    const names = new Set(
      goals.map((ev) => (ev.player ?? "").trim()).filter(Boolean),
    );
    return goals.length > 1 || names.size > 1 ? "Buteurs" : "Buteur";
  }, [cleanEvents]);

  const isLive = match?.status === "live";
  const isFinished = match?.status === "finished";
  const isVirtual = match?.source === "virtual";
  const isReal = match?.source === "manual";
  const realStatsAvailable = Boolean(
    isReal && hasAnyRealStats(match?.realStats),
  );
  const suspended = Boolean(match?.suspended);

  if (match === undefined) {
    return <PulseFlashLoader />;
  }

  if (match === null) {
    return (
      <div className="mx-auto w-full max-w-[430px] bg-[#f2f4f7] px-2 pb-24 pt-6">
        <div className="rounded-2xl bg-white p-4 text-center shadow-sm">
          <AlertTriangle className="mx-auto h-5 w-5 text-[#d92d3a]" />
          <p className="mt-1.5 font-display text-[13px] font-medium text-[#111827]">
            {loadError ? "Connexion interrompue" : "Match introuvable"}
          </p>
          <p className="mt-0.5 text-[11px] text-[#6b7280]">
            {loadError ?? "Cette affiche n'est plus disponible."}
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => void fetchMatch()}
              className="inline-flex items-center gap-1 rounded-full bg-[#eceef2] px-3 py-1.5 font-display text-[11px] font-medium text-[#111827]"
            >
              <RefreshCw className="h-3 w-3" />
              Réessayer
            </button>
            <Link
              href="/matchs"
              className="rounded-full bg-[#d92d3a] px-3.5 py-1.5 font-display text-[11px] font-medium text-white"
            >
              Tous les matchs
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const goBack = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      triggerRouteLoader("/matchs");
      router.push("/matchs");
    }
  };

  const categoryItems = CATEGORY_TABS.filter((t) => {
    if (t.key === "all") return groups.length > 0;
    return groups.some((g) => inferCategory(g) === t.key);
  }).map((t) => ({ key: t.key, label: t.label }));

  const comboKeys = new Set(
    comboLegs
      .filter((l) => l.uid === `sport-${matchId}`)
      .map((l) => `${l.market}:${l.selection}`),
  );

  const handlePick = (g: MarketGroup, cell: MatchMarketCell) => {
    if (!match) return;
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
        selection: cell.outcome.key,
        selectionLabel: cell.outcome.label,
        odds: cell.outcome.odds,
        startsAt: match.startsAt,
        isLive: match.status === "live",
      });
      if (res === "full") {
        toast({ kind: "error", title: "Betslip complet" });
      } else if (res === "source_conflict") {
        toast({
          kind: "error",
          title: "Mélange interdit",
          description: "Impossible de mélanger match réel et match virtuel.",
        });
      }
      return;
    }
    openBet({
      match,
      selection: cell.outcome.key,
      odds: cell.outcome.odds,
      label: cell.outcome.label,
      market: g.key,
      marketLabel: g.label,
    });
  };

  return (
    <PullToRefresh onRefresh={fetchMatch}>
      <div
        className="min-h-dvh w-full bg-[#f2f4f7]"
        style={{ fontFamily: 'Roboto, "Segoe UI", Arial, sans-serif' }}
      >
        <div className="relative mx-auto w-full max-w-[430px]">
          <MatchStickyHeader
            remeasureKey={`${topTab}-${category}-${groups.length}`}
          >
            <MatchHero
              match={match}
              tab={topTab}
              onChangeTab={setTopTab}
              onBack={goBack}
            />
            {categoryItems.length > 1 && (
              <MatchFilterPanel
                items={categoryItems}
                activeKey={category}
                onSelect={(key) => setCategory(key as SheetCategory)}
              />
            )}
          </MatchStickyHeader>

          {/* Exactement la hauteur du bottom-nav mobile (overlay fixe, masqué en lg) :
              la liste finit net sur le dernier marché, sans le vide résiduel d'avant. */}
          <div className="pb-[calc(59px+env(safe-area-inset-bottom,0px))] lg:pb-0">
            {topTab === "diffusion" ? (
              <div className="space-y-2 px-2 pt-2">
                {isLive && !isReal && <LiveMatchTracker match={match} />}
                {realStatsAvailable && (
                  <RealMatchStatsCard
                    stats={match.realStats}
                    homeTeam={match.homeTeam}
                    awayTeam={match.awayTeam}
                    homeLogo={match.homeLogo}
                    awayLogo={match.awayLogo}
                    htHomeScore={match.htHomeScore}
                    htAwayScore={match.htAwayScore}
                    compact
                  />
                )}
                {!(isLive && !isReal) && !realStatsAvailable && (
                  <div className="rounded-2xl bg-white p-4 text-center">
                    <p className="font-display text-[12px] font-medium text-[#111827]">
                      Statistiques indisponibles pour cette rencontre.
                    </p>
                  </div>
                )}
                {cleanEvents.length > 0 && (
                  <div className="pt-2 pb-2">
                    <h2 className="pl-1 font-display text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                      {scorersTitle}
                    </h2>
                    <div className="mt-1.5 overflow-hidden rounded-2xl bg-white">
                      {cleanEvents.map((ev, idx) => (
                        <div
                          key={`${ev.minute}-${ev.type}-${idx}`}
                          className="flex items-center justify-between gap-2 border-b border-[#eef0f4] px-[10px] py-[9px] text-[13px] last:border-b-0"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="inline-flex min-w-[30px] justify-center rounded-md bg-[#eceef2] px-1 py-0.5 font-display text-[11px] font-medium tabular-nums text-[#111]">
                              {formatEventMinute(ev, isVirtual)}
                            </span>
                            <span className="text-[12px]">
                              {ev.type === "goal"
                                ? "⚽"
                                : ev.type === "red"
                                  ? "🟥"
                                  : "🟨"}
                            </span>
                            {ev.player ? (
                              <span className="truncate font-medium text-[#111]">
                                {ev.player}
                              </span>
                            ) : null}
                          </div>
                          <span className="shrink-0 truncate text-[11px] text-[#6b7280]">
                            {ev.team === "home"
                              ? match.homeTeam
                              : match.awayTeam}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : groups.length === 0 ? (
              <div className="px-2 pt-2">
                <div className="rounded-2xl bg-white p-4 text-center">
                  <p className="font-display text-[12px] font-medium text-[#111827]">
                    Aucun marché ouvert pour le moment.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {isFinished && (
                  <div className="px-2 pt-2">
                    <div className="rounded-2xl bg-white p-3 text-center">
                      <p className="font-display text-[12px] font-medium text-[#111827]">
                        Rencontre terminée — marchés clôturés.
                      </p>
                    </div>
                  </div>
                )}
                <MatchMarketsList
                  groups={filteredGroups}
                  suspended={suspended || Boolean(isFinished)}
                  oddsFormat={oddsFormat}
                  isOpen={(key) =>
                    category !== "all"
                      ? (openMap[key] ?? true)
                      : Boolean(openMap[key])
                  }
                  selected={
                    target && target.match.id === match.id
                      ? { market: target.market, selection: target.selection }
                      : null
                  }
                  comboKeys={comboKeys}
                  onToggle={(key) =>
                    setOpenMap((prev) => ({
                      ...prev,
                      [key]: !(category !== "all"
                        ? (prev[key] ?? true)
                        : Boolean(prev[key])),
                    }))
                  }
                  onPick={handlePick}
                />
              </>
            )}

            {topTab === "info" && isFinished && (
              <div className="px-2 pt-2">
                <Link
                  href={`/resultats/${match.id}`}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-white px-3 py-2.5 font-display text-[12px] font-medium text-[#d92d3a] shadow-[0_1px_5px_rgba(0,0,0,0.12)]"
                >
                  Bilan du résultat
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.4} />
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </PullToRefresh>
  );
}
