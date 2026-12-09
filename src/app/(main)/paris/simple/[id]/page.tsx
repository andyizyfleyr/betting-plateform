"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  Share2,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import {
  api,
  type BetKind,
  type ClientBet,
  type ClientMatch,
  type ClientPrediction,
} from "@/lib/api";
import {
  getCachedBet,
  getCachedClientMatch,
  getCachedPrediction,
} from "@/lib/client-entity-cache";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import { getAdaptiveIntervalMs, useNetworkQuality } from "@/lib/network-saver";
import { StatusPill } from "@/components/bet-ticket";
import { CardOverlayLink } from "@/components/card-overlay-link";
import { LiveStatusBadge } from "@/components/match-card";
import { PullToRefresh } from "@/components/pull-to-refresh";
import { useApp, useFeedMatches } from "@/components/providers";
import { mergeSingleSlimIntoFullMatch } from "@/lib/query-client";
import { ShareTicketModal } from "@/components/share-ticket-modal";
import { SportIcon } from "@/components/sport-icon";
import { TeamAvatar } from "@/components/team-avatar";
import { cn, eur, formatKickoff, formatOdds, formatPlacedAt } from "@/lib/format";

const POLL_INTERVAL = 3_500;

function parseSimpleBetSlug(raw: string | undefined): {
  kind: BetKind;
  id: number;
  valid: boolean;
} {
  if (!raw) return { kind: "sport", id: 0, valid: false };
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("pred-") || lower.startsWith("prediction-")) {
    const num = Number(lower.replace(/^pred(?:iction)?-/, ""));
    return {
      kind: "prediction",
      id: num,
      valid: Number.isInteger(num) && num > 0,
    };
  }
  const num = Number(lower.replace(/^sport-/, ""));
  return {
    kind: "sport",
    id: num,
    valid: Number.isInteger(num) && num > 0,
  };
}

export default function SingleBetDetailPage() {
  const params = useParams<{ id: string }>();
  const paramPending = params?.id === undefined;
  const rawParamId = String(params?.id ?? "");
  const router = useRouter();
  const parsed = useMemo(() => parseSimpleBetSlug(rawParamId), [rawParamId]);
  const { authReady, betsVersion, oddsFormat, setBalance, bumpBets, toast, user } = useApp();
  const { isOffline, isConstrained } = useNetworkQuality();
  const pollIntervalMs = getAdaptiveIntervalMs(POLL_INTERVAL, isConstrained);

  const [prevSlug, setPrevSlug] = useState(params?.id);
  const [fetchedBet, setFetchedBet] = useState<ClientBet | null | undefined>(() =>
    paramPending
      ? undefined
      : !parsed.valid
        ? null
        : (getCachedBet(parsed.kind, parsed.id) ?? undefined)
  );
  const [linkedMatch, setLinkedMatch] = useState<ClientMatch | null>(() => {
    const initial = parsed.valid ? getCachedBet(parsed.kind, parsed.id) : undefined;
    return initial?.matchId ? (getCachedClientMatch(initial.matchId) ?? null) : null;
  });
  const [linkedPrediction, setLinkedPrediction] = useState<ClientPrediction | null>(() => {
    const initial = parsed.valid ? getCachedBet(parsed.kind, parsed.id) : undefined;
    return initial?.questionId
      ? (getCachedPrediction(initial.questionId) ?? null)
      : null;
  });

  if (params?.id !== prevSlug) {
    setPrevSlug(params?.id);
    const cached = parsed.valid ? getCachedBet(parsed.kind, parsed.id) : undefined;
    setFetchedBet(
      paramPending ? undefined : !parsed.valid ? null : (cached ?? undefined)
    );
    setLinkedMatch(
      cached?.matchId ? (getCachedClientMatch(cached.matchId) ?? null) : null
    );
    setLinkedPrediction(
      cached?.questionId ? (getCachedPrediction(cached.questionId) ?? null) : null
    );
  }

  const bet = paramPending ? undefined : !parsed.valid ? null : fetchedBet;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [sharing, setSharing] = useState(false);


  const fetchSingleBet = useCallback(
    async (forceRefresh = false) => {
      if (!parsed.valid) return;
      if (typeof document !== "undefined" && document.hidden && !forceRefresh) {
        return;
      }
      if (isOffline && !forceRefresh) return;

      try {
        let r = await api.betById(parsed.kind, parsed.id, { forceRefresh });
        if (!r.bet && !/^(sport|pred)-/i.test(rawParamId ?? "")) {
          r = await api.betById(
            parsed.kind === "sport" ? "prediction" : "sport",
            parsed.id,
            { forceRefresh }
          );
        }
        if (typeof r.balance === "number") setBalance(r.balance);
        const found = r.bet;
        setFetchedBet(found);
        setLoadError(null);

        if (found?.kind === "sport" && found.matchId) {
          try {
            const mr = await api.matchById(found.matchId, { forceRefresh });
            if (mr.match) setLinkedMatch(mr.match);
          } catch {
            /* match archivé hors cache */
          }
        } else if (found?.kind === "prediction" && found.questionId) {
          try {
            const pr = await api.predictionsCatalog({ forceRefresh });
            const q =
              pr.questions.find((item) => item.id === found.questionId) ?? null;
            if (q) setLinkedPrediction(q);
          } catch {
            /* silencieux */
          }
        }
      } catch (e) {
        setLoadError(
          e instanceof Error
            ? e.message
            : "Impossible de charger ce pari. Réessayez."
        );
      }
    },
    [parsed, rawParamId, isOffline, setBalance]
  );

  const feedMatches = useFeedMatches();
  const ticketMatchId = bet?.matchId ?? null;
  const liveSlimForTicket = useMemo(
    () =>
      ticketMatchId
        ? (feedMatches?.find((m) => m.id === ticketMatchId) ?? null)
        : null,
    [ticketMatchId, feedMatches]
  );
  const effectiveLinkedMatch = useMemo(() => {
    if (!linkedMatch) return liveSlimForTicket;
    if (!liveSlimForTicket) return linkedMatch;
    return mergeSingleSlimIntoFullMatch(linkedMatch, liveSlimForTicket);
  }, [linkedMatch, liveSlimForTicket]);

  const liveMatchSig = liveSlimForTicket
    ? `${liveSlimForTicket.status}:${liveSlimForTicket.homeScore}:${liveSlimForTicket.awayScore}:${liveSlimForTicket.suspended ? 1 : 0}:${liveSlimForTicket.oddsHome}:${liveSlimForTicket.oddsAway}`
    : "";

  const userId = user?.id ?? null;
  const canQueryBet = parsed.valid && (Boolean(userId) || !authReady);
  const shouldPoll = bet === undefined || bet?.status === "pending";

  useEffect(() => {
    if (!canQueryBet) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchSingleBet(false);
  }, [canQueryBet, fetchSingleBet, betsVersion, reloadNonce, liveMatchSig]);

  useEffect(() => {
    if (!canQueryBet || !shouldPoll) return;
    const id = setInterval(() => void fetchSingleBet(false), pollIntervalMs);
    return () => clearInterval(id);
  }, [canQueryBet, fetchSingleBet, shouldPoll, pollIntervalMs]);

  const handlePullRefresh = useCallback(async () => {
    await fetchSingleBet(true);
  }, [fetchSingleBet]);


  if (!authReady && !user) {
    return <PulseFlashLoader />;
  }

  if (!user && bet == null) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-2 pt-3 pb-6 lg:px-0">
        <div className="rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-4 text-center">
          <p className="font-display text-[12px] font-semibold text-ink">
            Connectez-vous pour consulter ce pari
          </p>
          <div className="mt-3 flex justify-center">
            <Link
              href="/auth?mode=login"
              className="btn-red rounded-xl px-4 py-2 text-[10.5px]"
            >
              Connexion
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isPrediction = (bet?.kind ?? parsed.kind) === "prediction";
  const live = Boolean(bet && bet.status === "pending" && bet.matchStatus === "live");
  const won = bet?.status === "won";
  const lost = bet?.status === "lost";
  const cashed = bet?.status === "cashed";
  const voided = bet?.status === "void";

  const matchStatus = effectiveLinkedMatch?.status ?? bet?.matchStatus ?? "upcoming";
  const homeScore = effectiveLinkedMatch?.homeScore ?? bet?.matchHomeScore ?? null;
  const awayScore = effectiveLinkedMatch?.awayScore ?? bet?.matchAwayScore ?? null;
  const hasScore = homeScore != null && awayScore != null;

  if (!authReady && !user && bet === undefined) {
    return <PulseFlashLoader />;
  }

  if (bet === undefined && !loadError) {
    return <PulseFlashLoader />;
  }

  return (
    <PullToRefresh onRefresh={handlePullRefresh}>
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
                triggerRouteLoader("/paris");
                router.push("/paris");
              }
            }}
            aria-label="Retour à Mes paris"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-ink ring-1 ring-edge active:scale-95 lg:h-9 lg:w-9"
          >
            <ArrowLeft className="h-3.5 w-3.5 lg:h-4 lg:w-4" strokeWidth={2.3} />
          </button>

          <div className="min-w-0">
            <h1 className="truncate font-display text-[12px] font-bold leading-tight text-ink lg:text-[14.5px]">
              {isPrediction ? "Pari Prédiction" : "Pari Simple"}
            </h1>
          </div>
        </div>

        {bet && (
          <div className="flex shrink-0 items-center gap-1.5">
            <StatusPill
              status={bet.status}
              live={live}
              minute={linkedMatch?.minute ?? bet.matchMinute}
              clockSource={
                live
                  ? (linkedMatch ?? {
                      matchId: bet.matchId,
                      status: "live",
                      minute: bet.matchMinute,
                      startsAt: bet.matchStartsAt,
                      source: bet.matchSource ?? null,
                      clockAnchor: bet.matchClockAnchor ?? null,
                    })
                  : null
              }
            />
            {bet.status === "pending" ? (
              <button
                type="button"
                onClick={() => setSharing(true)}
                aria-label="Partager ce pari"
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-white px-2.5 font-display text-[10px] font-semibold text-ink ring-1 ring-edge active:scale-95 lg:h-8 lg:text-[10.5px]"
              >
                <Share2 className="h-3.5 w-3.5 text-betclic-red" strokeWidth={2.2} />
                Partager
              </button>
            ) : null}
          </div>
        )}
      </div>

      <div className="mt-2.5 lg:mt-3.5">
        {loadError && bet === undefined ? (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-center">
            <AlertTriangle className="mx-auto h-5 w-5 text-rose-600" />
            <p className="mt-1.5 font-display text-[11.5px] font-semibold text-ink">
              Chargement interrompu
            </p>
            <p className="mt-0.5 text-[10.5px] text-mist">{loadError}</p>
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                setReloadNonce((n) => n + 1);
              }}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-betclic-red px-3.5 py-1.5 font-display text-[10.5px] font-semibold text-white"
            >
              <RefreshCw className="h-3 w-3" />
              Réessayer
            </button>
          </div>
        ) : bet === undefined ? (
          <PulseFlashLoader compact />
        ) : bet === null ? (
          <div className="rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-4 text-center">
            <p className="font-display text-[12px] font-semibold text-ink">
              Pari introuvable
            </p>
            <p className="mt-1 text-[10.5px] text-mist">
              Ce ticket n&apos;existe pas ou n&apos;appartient pas à votre compte.
            </p>
            <Link
              href="/paris"
              className="btn-red mt-3 inline-flex rounded-xl px-4 py-2 text-[10.5px]"
            >
              Retour à Mes paris
            </Link>
          </div>
        ) : (
          <div className="space-y-2.5 lg:space-y-4">
            {/* Carte compacte : sélection verrouillée + montants en ligne + Cash Out */}
            <section
              className={cn(
                "overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-3 lg:rounded-2xl lg:p-4",
                won && "ticket-won",
                lost && "border-betclic-red/25"
              )}
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold text-mist">
                  {isPrediction ? (
                    <TrendingUp className="h-3.5 w-3.5 shrink-0 text-betclic-red" strokeWidth={2.2} />
                  ) : (
                    <SportIcon
                      sport={bet.sport}
                      className="h-3.5 w-3.5 shrink-0 text-betclic-red"
                    />
                  )}
                  <span className="truncate">{bet.league}</span>
                </div>
                <span className="shrink-0 whitespace-nowrap text-[9.5px] font-semibold text-dim">
                  Placé · {formatPlacedAt(bet.placedAt)}
                </span>
              </div>

              {/* Montants financiers : labels fins, valeurs imposantes */}
              <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-edge/80 pt-2.5">
                <div className="min-w-0">
                  <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Mise</p>
                  <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-ink">
                    {eur(bet.stake)}
                  </p>
                </div>
                <div className="min-w-0 text-center">
                  <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Cote</p>
                  <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-ink">
                    {formatOdds(bet.odds, oddsFormat)}
                  </p>
                </div>
                <div className="min-w-0 text-right">
                  {won ? (
                    <>
                      <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Gain</p>
                      <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-win">
                        {eur(bet.potentialWin)}
                      </p>
                    </>
                  ) : cashed ? (
                    <>
                      <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Vendu</p>
                      <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-win">
                        {eur(bet.cashOutAmount ?? 0)}
                      </p>
                    </>
                  ) : voided ? (
                    <>
                      <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Remboursé</p>
                      <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-ink">
                        {eur(bet.stake)}
                      </p>
                    </>
                  ) : lost ? (
                    <>
                      <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Gain</p>
                      <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-dim">
                        {eur(0)}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="whitespace-nowrap text-[9.5px] font-semibold text-dim">Gain</p>
                      <p className="mt-0.5 whitespace-nowrap font-display text-[14px] font-extrabold tabular-nums text-ink">
                        {eur(bet.potentialWin)}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {cashed && (bet.cashOutAmount ?? bet.cashOut) != null && (
                <div className="mt-2.5 flex items-center gap-1.5 rounded-xl border border-win/40 bg-win/10 px-2.5 py-1.5 text-[10px] font-semibold text-win">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={2.3} />
                  <span>
                    Cash Out encaissé : {eur((bet.cashOutAmount ?? bet.cashOut)!)}
                  </span>
                </div>
              )}

            </section>

            {/* Détail compact de l'événement (Sport ou Prédiction) */}
            {isPrediction ? (
              <section
                className={cn(
                  "relative overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-3 lg:rounded-2xl lg:p-4",
                  Boolean(bet.questionId) && "cursor-pointer transition-colors hover:bg-elev/20 active:bg-elev/40"
                )}
              >
                {Boolean(bet.questionId) && (
                  <CardOverlayLink
                    href={`/predictions/${bet.questionId}`}
                    label={bet.question ?? "Ouvrir la prédiction"}
                    className="rounded-xl lg:rounded-2xl"
                  />
                )}
                <div className="pointer-events-none relative z-[1]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-[10px] font-bold uppercase tracking-wider text-mist">
                      Question de prédiction
                    </span>
                    {linkedPrediction?.resolvesAt && (
                      <span className="text-[9.5px] font-semibold tabular-nums text-dim">
                        Clôture · {formatKickoff(linkedPrediction.resolvesAt)}
                      </span>
                    )}
                  </div>

                  <h2 className="mt-1.5 font-display text-[11.5px] font-bold leading-snug text-ink lg:text-[12.5px]">
                    {bet.question}
                  </h2>

                  <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#e1e4ea] bg-[#eef1f5] px-2.5 py-1.5">
                    <span className="min-w-0 truncate text-[11px] font-semibold text-ink lg:text-[11.5px]">
                      Choix: {bet.selectionLabel}
                    </span>
                    <span className="shrink-0 rounded-lg bg-white px-2 py-0.5 font-display text-[11px] font-semibold tabular-nums text-ink ring-1 ring-edge/80">
                      {formatOdds(bet.odds, oddsFormat)}
                    </span>
                  </div>
                </div>
              </section>
            ) : (
              <section className="space-y-2.5 lg:space-y-3.5">
                <div
                  className={cn(
                    "relative overflow-hidden rounded-xl border border-[#e6e8ee] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.05),0_10px_22px_-8px_rgba(17,24,39,0.12)] p-3 lg:rounded-2xl lg:p-4",
                    Boolean(bet.matchId) && "cursor-pointer transition-colors hover:bg-elev/20 active:bg-elev/40"
                  )}
                >
                  {Boolean(bet.matchId) && (
                    <CardOverlayLink
                      href={
                        matchStatus === "finished"
                          ? `/resultats/${bet.matchId}`
                          : `/matchs/${bet.matchId}`
                      }
                      label={`${bet.homeTeam} – ${bet.awayTeam ?? ""}`}
                      className="rounded-xl lg:rounded-2xl"
                    />
                  )}
                  <div className="pointer-events-none relative z-[1] flex items-center justify-between gap-2">
                    <span className="font-display text-[10px] font-bold uppercase tracking-wider text-mist">
                      Rencontre
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {matchStatus === "upcoming" && bet.matchStartsAt ? (
                        <span className="rounded-full bg-elev px-2 py-0.5 font-display text-[9.5px] font-semibold tabular-nums text-mist">
                          {formatKickoff(bet.matchStartsAt)}
                        </span>
                      ) : null}
                      {matchStatus === "live" && linkedMatch ? (
                        <LiveStatusBadge
                          match={linkedMatch}
                          minute={linkedMatch.minute}
                          suspended={linkedMatch.suspended}
                        />
                      ) : matchStatus === "live" ? (
                        <LiveStatusBadge
                          match={{
                            matchId: bet.matchId,
                            status: "live",
                            minute: bet.matchMinute,
                            startsAt: bet.matchStartsAt,
                            source: bet.matchSource ?? null,
                            clockAnchor: bet.matchClockAnchor ?? null,
                          }}
                          minute={bet.matchMinute}
                        />
                      ) : matchStatus === "finished" ? (
                        <span className="rounded-full bg-elev px-2 py-0.5 font-display text-[9.5px] font-semibold uppercase tracking-wider text-mist">
                          Terminé
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Équipes & scores en lignes compactes horizontales */}
                  <div className="pointer-events-none relative z-[1] mt-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <TeamAvatar
                          name={bet.homeTeam}
                          logo={linkedMatch?.homeLogo ?? bet.homeLogo}
                          size="xs"
                        />
                        <span className="font-display text-[11px] font-semibold leading-snug text-ink lg:text-[11.5px]">
                          {bet.homeTeam}
                        </span>
                      </div>
                      {hasScore && (
                        <span
                          className={cn(
                            "shrink-0 font-display text-[12px] font-semibold tabular-nums",
                            matchStatus === "live"
                              ? "text-betclic-red"
                              : (homeScore ?? 0) > (awayScore ?? 0)
                                ? "text-ink"
                                : "text-mist"
                          )}
                        >
                          {homeScore}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <TeamAvatar
                          name={bet.awayTeam ?? ""}
                          logo={linkedMatch?.awayLogo ?? bet.awayLogo}
                          size="xs"
                        />
                        <span className="font-display text-[11px] font-semibold leading-snug text-ink lg:text-[11.5px]">
                          {bet.awayTeam}
                        </span>
                      </div>
                      {hasScore && (
                        <span
                          className={cn(
                            "shrink-0 font-display text-[12px] font-semibold tabular-nums",
                            matchStatus === "live"
                              ? "text-betclic-red"
                              : (awayScore ?? 0) > (homeScore ?? 0)
                                ? "text-ink"
                                : "text-mist"
                          )}
                        >
                          {awayScore}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="pointer-events-none relative z-[1] mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#e1e4ea] bg-[#eef1f5] px-2.5 py-1.5">
                    <span className="min-w-0 truncate text-[11px] font-semibold text-ink lg:text-[11.5px]">
                      Choix: {bet.selectionLabel}
                    </span>
                    <span className="shrink-0 rounded-lg bg-white px-2 py-0.5 font-display text-[11px] font-semibold tabular-nums text-ink ring-1 ring-edge/80">
                      {formatOdds(bet.odds, oddsFormat)}
                    </span>
                  </div>
                </div>

              </section>
            )}
          </div>
        )}
      </div>

      <ShareTicketModal
        bet={sharing && bet ? bet : null}
        onClose={() => setSharing(false)}
      />
    </div>
    </PullToRefresh>
  );
}
