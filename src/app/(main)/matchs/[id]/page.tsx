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
  matchesCategory,
  familyFilterItems,
  sanitizeMatchMarkets,
  type SheetCategory,
} from "@/components/market-sheet";
import {
  MatchFilterPanel,
  MatchGroupsSheet,
  MatchHero,
  MatchStickyHeader,
  type MatchHeroTab,
} from "@/components/match-hero";
import {
  filterStableMarkets,
  MatchMarketsList,
  type MatchMarketCell,
} from "@/components/match-market-rows";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import { useLiveMatchClockSnapshot } from "@/components/live-match-clock";
import { useApp, useFeedMatches } from "@/components/providers";
import { loadPinnedMarkets, savePinnedMarkets } from "@/lib/pinned-markets";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { cn } from "@/lib/format";
import { useComboLegs, useComboQuickMode, useComboStore } from "@/lib/combo-store";
import { MatchDetailSkeleton } from "@/components/pulse-skeleton";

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
  // Comme l'app : 1x2 et le total de buts sont dépliés.
  const initial: Record<string, boolean> = {};
  for (const k of ["result", "total_ou"]) {
    if (groups.some((g) => g.key === k)) initial[k] = true;
  }
  if (Object.keys(initial).length === 0) {
    for (const g of groups.slice(0, 2)) initial[g.key] = true;
  }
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
  toast,
  } = useApp();
  const comboLegs = useComboLegs();
  const comboQuickMode = useComboQuickMode();
  const toggleComboLeg = useComboStore((s) => s.toggle);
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
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [groupsSheetOpen, setGroupsSheetOpen] = useState(false);
  const [pinnedMarkets, setPinnedMarkets] = useState<string[]>([]);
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

  useEffect(() => {
    // Lecture du stockage local après l'hydratation (évite tout écart serveur/client).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPinnedMarkets(loadPinnedMarkets());
  }, []);

  if (matchId !== prevId) {
    setPrevId(matchId);
    setSearch("");
    setSearchOpen(false);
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

  const isLive = match?.status === "live";
  const isFinished = match?.status === "finished";
  const isVirtual = match?.source === "virtual";
  const isReal = match?.source === "manual";
  const suspended = Boolean(match?.suspended);
  // Une pause (mi-temps, temps mort) ne peut exister qu'en direct : les marchés d'un match
  // à venir restent ouverts, un match terminé verrouille tout.
  const clock = useLiveMatchClockSnapshot(match ?? null, match?.minute ?? null);
  const phasePaused = isLive && Boolean(clock.isPaused || clock.isHalfTime);
  const marketsLocked =
    Boolean(match?.suspended) || phasePaused || Boolean(isFinished);

  // Un rafraîchissement live peut arriver sans les marchés (frame « slim ») :
  // on conserve la dernière liste connue pour que les marchés ne clignotent pas.
  // Depuis quand chaque marché est injouable (grace period anti-clignotement).
  const marketsUnplayableSince = useRef(new Map<string, number>()).current;
  const groups = useMemo(() => {
    const sanitized = sanitizeMatchMarkets(match?.markets);
    let live = sanitized;
    if (match && live.length === 0) {
      live = match.status === "finished" ? sanitized : cachedGroups(match.id);
    }
    if (match && live.length > 0) cacheGroups(match.id, live);
    // Hors pause, un marché sans cote jouable finit par être retiré — mais pas
    // instantanément : une coupure de flux ne doit pas le faire clignoter ni
    // vider la page (« Aucun marché ouvert ») pendant un match en cours.
    return filterStableMarkets(live, {
      locked: !match || marketsLocked,
      keepAllWhenEmpty: match?.status === "live",
      nowMs: Date.now(),
      unplayableSince: marketsUnplayableSince,
      keyPrefix: `${match?.id ?? 0}:`,
    });
  }, [match, marketsLocked, marketsUnplayableSince]);

  // La liste ne transporte que le 1X2 : signaler explicitement la fiche en cours
  // sans inventer de marchés ni de cotes pendant la requête.
  const partialMarkets = Boolean(match && (match.marketCount ?? 0) > 1 && groups.length <= 1);
  const loadingAdditionalMarkets = partialMarkets && detailQuery.isFetching;
  const additionalMarketsFailed = partialMarkets && detailQuery.isError && !detailQuery.isFetching;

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
    const q = search.trim().toLowerCase();
    return groups.filter((g) => {
      if (!matchesCategory(g, category)) return false;
      if (q && !g.label.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [groups, category, search]);

  const cleanEvents = useMemo(
    () =>
      match
        ? sanitizeMatchEvents(match.events, match.homeScore, match.awayScore)
        : [],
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

  const realStatsAvailable = Boolean(
    isReal && hasAnyRealStats(match?.realStats),
  );

  if (match === undefined) {
    return <MatchDetailSkeleton />;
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

  // Pastilles = familles de marchés réellement présentes (regroupement bookmaker),
  // comme sur 888starz / 1xbet : « Corners », « Cartons jaunes », « Hors-jeu »…
  const categoryItems = [
    { key: "all", label: "Tous" },
    ...familyFilterItems(groups),
  ];

  const comboKeys = new Set(
    comboLegs
      .filter((l) => l.uid === `sport-${matchId}`)
      .map((l) => `${l.market}:${l.selection}`),
  );

  const comboSelectionFor = (g: MarketGroup, cell: MatchMarketCell) => ({
    uid: `sport-${matchId}`,
    kind: "sport" as const,
    matchId,
    matchSource: match?.source ?? "manual",
    title: match ? `${match.homeTeam} – ${match.awayTeam}` : "",
    homeTeam: match?.homeTeam ?? "",
    awayTeam: match?.awayTeam ?? "",
    homeLogo: match?.homeLogo,
    awayLogo: match?.awayLogo,
    league: match?.league ?? "",
    market: g.key,
    selection: cell.outcome.key,
    selectionLabel: cell.outcome.label,
    odds: cell.outcome.odds,
    startsAt: match?.startsAt ?? new Date().toISOString(),
    isLive: match?.status === "live",
  });

  /** Appui long : ajoute (ou retire) directement la sélection au coupon, comme dans l'app. */
  const handleLongPick = (g: MarketGroup, cell: MatchMarketCell) => {
    if (!match || suspended) return;
    const selection = comboSelectionFor(g, cell);
    const res = toggleComboLeg(selection);
    if (res === "full") {
      toast({ kind: "error", title: "Betslip complet" });
    } else if (res === "source_conflict") {
      toast({
        kind: "error",
        title: "Mélange interdit",
        description: "Impossible de mélanger match réel et match virtuel.",
      });
    } else if (res === "added" || res === "replaced") {
      toast({
        kind: "success",
        title:
          res === "replaced"
            ? "Sélection remplacée dans le coupon"
            : "Ajouté au coupon de pari",
        description: `${selection.title} · ${selection.selectionLabel}`,
      });
    } else if (res === "removed") {
      toast({ kind: "info", title: "Retiré du coupon" });
    }
  };

  const togglePin = (key: string) => {
    const next = pinnedMarkets.includes(key)
      ? pinnedMarkets.filter((k) => k !== key)
      : [...pinnedMarkets, key];
    setPinnedMarkets(next);
    savePinnedMarkets(next);
  };

  const handleShare = () => {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    if (typeof navigator !== "undefined" && navigator.share) {
      void navigator
        .share({
          title: `${match?.homeTeam} – ${match?.awayTeam} · Pulse Bet`,
          url,
        })
        .catch(() => undefined);
      return;
    }
    void navigator.clipboard
      ?.writeText(url)
      .then(() => toast({ kind: "success", title: "Lien du match copié" }))
      .catch(() => undefined);
  };

  const handlePick = (g: MarketGroup, cell: MatchMarketCell) => {
    if (!match) return;
    if (comboQuickMode) {
      const res = toggleComboLeg(comboSelectionFor(g, cell));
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
    <PullToRefresh onRefresh={fetchMatch} skeleton={<MatchDetailSkeleton />}>
      <div className="min-h-dvh w-full bg-[#f2f4f7]">
        <div className="relative mx-auto w-full max-w-[430px]">
          <MatchStickyHeader
            remeasureKey={`${topTab}-${category}-${groups.length}-${searchOpen ? 1 : 0}`}
          >
            <MatchHero
              match={match}
              tab={topTab}
              onChangeTab={setTopTab}
              onBack={goBack}
              onOpenBetslip={() => {
                triggerRouteLoader("/betslip");
                router.push("/betslip");
              }}
              onRefresh={() => void fetchMatch()}
              onShare={handleShare}
            />
            {loadingAdditionalMarkets ? (
              <div aria-hidden="true" className="flex h-12 items-center gap-2 bg-white px-3">
                {[0, 1, 2, 3].map((i) => <span key={i} className="h-7 w-16 animate-pulse rounded-full bg-[#e8eaee]" />)}
              </div>
            ) : categoryItems.length > 1 && (
              <MatchFilterPanel
                items={categoryItems}
                activeKey={category}
                onSelect={(key) => setCategory(key as SheetCategory)}
                search={search}
                searchOpen={searchOpen}
                onToggleSearch={() => setSearchOpen((v) => !v)}
                onChangeSearch={setSearch}
                onOpenGroups={() => setGroupsSheetOpen(true)}
              />
            )}
          </MatchStickyHeader>
          <MatchGroupsSheet
            open={groupsSheetOpen}
            items={categoryItems}
            activeKey={category}
            onSelect={(key) => setCategory(key as SheetCategory)}
            onClose={() => setGroupsSheetOpen(false)}
          />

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
            ) : filteredGroups.length === 0 ? (
              <div className="px-2 pt-2">
                <div className="rounded-2xl bg-white p-4 text-center">
                  <p className="font-display text-[12px] font-medium text-[#111827]">
                    {search.trim()
                      ? `Aucun marché ne correspond à « ${search.trim()} ».`
                      : "Aucun marché dans cette catégorie."}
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
                  matchId={match.id}
                  groups={filteredGroups}
                  suspended={marketsLocked}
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
                  pinnedKeys={pinnedMarkets}
                  onTogglePin={togglePin}
                  onToggle={(key) =>
                    setOpenMap((prev) => ({
                      ...prev,
                      [key]: !(category !== "all"
                        ? (prev[key] ?? true)
                        : Boolean(prev[key])),
                    }))
                  }
                  onPick={handlePick}
                  onLongPick={handleLongPick}
                />
              </>
            )}

            {topTab === "info" && loadingAdditionalMarkets && (
              <div role="status" className="mx-2 mt-2 rounded-2xl bg-white p-3">
                <p className="mb-2 text-xs text-[#6b7280]">Chargement des autres marchés…</p>
                <div aria-hidden="true" className="h-9 animate-pulse rounded-xl bg-[#e8eaee]" />
              </div>
            )}
            {topTab === "info" && additionalMarketsFailed && (
              <div role="alert" className="mx-2 mt-2 rounded-2xl bg-white p-3 text-xs text-[#6b7280]">
                Les autres marchés n’ont pas pu être chargés. {" "}
                <button type="button" className="font-semibold text-[#d92d3a]" onClick={() => void detailQuery.refetch()}>Réessayer</button>
              </div>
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
