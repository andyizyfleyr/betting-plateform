"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Layers,
  Lock,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api, type ClientPrediction } from "@/lib/api";
import { getCachedPrediction } from "@/lib/client-entity-cache";
import { getAdaptiveIntervalMs, useNetworkQuality } from "@/lib/network-saver";
import { PredictionBetModal } from "@/components/prediction-bet-modal";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import { useApp } from "@/components/providers";
import {
  forceRefreshPredictionsCatalog,
  usePredictionsCatalogQuery,
} from "@/lib/party-realtime";
import { cn, formatKickoff, formatOdds } from "@/lib/format";
import {
  isLiveQuestion,
  isPredictionBettingClosed,
} from "@/lib/prediction-live";
import { useComboLegs, useComboQuickMode, useComboStore } from "@/lib/combo-store";
import { PredictionSkeleton } from "@/components/pulse-skeleton";

const POLL_MS = 6_000;

export default function PredictionDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const paramPending = params?.id === undefined;
  const questionId = Number(params?.id);
  const invalidId =
    !paramPending && (!Number.isInteger(questionId) || questionId <= 0);

  const {
  oddsFormat,
  toast,
  } = useApp();
  const comboLegs = useComboLegs();
  const comboQuickMode = useComboQuickMode();
  const toggleComboLeg = useComboStore((s) => s.toggle);
  const { isOffline, isConstrained } = useNetworkQuality();
  const pollIntervalMs = getAdaptiveIntervalMs(POLL_MS, isConstrained);

  const [prevId, setPrevId] = useState(questionId);
  const [fetchedQuestion, setFetchedQuestion] = useState<
    ClientPrediction | null | undefined
  >(() =>
    paramPending
      ? undefined
      : invalidId
        ? null
        : (getCachedPrediction(questionId) ?? undefined)
  );
  const [activeSelection, setActiveSelection] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  if (questionId !== prevId) {
    setPrevId(questionId);
    setFetchedQuestion(
      paramPending
        ? undefined
        : invalidId
          ? null
          : (getCachedPrediction(questionId) ?? undefined)
    );
    setActiveSelection(null);
  }

  const catalogQuery = usePredictionsCatalogQuery();
  const catalogQuestions = catalogQuery.data?.questions;
  const fromCatalog = useMemo(
    () =>
      !invalidId && catalogQuestions
        ? (catalogQuestions.find((q) => q.id === questionId) ?? null)
        : undefined,
    [catalogQuestions, invalidId, questionId]
  );

  const fetchPrediction = useCallback(
    async (forceRefresh = false) => {
      if (invalidId || (isOffline && !forceRefresh)) return;
      if (typeof document !== "undefined" && document.hidden && !forceRefresh) {
        return;
      }
      try {
        const cat = forceRefresh
          ? await forceRefreshPredictionsCatalog(queryClient)
          : await api.predictionsCatalog();
        const found = cat.questions.find((q) => q.id === questionId) ?? null;
        setFetchedQuestion(found);
        setLoadError(null);
      } catch (e) {
        setFetchedQuestion((prev) => (prev === undefined ? null : prev));
        setLoadError(
          e instanceof Error ? e.message : "Impossible de charger ce marché."
        );
      }
    },
    [invalidId, isOffline, queryClient, questionId]
  );

  const question = fromCatalog !== undefined ? fromCatalog : fetchedQuestion;
  const isLive = question ? isLiveQuestion(question) : false;
  const bettingClosed = question ? isPredictionBettingClosed(question) : true;

  useEffect(() => {
    if (invalidId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchPrediction(false);
    // Polling y compris pendant le match : les paris y sont fermés,
    // mais la page doit passer seule à l'état résolu en fin de match.
    if (question && question.status !== "open") return;
    const id = setInterval(() => void fetchPrediction(false), pollIntervalMs);
    return () => clearInterval(id);
  }, [invalidId, fetchPrediction, question, pollIntervalMs]);

  const handlePullRefresh = useCallback(async () => {
    await fetchPrediction(true);
  }, [fetchPrediction]);

  const sortedOptions = useMemo(() => {
    if (!question) return [];
    const base =
      question.options && question.options.length >= 2
        ? [...question.options].sort((a, b) => a.odds - b.odds)
        : [
            { key: "yes", label: "Oui", odds: question.oddsYes },
            { key: "no", label: "Non", odds: question.oddsNo },
          ];
    const weights = base.map((o) => (o.odds > 0 ? 1 / o.odds : 0));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    return base.map((o, i) => ({
      ...o,
      sharePct: Math.round((weights[i] / sum) * 100),
    }));
  }, [question]);

  const comboPick = useMemo(
    () =>
      comboLegs.find((l) => l.uid === `pred-${questionId}`)?.selection ?? null,
    [comboLegs, questionId]
  );

  const pickOption = (optKey: string, optLabel: string, optOdds: number) => {
    if (!question || question.status !== "open" || bettingClosed) return;
    if (comboQuickMode) {
      const res = toggleComboLeg({
        uid: `pred-${question.id}`,
        kind: "prediction",
        questionId: question.id,
        title: question.question,
        league: question.category,
        market: "prediction",
        selection: optKey,
        selectionLabel: optLabel,
        odds: optOdds,
        startsAt: question.kickoffAt ?? question.resolvesAt,
      });
      if (res === "full") {
        toast({
          kind: "error",
          title: "Betslip complet",
        });
      }
      return;
    }
    setActiveSelection(optKey);
  };

  if (question === undefined && !loadError) {
    return <PredictionSkeleton count={1} />;
  }

  return (
    <PullToRefresh onRefresh={handlePullRefresh} skeleton={<PredictionSkeleton count={1} />}>
    <div className="mx-auto w-full max-w-[1600px] px-2 pb-6 pt-2 lg:px-0 lg:py-0">
      {/* En-tête compact en ligne */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (typeof window !== "undefined" && window.history.length > 1) {
                router.back();
              } else {
                triggerRouteLoader("/predictions");
                router.push("/predictions");
              }
            }}
            aria-label="Retour aux prédictions"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-ink ring-1 ring-edge active:scale-95 lg:h-9 lg:w-9"
          >
            <ArrowLeft className="h-3.5 w-3.5 lg:h-4 lg:w-4" strokeWidth={2.3} />
          </button>

          <div className="flex min-w-0 items-center gap-1.5">
            <TrendingUp
              className="h-3.5 w-3.5 shrink-0 text-betclic-red"
              strokeWidth={2.3}
            />
            <h1 className={cn("truncate font-display text-[11.5px] font-bold lg:text-[13.5px]", question ? "text-betclic-red" : "text-ink")}>
              {question?.category ?? "Prédiction"}
            </h1>
          </div>
        </div>

        {question && (
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 font-display text-[9.5px] font-semibold",
              question.status === "open" && isLive
                ? "bg-betclic-red/10 text-betclic-red"
                : question.status === "open"
                  ? "bg-win/12 text-win"
                  : question.status === "resolved"
                    ? "bg-ink text-white"
                    : "bg-elev text-mist"
            )}
          >
            {question.status === "open"
              ? isLive
                ? "En cours"
                : "Ouvert"
              : question.status === "resolved"
                ? "Résolu"
                : "Clôturé"}
          </span>
        )}
      </div>

      <div className="mt-2.5 lg:mt-4">
        {question === undefined ? (
          <PredictionSkeleton count={1} />
        ) : question === null ? (
          <div className="rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-4 text-center">
            <AlertTriangle className="mx-auto h-5 w-5 text-betclic-red" />
            <p className="mt-1.5 font-display text-[12px] font-semibold text-ink">
              {loadError ? "Connexion interrompue" : "Prédiction introuvable"}
            </p>
            <p className="mt-0.5 text-[10.5px] text-mist">
              {loadError ?? "Ce marché n'est plus disponible."}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => void fetchPrediction(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-elev px-3 py-1.5 font-display text-[10.5px] font-semibold text-ink"
              >
                <RefreshCw className="h-3 w-3" />
                Réessayer
              </button>
              <Link
                href="/predictions"
                className="btn-red rounded-lg px-3.5 py-1.5 text-[10.5px]"
              >
                Prédictions
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 lg:space-y-4">
            {/* Carte compacte de la question */}
            <section className="overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-3 lg:rounded-2xl lg:p-4">
              <div className="flex items-center justify-end text-[9.5px] font-semibold tabular-nums text-dim lg:text-[10px]">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {question.status === "resolved" && question.resolvedAt
                    ? `Résolu · ${formatKickoff(question.resolvedAt)}`
                    : isLive
                      ? "En cours · paris fermés au coup d'envoi"
                      : `Clôture · ${formatKickoff(question.kickoffAt ?? question.resolvesAt)}`}
                </span>
              </div>

              <h2 className="mt-1 font-display text-[12px] font-bold leading-snug text-ink lg:text-[13.5px]">
                {question.question}
              </h2>
              {question.status === "resolved" && question.evidence ? (
                <p className="mt-1.5 text-[10px] leading-relaxed text-mist lg:text-[11px]">
                  Source : {question.evidence}
                </p>
              ) : null}
            </section>

            {/* Issues compactes en une seule ligne chacune */}
            <section className="overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-3 lg:rounded-2xl lg:p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-[10px] font-bold uppercase tracking-wider text-mist">
                  Issues 
                </h3>
                {comboPick && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2 py-0.5 font-display text-[9.5px] font-semibold text-white">
                    <Layers className="h-2.5 w-2.5 text-betclic-red" />
                    Betslip
                  </span>
                )}
              </div>

              <div className="mt-2 space-y-1.5">
                {sortedOptions.map((opt) => {
                  const locked = bettingClosed;
                  const isWinner =
                    question.status === "resolved" &&
                    question.resolution === opt.key;
                  const inCombo = comboPick === opt.key;

                  return (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={locked}
                      onClick={() => pickOption(opt.key, opt.label, opt.odds)}
                      className={cn(
                        "relative flex min-h-[40px] w-full items-center justify-between gap-2 overflow-hidden rounded-lg border px-2.5 py-1.5 text-left transition-all active:scale-[0.99] lg:min-h-[46px] lg:rounded-xl lg:px-3.5 lg:py-2",
                        isWinner
                          ? "border-win/55 bg-win/10"
                          : inCombo
                            ? "border-ink bg-ink text-white ring-2 ring-betclic-red/35"
                            : "border-edge bg-elev/50 hover:border-betclic-red/40",
                        locked && !isWinner && "cursor-not-allowed opacity-75"
                      )}
                    >
                      <div
                        className={cn(
                          "pointer-events-none absolute inset-y-0 left-0",
                          isWinner
                            ? "bg-win/18"
                            : inCombo
                              ? "bg-white/10"
                              : "bg-betclic-red/[0.06]"
                        )}
                        style={{
                          width: `${Math.max(3, Math.min(100, opt.sharePct))}%`,
                        }}
                      />

                      <div className="relative flex min-w-0 flex-1 items-center gap-1.5">
                        <span
                          className={cn(
                            "truncate font-display text-[10.5px] font-semibold leading-snug lg:text-[11.5px]",
                            inCombo ? "text-white" : "text-ink"
                          )}
                        >
                          {opt.label}
                        </span>
                        <span
                          className={cn(
                            "shrink-0 text-[10px] font-semibold tabular-nums",
                            inCombo ? "text-white/75" : "text-dim"
                          )}
                        >
                          {opt.sharePct}%
                        </span>
                        {isWinner && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-win px-1.5 py-0.5 font-display text-[9px] font-semibold text-white">
                            <Check className="h-2.5 w-2.5" strokeWidth={3} />
                            Gagnant
                          </span>
                        )}
                      </div>

                      <div className="relative shrink-0">
                        {locked && !isWinner ? (
                          <Lock className="h-3.5 w-3.5 text-dim" />
                        ) : (
                          <span
                            className={cn(
                              "inline-flex min-w-[48px] justify-center rounded-md px-2 py-1 font-display text-[10.5px] font-semibold tabular-nums lg:min-w-[54px] lg:rounded-lg lg:text-[11px]",
                              inCombo
                                ? "bg-betclic-red text-white"
                                : "bg-white text-ink shadow-2xs"
                            )}
                          >
                            {formatOdds(opt.odds, oddsFormat)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </div>

      <PredictionBetModal
        question={question ?? null}
        selection={activeSelection}
        onClose={() => setActiveSelection(null)}
      />
    </div>
    </PullToRefresh>
  );
}
