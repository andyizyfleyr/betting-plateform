"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
} from "lucide-react";
import { api, type ClientMatch, type ClientMatchHistoryItem } from "@/lib/api";
import { getCachedMatchHistoryItem } from "@/lib/client-entity-cache";
import { sanitizeMatchEvents } from "@/lib/match-events";
import { useApp } from "@/components/providers";
import {
  MatchHero,
  MatchStickyHeader,
  type MatchHeroTab,
} from "@/components/match-hero";
import {
  hasAnyRealStats,
  RealMatchStatsCard,
} from "@/components/real-match-stats-card";
import { SportIcon } from "@/components/sport-icon";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import { cn, formatKickoff, formatOdds } from "@/lib/format";

export default function ResultDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const paramPending = params?.id === undefined;
  const matchId = Number(params?.id);
  const invalidId =
    !paramPending && (!Number.isInteger(matchId) || matchId <= 0);
  const { oddsFormat } = useApp();

  const [prevId, setPrevId] = useState(matchId);
  const [topTab, setTopTab] = useState<MatchHeroTab>("info");
  const [item, setItem] = useState<ClientMatchHistoryItem | null | undefined>(
    () =>
      paramPending
        ? undefined
        : invalidId
          ? null
          : (getCachedMatchHistoryItem(matchId) ?? undefined),
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  if (matchId !== prevId) {
    setPrevId(matchId);
    setTopTab("info");
    setItem(
      paramPending
        ? undefined
        : invalidId
          ? null
          : (getCachedMatchHistoryItem(matchId) ?? undefined),
    );
  }

  const fetchResult = useCallback(
    async (forceRefresh = false) => {
      if (invalidId) return;
      try {
        const base = await api.matchHistory(undefined, { forceRefresh });
        const inBase = base.matches.find((m) => m.id === matchId) ?? null;
        if (inBase) {
          setItem(inBase);
          setLoadError(null);
          return;
        }
        const focused = await api.matchHistory(matchId, { forceRefresh });
        setItem(focused.focusedMatch ?? null);
        setLoadError(null);
      } catch (e) {
        setItem((prev) => (prev === undefined ? null : prev));
        setLoadError(
          e instanceof Error ? e.message : "Impossible de charger ce résultat.",
        );
      }
    },
    [invalidId, matchId],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchResult(false);
    if (item?.status === "finished") return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetchResult(false);
    }, 5_000);
    return () => clearInterval(id);
  }, [fetchResult, item?.status]);

  const handlePullRefresh = useCallback(async () => {
    await fetchResult(true);
  }, [fetchResult]);

  const goBack = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      triggerRouteLoader("/resultats");
      router.push("/resultats");
    }
  }, [router]);

  // Le hero de la fiche match est réutilisé tel quel : on lui projette le résultat archivé.
  const heroMatch = useMemo<ClientMatch | null>(() => {
    if (!item) return null;
    return {
      id: item.id,
      sport: item.sport,
      league: item.league,
      source: item.source,
      homeTeam: item.homeTeam,
      awayTeam: item.awayTeam,
      homeLogo: item.homeLogo ?? null,
      awayLogo: item.awayLogo ?? null,
      homeScore: item.homeScore,
      awayScore: item.awayScore,
      htHomeScore: item.htHome,
      htAwayScore: item.htAway,
      status: item.status,
      minute: item.minute,
      startsAt: item.startsAt,
      finishedAt: item.finishedAt ?? null,
      oddsHome: item.oddsHome,
      oddsDraw: item.oddsDraw,
      oddsAway: item.oddsAway,
      suspended: false,
      events: item.events,
      realStats: item.realStats ?? null,
      telemetry: item.telemetry,
      markets: [],
    };
  }, [item]);

  const cleanEvents = useMemo(
    () => (item ? sanitizeMatchEvents(item.events) : []),
    [item],
  );

  const settledSummary = useMemo(() => {
    if (!item) return [];
    const hs = item.homeScore ?? 0;
    const as = item.awayScore ?? 0;
    const total = hs + as;
    const btts = hs > 0 && as > 0;
    const doubleChance =
      item.winnerCode === "V1"
        ? "1X & 12"
        : item.winnerCode === "V2"
          ? "12 & 2X"
          : "1X & 2X";
    return [
      { label: "Double chance", value: doubleChance },
      {
        label: "Total 2.5",
        value: total >= 3 ? `TP 2.5` : `TM 2.5`,
      },
      {
        label: "Les 2 marquent",
        value: btts ? "Oui" : "Non",
      },
      ...(item.htWinnerCode && item.winnerCode
        ? [
            {
              label: "MT-Fin",
              value: `${item.htWinnerCode}-${item.winnerCode}`,
            },
          ]
        : []),
    ];
  }, [item]);

  if (item === undefined && !loadError) {
    return <PulseFlashLoader />;
  }

  const dateLabel = item
    ? `Officiel FT · ${formatKickoff(item.finishedAt ?? item.startsAt)}`
    : "";

  return (
    <PullToRefresh onRefresh={handlePullRefresh}>
      <div
        className="min-h-dvh w-full bg-[#f2f4f7]"
        style={{ fontFamily: 'Roboto, "Segoe UI", Arial, sans-serif' }}
      >
        <div className="relative mx-auto w-full max-w-[430px]">
          {item && heroMatch ? (
            <>
              <MatchStickyHeader remeasureKey={`${topTab}-${item.id}`}>
                <MatchHero
                  match={heroMatch}
                  tab={topTab}
                  onChangeTab={setTopTab}
                  onBack={goBack}
                  dateLabel={dateLabel}
                  onRefresh={() => void fetchResult(true)}
                  onShare={() => {
                    if (typeof window === "undefined") return;
                    void navigator.share?.({ url: window.location.href });
                  }}
                />
              </MatchStickyHeader>

              {/* Hauteur du bottom-nav mobile : rien de plus, donc aucun vide en bas. */}
              <div className="pb-[calc(59px+env(safe-area-inset-bottom,0px))] lg:pb-0">
                {topTab === "diffusion" ? (
                  <div className="space-y-2 px-2 pt-2">
                    {item.source === "manual" &&
                      hasAnyRealStats(item.realStats) && (
                        <RealMatchStatsCard
                          stats={item.realStats}
                          homeTeam={item.homeTeam}
                          awayTeam={item.awayTeam}
                          homeLogo={item.homeLogo}
                          awayLogo={item.awayLogo}
                          htHomeScore={item.htHome}
                          htAwayScore={item.htAway}
                          compact
                        />
                      )}

                    {item.source !== "manual" && item.telemetry && (
                      <section className="rounded-2xl bg-white p-3">
                        <h2 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                          Statistiques
                        </h2>
                        <div className="mt-2 space-y-1">
                          {[
                            {
                              label: "Possession",
                              left: `${item.telemetry.possessionHome}%`,
                              right: `${item.telemetry.possessionAway}%`,
                            },
                            {
                              label: "xG",
                              left: item.telemetry.xgHome.toFixed(2),
                              right: item.telemetry.xgAway.toFixed(2),
                            },
                            {
                              label: "Tirs (cadrés)",
                              left: `${item.telemetry.shotsTotalHome} (${item.telemetry.shotsOnTargetHome})`,
                              right: `${item.telemetry.shotsTotalAway} (${item.telemetry.shotsOnTargetAway})`,
                            },
                            {
                              label: "Corners",
                              left: String(item.telemetry.cornersHome),
                              right: String(item.telemetry.cornersAway),
                            },
                            {
                              label: "Attaques dang.",
                              left: String(item.telemetry.dangerousAttacksHome),
                              right: String(
                                item.telemetry.dangerousAttacksAway,
                              ),
                            },
                          ].map((s) => (
                            <div
                              key={s.label}
                              className="flex items-center justify-between rounded-xl bg-[#f4f5f7] px-2.5 py-1.5"
                            >
                              <span className="font-display text-[12px] font-medium tabular-nums text-[#111827]">
                                {s.left}
                              </span>
                              <span className="text-[10.5px] font-medium text-[#6b7280]">
                                {s.label}
                              </span>
                              <span className="font-display text-[12px] font-medium tabular-nums text-[#111827]">
                                {s.right}
                              </span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {cleanEvents.length > 0 && (
                      <section className="rounded-2xl bg-white p-3">
                        <h2 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                          Faits de match
                        </h2>
                        <div className="mt-1.5 divide-y divide-[#eef0f4]">
                          {cleanEvents.map((ev, idx) => (
                            <div
                              key={`${ev.minute}-${ev.type}-${idx}`}
                              className="flex items-center justify-between gap-2 py-[7px] text-[12px]"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="inline-flex min-w-[30px] justify-center rounded-md bg-[#eceef2] px-1 py-0.5 font-display text-[10.5px] font-medium tabular-nums text-[#111]">
                                  {ev.minute}&apos;
                                </span>
                                <span className="text-[11px]">
                                  {ev.type === "goal"
                                    ? "⚽"
                                    : ev.type === "red"
                                      ? "🟥"
                                      : "🟨"}
                                </span>
                                <span className="truncate font-medium text-[#111]">
                                  {ev.player}
                                </span>
                              </div>
                              <span className="shrink-0 truncate text-[10.5px] text-[#6b7280]">
                                {ev.team === "home"
                                  ? item.homeTeam
                                  : item.awayTeam}
                              </span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {!(
                      item.source === "manual" &&
                      hasAnyRealStats(item.realStats)
                    ) &&
                      !(item.source !== "manual" && item.telemetry) &&
                      cleanEvents.length === 0 && (
                        <section className="rounded-2xl bg-white p-4 text-center">
                          <p className="font-display text-[12px] font-medium text-[#111827]">
                            Statistiques indisponibles pour cette rencontre.
                          </p>
                        </section>
                      )}
                  </div>
                ) : (
                  <div className="space-y-2 px-2 pt-2">
                    {/* Cotes 1X2 de clôture (dernier prix marché ouvert) */}
                    <section className="rounded-2xl bg-white p-3">
                      <h2 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                        Cotes de clôture
                      </h2>
                      <div className="mt-2 grid grid-cols-3 gap-1.5">
                        {[
                          {
                            code: "V1",
                            label: "1",
                            odds: item.closeOddsHome ?? null,
                          },
                          {
                            code: "X",
                            label: "N",
                            odds: item.closeOddsDraw ?? null,
                          },
                          {
                            code: "V2",
                            label: "2",
                            odds: item.closeOddsAway ?? null,
                          },
                        ].map((c) => {
                          const won = item.winnerCode === c.code;
                          return (
                            <div
                              key={c.code}
                              className={cn(
                                "flex items-center justify-between rounded-xl border px-2.5 py-2",
                                won
                                  ? "border-[#16a34a]/45 bg-[#16a34a]/10 text-[#15803d]"
                                  : "border-[#e6e9ee] bg-[#f7f8fa] text-[#6b7280]",
                              )}
                            >
                              <span className="font-display text-[11px] font-medium">
                                {c.label}
                              </span>
                              <span className="font-display text-[12px] font-medium tabular-nums">
                                {c.odds ? formatOdds(c.odds, oddsFormat) : "—"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </section>

                    {/* Marchés réglés en grille 2 colonnes */}
                    <section className="rounded-2xl bg-white p-3">
                      <h2 className="font-display text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                        Marchés réglés
                      </h2>
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        {settledSummary.map((row) => (
                          <div
                            key={row.label}
                            className="rounded-xl bg-[#f4f5f7] px-2.5 py-1.5"
                          >
                            <p className="text-[10px] font-medium uppercase tracking-wide text-[#6b7280]">
                              {row.label}
                            </p>
                            <p className="mt-0.5 flex items-center gap-1 truncate font-display text-[12px] font-medium text-[#111827]">
                              <CheckCircle2 className="h-3 w-3 shrink-0 text-[#16a34a]" />
                              <span className="truncate">{row.value}</span>
                            </p>
                          </div>
                        ))}
                      </div>
                    </section>

                    <Link
                      href={`/matchs/${item.id}`}
                      className="flex items-center justify-center gap-1.5 rounded-full bg-white px-3 py-2.5 font-display text-[12px] font-medium text-[#d92d3a] shadow-[0_1px_5px_rgba(0,0,0,0.12)]"
                    >
                      Fiche du match
                    </Link>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="px-2 pb-2 pt-[calc(env(safe-area-inset-top,0px)+10px)]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={goBack}
                  aria-label="Retour aux résultats"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-[#111827] shadow-sm ring-1 ring-[#e6e9ee] active:scale-95"
                >
                  <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.3} />
                </button>
                <div className="flex min-w-0 items-center gap-1.5">
                  <SportIcon
                    sport={item?.sport ?? "football"}
                    className="h-3.5 w-3.5 shrink-0 text-[#d92d3a]"
                  />
                  <h1 className="truncate font-display text-[12px] font-bold text-[#111827]">
                    {item?.league ?? "Résultat"}
                  </h1>
                </div>
              </div>

              <div className="mt-2.5 rounded-2xl bg-white p-4 text-center">
                <AlertTriangle className="mx-auto h-5 w-5 text-[#d92d3a]" />
                <p className="mt-1.5 font-display text-[12px] font-medium text-[#111827]">
                  {loadError ? "Connexion interrompue" : "Résultat introuvable"}
                </p>
                <p className="mt-0.5 text-[11px] text-[#6b7280]">
                  {loadError ??
                    "Ce match n'est pas encore terminé ou n'existe plus."}
                </p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void fetchResult()}
                    className="inline-flex items-center gap-1 rounded-full bg-[#eceef2] px-3 py-1.5 font-display text-[11px] font-medium text-[#111827]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Réessayer
                  </button>
                  <Link
                    href={`/matchs/${matchId}`}
                    className="rounded-full bg-[#d92d3a] px-3.5 py-1.5 font-display text-[11px] font-medium text-white"
                  >
                    Fiche du match
                  </Link>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </PullToRefresh>
  );
}
