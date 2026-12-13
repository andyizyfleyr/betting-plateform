"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Clock, RefreshCw, Search, TrendingUp, X } from "lucide-react";
import { api, type ClientPrediction, type PredictionOptionClient } from "@/lib/api";
import { rememberPredictions } from "@/lib/client-entity-cache";
import { CardOverlayLink } from "@/components/card-overlay-link";
import { PredictionBetModal } from "@/components/prediction-bet-modal";
import { FilterDropdownRow } from "@/components/filter-dropdown-row";
import {
  InfiniteScrollSentinel,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { PredictionSkeleton } from "@/components/pulse-skeleton";
import type { ComboSelection } from "@/components/combo-slip";
import {
  OddsTrendCorner,
  oddsTrendTextClass,
  useOddsTrend,
  useOddsDisplay,
} from "@/components/odds-trend-corner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApp } from "@/components/providers";
import {
  forceRefreshPredictionsCatalog,
  usePredictionsCatalogQuery,
} from "@/lib/party-realtime";
import { pulseQueryKeys } from "@/lib/query-client";
import { getAdaptiveIntervalMs, useNetworkQuality } from "@/lib/network-saver";
import { useLongPressOdds } from "@/lib/use-long-press-odds";
import { useComboIsIn, useComboQuickMode, useComboStore } from "@/lib/combo-store";
import { cn, eur, formatOdds, formatPlacedAt } from "@/lib/format";

const POLL_INTERVAL = 20_000;
const MAX_RETRIES = 3;
const RETRY_DELAY = 1_000;

type Category = "Tous" | "Sport" | "Actus" | "Crypto" | "Culture";
const CATEGORIES: Category[] = ["Tous", "Sport", "Actus", "Crypto", "Culture"];

type FormatFilter = "all" | "multi" | "binary";
type StatusTab = "open" | "resolved";

function isMultiChoiceQuestion(q: ClientPrediction): boolean {
  return Array.isArray(q.options) && q.options.length >= 2;
}

function formatResolves(iso: string, nowMs: number) {
  const diff = new Date(iso).getTime() - nowMs;
  if (diff <= 0) return "Clôturé";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `${Math.max(mins, 1)} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  if (days === 1) return "Demain";
  return `${days} j`;
}

export default function PredictionsPage() {
  const queryClient = useQueryClient();
  const { user, betsVersion, toast } = useApp();
  const comboQuickMode = useComboQuickMode();
  const toggleComboLeg = useComboStore((s) => s.toggle);
  const { isOffline } = useNetworkQuality();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [statusTab, setStatusTab] = useState<StatusTab>("open");
  const [category, setCategory] = useState<Category>("Tous");
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const [query, setQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [target, setTarget] = useState<{
    question: ClientPrediction;
    selection: string;
  } | null>(null);

  // 1) Catalogue public mutualisé via TanStack Query + invalidation temps réel PartyKit
  const catalogQuery = usePredictionsCatalogQuery();
  const catalogQuestions = useMemo(
    () => catalogQuery.data?.questions ?? (catalogQuery.isError ? [] : null),
    [catalogQuery.data, catalogQuery.isError]
  );
  const loadError =
    !catalogQuery.data && catalogQuery.error instanceof Error
      ? catalogQuery.error.message
      : catalogQuery.isError && !catalogQuery.data
        ? "Impossible de charger les prédictions pour le moment."
        : null;

  useEffect(() => {
    if (catalogQuery.dataUpdatedAt > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNowMs(Date.now());
    }
  }, [catalogQuery.dataUpdatedAt]);

  // 2) Calque privé joueur via TanStack Query (invalidé par PartyKit `user-<id>` + veille 10 s)
  const myBetsQuery = useQuery({
    queryKey: [...pulseQueryKeys.myPredictionBets(user?.id), betsVersion],
    queryFn: () => api.myPredictionBets(),
    enabled: Boolean(user) && !isOffline,
    staleTime: 3_000,
    refetchInterval: Boolean(user) && !isOffline ? 10_000 : false,
    refetchIntervalInBackground: false,
  });
  const myBetsMap = useMemo(
    () => myBetsQuery.data?.myBets ?? {},
    [myBetsQuery.data]
  );

  const handlePullRefresh = useCallback(async () => {
    // Refresh manuel : purge des ghosts (le serveur fait foi).
    openGhostRef.current = [];
    openPrevRef.current = [];
    await Promise.all([
      forceRefreshPredictionsCatalog(queryClient).catch(() =>
        catalogQuery.refetch()
      ),
      user
        ? api
            .myPredictionBets({ forceRefresh: true })
            .then((fresh) => {
              queryClient.setQueryData(
                [...pulseQueryKeys.myPredictionBets(user.id), betsVersion],
                fresh
              );
            })
            .catch(() => myBetsQuery.refetch())
        : Promise.resolve(),
    ]);
    setNowMs(Date.now());
  }, [betsVersion, catalogQuery, myBetsQuery, queryClient, user]);

  const questions = useMemo(() => {
    if (!catalogQuestions) return null;
    return catalogQuestions.map((q) => ({
      ...q,
      myBet: myBetsMap[q.id] ?? null,
    }));
  }, [catalogQuestions, myBetsMap]);

  const searchedQuestions = useMemo(() => {
    const all = questions ?? [];
    const qTrim = query.trim().toLowerCase();
    if (!qTrim) return all;
    return all.filter(
      (q) =>
        q.question.toLowerCase().includes(qTrim) ||
        q.category.toLowerCase().includes(qTrim) ||
        (q.options ?? []).some((o) => o.label.toLowerCase().includes(qTrim))
    );
  }, [questions, query]);

  const openList = useMemo(
    () => searchedQuestions.filter((q) => q.status === "open"),
    [searchedQuestions]
  );

  const resolvedList = useMemo(
    () =>
      searchedQuestions
        .filter((q) => q.status === "resolved")
        .sort(
          (a, b) =>
            new Date(b.resolvedAt ?? b.resolvesAt).getTime() -
            new Date(a.resolvedAt ?? a.resolvesAt).getTime()
        ),
    [searchedQuestions]
  );

  // Ghost-keep : une question qui passe de « Ouvertes » à « Résolues » reste
  // affichée sur l'onglet en cours jusqu'au changement d'onglet ou au
  // rafraîchissement manuel — pas de disparition brutale.
  const openGhostRef = useRef<(typeof openList)>([]);
  const openPrevRef = useRef<(typeof openList)>([]);
  const baseByStatus = useMemo(() => {
    if (statusTab !== "open") {
      openGhostRef.current = [];
      openPrevRef.current = [];
      return resolvedList;
    }
    const key = (q: (typeof openList)[number]) => String(q.id);
    const currentIds = new Set(openList.map(key));
    openGhostRef.current = openGhostRef.current.filter(
      (g) => !currentIds.has(key(g)),
    );
    for (const q of openPrevRef.current) {
      if (
        !currentIds.has(key(q)) &&
        !openGhostRef.current.some((g) => key(g) === key(q))
      ) {
        openGhostRef.current.push(q);
      }
    }
    openPrevRef.current = openList;
    return openGhostRef.current.length > 0
      ? [...openList, ...openGhostRef.current]
      : openList;
  }, [statusTab, openList, resolvedList]);

  const counts = useMemo(() => {
    const map: Record<Category, number> = {
      Tous: baseByStatus.length,
      Sport: 0,
      Actus: 0,
      Crypto: 0,
      Culture: 0,
    };
    for (const q of baseByStatus) {
      if (q.category in map) map[q.category as Category] += 1;
    }
    return map;
  }, [baseByStatus]);

  const categoryFiltered = useMemo(
    () => (category === "Tous" ? baseByStatus : baseByStatus.filter((q) => q.category === category)),
    [baseByStatus, category]
  );

  const multiCount = useMemo(
    () => categoryFiltered.filter(isMultiChoiceQuestion).length,
    [categoryFiltered]
  );
  const binaryCount = categoryFiltered.length - multiCount;

  const visibleQuestions = useMemo(() => {
    const byFormat =
      formatFilter === "multi"
        ? categoryFiltered.filter(isMultiChoiceQuestion)
        : formatFilter === "binary"
          ? categoryFiltered.filter((q) => !isMultiChoiceQuestion(q))
          : categoryFiltered;

    if (statusTab === "resolved") return byFormat;

    if (formatFilter === "all") {
      return [...byFormat].sort((a, b) => {
        const am = isMultiChoiceQuestion(a) ? 0 : 1;
        const bm = isMultiChoiceQuestion(b) ? 0 : 1;
        if (am !== bm) return am - bm;
        return new Date(a.resolvesAt).getTime() - new Date(b.resolvesAt).getTime();
      });
    }
    return byFormat;
  }, [categoryFiltered, formatFilter, statusTab]);

  const predictionsResetKey = `${statusTab}|${category}|${formatFilter}|${query
    .trim()
    .toLowerCase()}`;
  const predictionsBatch = useInfiniteBatch(
    visibleQuestions.length,
    predictionsResetKey
  );
  const pagedQuestions = useMemo(
    () => visibleQuestions.slice(0, predictionsBatch.visibleCount),
    [visibleQuestions, predictionsBatch.visibleCount]
  );

  const handleSelectOutcome = (
    q: ClientPrediction,
    selection: string,
    selectionLabel: string,
    odds: number
  ) => {
    const isDesktop =
      typeof window !== "undefined" && window.innerWidth >= 1024;
    if (comboQuickMode || isDesktop) {
      const res = toggleComboLeg({
        uid: `pred-${q.id}`,
        kind: "prediction",
        questionId: q.id,
        title: q.question,
        league: q.category,
        market: isMultiChoiceQuestion(q) ? "multichoice" : "yesno",
        selection,
        selectionLabel,
        odds,
        startsAt: q.resolvesAt,
      });
      if (res === "full") {
        toast({ kind: "error", title: "Combiné complet" });
      }
      return;
    }
    setTarget({ question: q, selection });
  };

  const toggleMobileSearch = () => {
    if (mobileSearchOpen) {
      setQuery("");
      setMobileSearchOpen(false);
    } else {
      setMobileSearchOpen(true);
      window.setTimeout(() => searchInputRef.current?.focus(), 30);
    }
  };

  if (questions === null && !loadError) {
    return <PredictionSkeleton />;
  }

  return (
    <PullToRefresh onRefresh={handlePullRefresh} haptics={user?.haptics} skeleton={<PredictionSkeleton />}>
    <div className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-1.5 lg:px-0 lg:py-0">
      {/* Barre de recherche mobile dépliable au clic sur la loupe */}
      {(mobileSearchOpen || query) && (
        <div className="mt-2.5 flex h-10 items-center gap-2 rounded-xl border border-edge bg-white px-3 lg:hidden">
          <Search className="h-4 w-4 shrink-0 text-dim" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher une question ou un candidat…"
            className="w-full bg-transparent text-[11.5px] text-ink outline-none placeholder:text-dim"
          />
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setMobileSearchOpen(false);
            }}
            aria-label="Fermer la recherche"
            className="text-dim active:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Section des filtres : onglets Statut TOUJOURS visibles + chips
          Catégorie/Format (menus déroulants existants) + recherche.
          Carte blanche collante sous la topbar. */}
      <div className="sticky top-[48px] z-30 -mx-2 bg-deep/95 px-2 pb-1.5 pt-2 backdrop-blur-md lg:top-[52px] lg:mx-0 lg:px-0">
        <div className="rounded-2xl border border-edge bg-white p-1.5 shadow-xs lg:p-2">
          <FilterDropdownRow
            sticky={false}
            bleedHorizontal={false}
            dense
            compactMobile
            className="py-0"
            before={
              <div
                role="tablist"
                aria-label="Statut des prédictions"
                className="flex shrink-0 gap-1.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "open"}
                  onClick={() => setStatusTab("open")}
                  className={cn(
                    "h-8 shrink-0 rounded-full px-3 text-[11.5px] font-semibold whitespace-nowrap transition-all active:scale-[0.98] lg:h-9",
                    statusTab === "open"
                      ? "bg-betclic-red text-white shadow-[0_4px_12px_rgba(225,0,20,0.35)]"
                      : "bg-[#e7e9ed] text-[#374151] hover:bg-[#dde0e6]"
                  )}
                >
                  Ouvertes
                  {questions !== null && (
                    <span className="ml-1 font-medium tabular-nums opacity-85">
                      {openList.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === "resolved"}
                  onClick={() => setStatusTab("resolved")}
                  className={cn(
                    "h-8 shrink-0 rounded-full px-3 text-[11.5px] font-semibold whitespace-nowrap transition-all active:scale-[0.98] lg:h-9",
                    statusTab === "resolved"
                      ? "bg-betclic-red text-white shadow-[0_4px_12px_rgba(225,0,20,0.35)]"
                      : "bg-[#e7e9ed] text-[#374151] hover:bg-[#dde0e6]"
                  )}
                >
                  Résolues
                  {questions !== null && (
                    <span className="ml-1 font-medium tabular-nums opacity-85">
                      {resolvedList.length}
                    </span>
                  )}
                </button>
              </div>
            }
            filters={[
              {
                id: "category",
                placeholder: "Catégorie",
                value: category,
                defaultValue: "Tous",
                onChange: setCategory,
                options: CATEGORIES.map((c) => ({
                  value: c,
                  label: c,
                  count: questions !== null ? counts[c] : undefined,
                })),
              },
              {
                id: "format",
                placeholder: "Format",
                value: formatFilter,
                defaultValue: "all",
                onChange: setFormatFilter,
                options: [
                  {
                    value: "all",
                    label: "Tous formats",
                    count:
                      questions !== null ? categoryFiltered.length : undefined,
                  },
                  {
                    value: "multi",
                    label: "Choix multiples",
                    count: questions !== null ? multiCount : undefined,
                  },
                  {
                    value: "binary",
                    label: "Oui / Non",
                    count: questions !== null ? binaryCount : undefined,
                  },
                ],
              },
            ]}
            trailing={
              <>
                {(statusTab !== "open" ||
                  category !== "Tous" ||
                  formatFilter !== "all") && (
                  <button
                    type="button"
                    onClick={() => {
                      setStatusTab("open");
                      setCategory("Tous");
                      setFormatFilter("all");
                    }}
                    className="h-8 shrink-0 rounded-full border-0 px-3 text-[11px] font-medium whitespace-nowrap text-betclic-red transition-colors hover:bg-betclic-red/8 active:scale-[0.98] lg:h-9"
                  >
                    Réinitialiser
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleMobileSearch}
                  aria-label={
                    mobileSearchOpen ? "Fermer la recherche" : "Rechercher une prédiction"
                  }
                  className={cn(
                    "grid h-8.5 w-8.5 shrink-0 place-items-center rounded-full transition-colors active:scale-95 lg:hidden",
                    mobileSearchOpen || query
                      ? "bg-betclic-red text-white"
                      : "bg-elev text-ink"
                  )}
                >
                  {mobileSearchOpen ? (
                    <X className="h-4 w-4" strokeWidth={2.3} />
                  ) : (
                    <Search className="h-4 w-4" strokeWidth={2.2} />
                  )}
                </button>
                <div className="hidden h-9 items-center gap-2 rounded-xl border border-edge bg-white px-3 lg:flex lg:w-[260px] xl:w-[300px]">
                  <Search className="h-4 w-4 shrink-0 text-dim" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Rechercher une question ou un candidat…"
                    className="w-full bg-transparent text-[11.5px] text-ink outline-none placeholder:text-dim"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Effacer la recherche"
                      className="text-dim hover:text-ink"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </>
            }
          />
        </div>
      </div>

      {/* Liste des questions */}
      {questions === null ? (
        <PredictionSkeleton count={1} />
      ) : loadError && (questions?.length ?? 0) === 0 ? (
        <div className="mt-8 flex flex-col items-center rounded-2xl border border-amber-500/30 bg-white p-5 text-center shadow-xs">
          <div className="grid h-12 w-12 place-items-center rounded-full bg-amber-500/12 text-amber-600">
            <AlertTriangle className="h-5 w-5" strokeWidth={2.1} />
          </div>
          <p className="mt-3 font-display text-[12px] font-semibold text-ink">
            Connexion au serveur interrompue
          </p>
          <p className="mt-1 max-w-[330px] text-[11px] leading-relaxed text-mist">
            {loadError}
          </p>
          <button
            type="button"
            onClick={() => {
              void catalogQuery.refetch();
              if (user) void myBetsQuery.refetch();
            }}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-full bg-betclic-red px-4 font-display text-[11px] font-semibold text-white shadow-xs active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.3} />
            Réessayer
          </button>
        </div>
      ) : visibleQuestions.length === 0 ? (
        <div className="mt-12 flex flex-col items-center text-center">
          <div className="grid h-14 w-14 place-items-center rounded-full border border-[#e6e8ee] bg-white text-dim shadow-[0_1px_2px_rgba(17,24,39,0.05)]">
            <TrendingUp className="h-5 w-5" strokeWidth={1.9} />
          </div>
          <p className="mt-3 font-display text-[12px] font-semibold text-ink">
            {statusTab === "resolved"
              ? "Aucune prédiction résolue dans ce filtre"
              : "Aucune prédiction disponible"}
          </p>
          <p className="mt-1 text-[11px] text-dim">
            Modifiez ou réinitialisez les filtres pour élargir les résultats.
          </p>
        </div>
      ) : statusTab === "resolved" ? (
        <>
          <div className="grid grid-cols-1 items-start gap-3">
            {pagedQuestions.map((q) => (
              <ResolvedQuestionCard key={q.id} q={q} />
            ))}
          </div>
          <InfiniteScrollSentinel
            hasMore={predictionsBatch.hasMore}
            isLoadingMore={predictionsBatch.isLoadingMore}
            onLoadMore={predictionsBatch.loadMore}
          />
        </>
      ) : (
        <>
          <div className="grid grid-cols-1 items-start gap-3">
            {pagedQuestions.map((q) =>
              isMultiChoiceQuestion(q) && q.options ? (
                <MultiChoiceQuestionCard
                  key={q.id}
                  q={q}
                  options={q.options}
                  nowMs={nowMs}
                  onSelect={(selection, label, odds) =>
                    handleSelectOutcome(q, selection, label, odds)
                  }
                />
              ) : (
                <BinaryQuestionCard
                  key={q.id}
                  q={q}
                  nowMs={nowMs}
                  onSelect={(selection) =>
                    handleSelectOutcome(
                      q,
                      selection,
                      selection === "yes" ? "Oui" : "Non",
                      selection === "yes" ? q.oddsYes : q.oddsNo
                    )
                  }
                />
              )
            )}
          </div>
          <InfiniteScrollSentinel
            hasMore={predictionsBatch.hasMore}
            isLoadingMore={predictionsBatch.isLoadingMore}
            onLoadMore={predictionsBatch.loadMore}
          />
        </>
      )}

      <PredictionBetModal
        question={target?.question ?? null}
        selection={target?.selection ?? null}
        onClose={() => setTarget(null)}
      />
    </div>
    </PullToRefresh>
  );
}

function ResolvedQuestionCard({ q }: { q: ClientPrediction }) {
  const { oddsFormat } = useApp();
  const winner = useMemo(() => {
    if (Array.isArray(q.options) && q.options.length >= 2) {
      const opt = q.options.find((o) => o.key === q.resolution);
      return { label: opt?.label ?? q.resolution ?? "Résolu", odds: opt?.odds ?? null };
    }
    return {
      label: q.resolution === "yes" ? "Oui" : "Non",
      odds: q.resolution === "yes" ? q.oddsYes : q.oddsNo,
    };
  }, [q]);

  return (
    <article className="relative cursor-pointer overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white p-3.5 transition-all hover:shadow-[0_16px_32px_-10px_rgba(17,24,39,0.16)] active:scale-[0.995]">
      <CardOverlayLink
        href={`/predictions/${q.id}`}
        label={q.question}
        onBeforeNavigate={() => rememberPredictions([q])}
      />
      <div className="pointer-events-none relative z-[1] flex items-center justify-between gap-2 text-[10px]">
        <span className="rounded-md bg-betclic-red/10 px-2 py-0.5 font-display text-[9.5px] font-semibold uppercase text-betclic-red">
          {q.category}
        </span>
        <span className="text-dim">
          {q.resolvedAt ? `Résolu · ${formatPlacedAt(q.resolvedAt)}` : "Résolu"}
        </span>
      </div>
      <p className="pointer-events-none relative z-[1] mt-1.5 block font-display text-[10.5px] font-semibold leading-snug text-ink">
        {q.question}
      </p>
      <div className="pointer-events-none relative z-[1] mt-2.5 flex items-center justify-between rounded-xl border border-win/25 bg-win/10 px-3 py-2">
        <span className="inline-flex items-center gap-1.5 font-display text-[11px] font-semibold text-win">
          <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          Issue gagnante: {winner.label}
        </span>
        {winner.odds != null && (
          <span className="font-display text-[11px] font-semibold tabular-nums text-win">
            {formatOdds(winner.odds, oddsFormat)}
          </span>
        )}
      </div>
    </article>
  );
}

function MultiChoiceQuestionCard({
  q,
  options,
  nowMs,
  onSelect,
}: {
  q: ClientPrediction;
  options: PredictionOptionClient[];
  nowMs: number;
  onSelect: (selection: string, label: string, odds: number) => void;
}) {
  const { oddsFormat } = useApp();
  const isInCombo = useComboIsIn();
  const expired = new Date(q.resolvesAt).getTime() <= nowMs;
  const comboUid = `pred-${q.id}`;

  const sortedOptions = useMemo(
    () => [...options].sort((a, b) => a.odds - b.odds),
    [options]
  );

  const [expanded, setExpanded] = useState(false);
  const hasMoreOptions = sortedOptions.length > 2;
  const displayed = expanded || !hasMoreOptions ? sortedOptions : sortedOptions.slice(0, 2);

  const probs = useMemo(() => {
    const weights = sortedOptions.map((o) => (o.odds > 0 ? 1 / o.odds : 0));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const map = new Map<string, number>();
    sortedOptions.forEach((o, i) => {
      map.set(o.key, Math.round((weights[i] / sum) * 100));
    });
    return map;
  }, [sortedOptions]);

  const myBetLabel = useMemo(() => {
    if (!q.myBet) return null;
    if (q.myBet.selectionLabel) return q.myBet.selectionLabel;
    return sortedOptions.find((o) => o.key === q.myBet?.selection)?.label ?? q.myBet.selection;
  }, [q.myBet, sortedOptions]);

  return (
    <article
      className={cn(
        "relative cursor-pointer overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white p-3.5 transition-all hover:shadow-[0_16px_32px_-10px_rgba(17,24,39,0.16)] active:scale-[0.995]",
        expired && "opacity-70"
      )}
    >
      <CardOverlayLink
        href={`/predictions/${q.id}`}
        label={q.question}
        onBeforeNavigate={() => rememberPredictions([q])}
      />

      <div className="pointer-events-none relative z-[1] flex items-center justify-between gap-2 text-[10px]">
        <span className="shrink-0 rounded-md bg-betclic-red/10 px-2 py-0.5 font-display text-[9.5px] font-semibold uppercase text-betclic-red">
          {q.category}
        </span>
        <span className="flex shrink-0 items-center gap-1 font-semibold text-dim">
          <Clock className="h-3 w-3" strokeWidth={2.2} />
          {expired ? "Clos" : formatResolves(q.resolvesAt, nowMs)}
        </span>
      </div>

      <p className="pointer-events-none relative z-[1] mt-1.5 block font-display text-[10.5px] font-semibold leading-snug text-ink">
        {q.question}
      </p>

      {q.myBet && myBetLabel && (
        <p className="pointer-events-none relative z-[1] mt-2 rounded-lg bg-betclic-red/8 px-2.5 py-1 text-[10px] font-semibold text-betclic-red">
          Votre mise: {myBetLabel} · {eur(q.myBet.stake)}
        </p>
      )}

      <div className="pointer-events-auto relative z-10 mt-2 flex flex-col gap-1">
        {displayed.map((opt) => {
          const pct = probs.get(opt.key) ?? 0;
          const selected = q.myBet?.selection === opt.key;
          const inCombo = isInCombo(comboUid, "multichoice", opt.key);
          const comboSel: ComboSelection = {
            uid: comboUid,
            kind: "prediction",
            questionId: q.id,
            title: q.question,
            league: q.category,
            market: "multichoice",
            selection: opt.key,
            selectionLabel: opt.label,
            odds: opt.odds,
            startsAt: q.resolvesAt,
          };
          return (
            <MultiOptionButton
              key={opt.key}
              opt={opt}
              pct={pct}
              expired={expired}
              selected={selected}
              inCombo={inCombo}
              oddsFormat={oddsFormat}
              comboSelection={comboSel}
              onSelect={() => onSelect(opt.key, opt.label, opt.odds)}
            />
          );
        })}
      </div>

      {hasMoreOptions && (
        <button
          type="button"
          onClick={() => setExpanded((s) => !s)}
          className="pointer-events-auto relative z-10 mt-1.5 flex h-7 w-full items-center justify-center gap-1.5 rounded-lg bg-elev/80 font-display text-[10px] font-semibold text-ink transition-colors hover:bg-elev active:scale-[0.99]"
        >
          <span>
            {expanded
              ? "Voir moins"
              : `Voir tout`}
          </span>
          <ChevronDown
            className={cn("h-4 w-4 text-mist transition-transform duration-150", expanded && "rotate-180")}
            strokeWidth={2.3}
          />
        </button>
      )}
    </article>
  );
}

function BinaryQuestionCard({
  q,
  nowMs,
  onSelect,
}: {
  q: ClientPrediction;
  nowMs: number;
  onSelect: (selection: "yes" | "no") => void;
}) {
  const { oddsFormat } = useApp();
  const isInCombo = useComboIsIn();
  const expired = new Date(q.resolvesAt).getTime() <= nowMs;
  const comboUid = `pred-${q.id}`;

  return (
    <article
      className={cn(
        "relative cursor-pointer overflow-hidden rounded-2xl border border-[#e6e8ee] bg-white p-3.5 transition-all hover:shadow-[0_16px_32px_-10px_rgba(17,24,39,0.16)] active:scale-[0.995]",
        expired && "opacity-70"
      )}
    >
      <CardOverlayLink
        href={`/predictions/${q.id}`}
        label={q.question}
        onBeforeNavigate={() => rememberPredictions([q])}
      />

      <div className="pointer-events-none relative z-[1] flex items-center justify-between gap-2 text-[10px]">
        <span className="shrink-0 rounded-md bg-betclic-red/10 px-2 py-0.5 font-display text-[9.5px] font-semibold uppercase text-betclic-red">
          {q.category}
        </span>
        <span className="flex shrink-0 items-center gap-1 font-semibold text-dim">
          <Clock className="h-3 w-3" strokeWidth={2.2} />
          {expired ? "Clos" : formatResolves(q.resolvesAt, nowMs)}
        </span>
      </div>

      <p className="pointer-events-none relative z-[1] mt-1.5 block font-display text-[10.5px] font-semibold leading-snug text-ink">
        {q.question}
      </p>

      {q.myBet && (
        <p className="pointer-events-none relative z-[1] mt-2 rounded-lg bg-betclic-red/8 px-2.5 py-1 text-[10px] font-semibold text-betclic-red">
          Votre mise: {q.myBet.selection === "yes" ? "Oui" : "Non"} · {eur(q.myBet.stake)}
        </p>
      )}

      <div className="pointer-events-auto relative z-10 mt-2 grid grid-cols-2 gap-1.5">
        <SideButton
          label="Oui"
          odds={q.oddsYes}
          oddsFormat={oddsFormat}
          onClick={expired ? undefined : () => onSelect("yes")}
          disabled={expired}
          selected={q.myBet?.selection === "yes"}
          inCombo={isInCombo(comboUid, "yesno", "yes")}
          comboSelection={{
            uid: comboUid,
            kind: "prediction",
            questionId: q.id,
            title: q.question,
            league: q.category,
            market: "yesno",
            selection: "yes",
            selectionLabel: "Oui",
            odds: q.oddsYes,
            startsAt: q.resolvesAt,
          }}
        />
        <SideButton
          label="Non"
          odds={q.oddsNo}
          oddsFormat={oddsFormat}
          onClick={expired ? undefined : () => onSelect("no")}
          disabled={expired}
          selected={q.myBet?.selection === "no"}
          inCombo={isInCombo(comboUid, "yesno", "no")}
          comboSelection={{
            uid: comboUid,
            kind: "prediction",
            questionId: q.id,
            title: q.question,
            league: q.category,
            market: "yesno",
            selection: "no",
            selectionLabel: "Non",
            odds: q.oddsNo,
            startsAt: q.resolvesAt,
          }}
        />
      </div>
    </article>
  );
}

function MultiOptionButton({
  opt,
  pct,
  expired,
  selected,
  inCombo,
  oddsFormat,
  comboSelection,
  onSelect,
}: {
  opt: PredictionOptionClient;
  pct: number;
  expired: boolean;
  selected: boolean;
  inCombo: boolean;
  oddsFormat: "decimal" | "fractional";
  comboSelection: ComboSelection;
  onSelect: () => void;
}) {
  const { shown, trend } = useOddsDisplay(opt.odds);
  const { pressing, handlers, style } = useLongPressOdds({
    disabled: expired,
    comboSelection,
    onTap: () => onSelect(),
  });

  return (
    <button
      type="button"
      disabled={expired}
      {...handlers}
      style={style}
      className={cn(
        "relative flex min-h-[34px] w-full items-center justify-between gap-2 overflow-hidden rounded-lg border px-2.5 py-1 text-left transition-colors",
        inCombo
          ? "border-ink bg-ink text-white ring-2 ring-betclic-red/35"
          : selected
            ? "border-betclic-red bg-betclic-red/[0.06]"
            : "border-edge bg-elev/55 active:bg-elev",
        pressing && !expired && "ring-2 ring-betclic-red/50",
        expired && "cursor-not-allowed"
      )}
    >
      {!inCombo && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 transition-all duration-300",
            selected ? "bg-betclic-red/12" : "bg-ink/[0.045]"
          )}
          style={{ width: `${Math.max(pct, 4)}%` }}
        />
      )}

      <span className="relative z-10 flex min-w-0 items-center gap-1.5">
        {(selected || inCombo) && (
          <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-betclic-red text-white">
            <Check className="h-2.5 w-2.5" strokeWidth={3} />
          </span>
        )}
        <span
          className={cn(
            "truncate font-display text-[10.5px] font-semibold",
            inCombo ? "text-white" : "text-ink"
          )}
        >
          {opt.label}
        </span>
      </span>

      <span className="relative z-10 flex shrink-0 items-center gap-2">
        <span
          className={cn(
            "text-[9.5px] font-semibold tabular-nums",
            inCombo ? "text-white/75" : "text-dim"
          )}
        >
          {pct}%
        </span>
        <span
          className={cn(
            "relative min-w-[46px] rounded-md px-2 py-0.5 text-center font-display text-[10px] font-semibold tabular-nums transition-colors duration-200",
            selected || inCombo
              ? cn("bg-betclic-red", oddsTrendTextClass(trend, true))
              : cn(
                  "bg-white shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-edge",
                  oddsTrendTextClass(trend)
                )
          )}
        >
          {!expired && <OddsTrendCorner trend={trend} inverted={selected || inCombo} />}
          {formatOdds(shown, oddsFormat)}
        </span>
      </span>
    </button>
  );
}

function SideButton({
  label,
  odds,
  oddsFormat,
  onClick,
  disabled,
  selected,
  inCombo,
  comboSelection,
}: {
  label: string;
  odds: number;
  oddsFormat: "decimal" | "fractional";
  onClick?: () => void;
  disabled?: boolean;
  selected?: boolean;
  inCombo?: boolean;
  comboSelection: ComboSelection;
}) {
  const active = selected || inCombo;
  const { shown, trend } = useOddsDisplay(odds);
  const { pressing, handlers, style } = useLongPressOdds({
    disabled: Boolean(disabled),
    comboSelection,
    onTap: () => onClick?.(),
  });

  return (
    <button
      type="button"
      disabled={disabled}
      {...handlers}
      style={style}
      className={cn(
        "relative flex h-9 items-center justify-between rounded-lg border px-2.5 transition-colors",
        selected
          ? "border-betclic-red bg-betclic-red text-white"
          : inCombo
            ? "border-ink bg-ink text-white ring-2 ring-betclic-red/35"
            : "border-edge bg-elev text-ink active:bg-edge/60",
        pressing && !disabled && "ring-2 ring-betclic-red/50",
        disabled && "cursor-not-allowed"
      )}
    >
      {!disabled && <OddsTrendCorner trend={trend} inverted={active} />}
      <span
        className={cn(
          "text-[10.5px] font-semibold",
          active ? "text-white" : "text-mist"
        )}
      >
        {label}
      </span>
      <span
        className={cn(
          "font-display text-[10.5px] font-semibold tabular-nums transition-colors duration-200",
          oddsTrendTextClass(trend, active)
        )}
      >
        {formatOdds(shown, oddsFormat)}
      </span>
    </button>
  );
}
