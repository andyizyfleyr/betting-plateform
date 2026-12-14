import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  Check,
  ChevronRight,
  Layers,
  RotateCcw,
  TrendingUp,
  X,
} from "lucide-react-native";
import { useApp } from "@/context/app-context";
import {
  type BetStatus,
  type ClientBet,
  type ClientComboLeg,
} from "@/lib/api";
import { sortComboBetLegsChronologically } from "@/lib/combo-math";
import { seedSingleBetSnapshot } from "@/lib/entity-cache";
import { eur, formatKickoff, formatOdds, formatPlacedAt } from "@/lib/format";
import type { LiveClockSource } from "@/lib/live-clock";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";
import { LiveMatchClock } from "./live-match-clock";
import { SportIcon } from "./sport-icon";
import { TeamAvatar } from "./team-avatar";

export function shortMarketBadge(market: string): string | null {
  switch (market) {
    case "result":
    case "1x2":
      return "1X2";
    case "double":
    case "double_chance":
      return "DC";
    case "btts":
      return "BTTS";
    case "ou15":
      return "T 1.5";
    case "ou25":
    case "over_under_25":
    case "total_25":
    case "total_ou":
      return "Total";
    case "ou35":
      return "T 3.5";
    case "dnb":
      return "DNB";
    case "score_exact":
      return "Score";
    case "yesno":
      return "Oui/Non";
    case "multichoice":
      return "Choix";
    default:
      return null;
  }
}

export function resolveLegTeams(
  leg: ClientComboLeg
): {
  home: string;
  away: string;
  homeLogo: string | null;
  awayLogo: string | null;
} | null {
  if (leg.kind !== "sport") return null;
  if (leg.homeTeam && leg.awayTeam) {
    return {
      home: leg.homeTeam,
      away: leg.awayTeam,
      homeLogo: leg.homeLogo ?? null,
      awayLogo: leg.awayLogo ?? null,
    };
  }
  for (const sep of [" – ", " - ", " vs "]) {
    if (leg.title.includes(sep)) {
      const [h, a] = leg.title.split(sep).map((s) => s.trim());
      if (h && a) {
        return {
          home: h,
          away: a,
          homeLogo: leg.homeLogo ?? null,
          awayLogo: leg.awayLogo ?? null,
        };
      }
    }
  }
  return null;
}

export function singleBetHref(bet: Pick<ClientBet, "id" | "kind">): string {
  return bet.kind === "prediction"
    ? `/paris/simple/pred-${bet.id}`
    : `/paris/simple/sport-${bet.id}`;
}

export function StatusPill({
  status,
  live = false,
  minute,
  clockSource,
}: {
  status: BetStatus;
  live?: boolean;
  minute?: string | null;
  clockSource?: LiveClockSource | null;
}) {
  if (status === "won") {
    return (
      <View style={[styles.statusPill, styles.statusWon]}>
        <Check size={10} color={COLORS.win} strokeWidth={3} />
        <Text style={[styles.statusText, { color: COLORS.win }]}>Gagné</Text>
      </View>
    );
  }
  if (status === "lost") {
    return (
      <View style={[styles.statusPill, styles.statusLost]}>
        <X size={10} color={COLORS.betclicRed} strokeWidth={3} />
        <Text style={[styles.statusText, { color: COLORS.betclicRed }]}>
          Perdu
        </Text>
      </View>
    );
  }
  if (status === "cashed") {
    return (
      <View style={[styles.statusPill, styles.statusCashed]}>
        <Text style={[styles.statusText, { color: "#0369a1" }]}>Vendu</Text>
      </View>
    );
  }
  if (status === "void") {
    return (
      <View style={[styles.statusPill, styles.statusVoid]}>
        <RotateCcw size={10} color="#92400e" strokeWidth={2.5} />
        <Text style={[styles.statusText, { color: "#92400e" }]}>Remboursé</Text>
      </View>
    );
  }
  if (live) {
    return (
      <View style={[styles.statusPill, styles.statusLost]}>
        <LiveMatchClock
          match={clockSource}
          fallback={minute ?? "LIVE"}
          prefix="Direct "
          style={[styles.statusText, { color: COLORS.betclicRed }]}
        />
      </View>
    );
  }
  return null;
}

export const BetStatusBadge = StatusPill;

export function TicketTeamRow({
  name,
  logo,
  score,
  winner,
  isLive,
  isFinished,
}: {
  name: string;
  logo?: string | null;
  score: number | null;
  winner?: boolean;
  isLive?: boolean;
  isFinished?: boolean;
}) {
  return (
    <View style={styles.ticketTeamRow}>
      <TeamAvatar name={name} logo={logo} size="xs" />
      <Text
        numberOfLines={1}
        style={[
          styles.ticketTeamName,
          isFinished && !winner ? { color: COLORS.mist } : { color: COLORS.ink },
        ]}
      >
        {name}
      </Text>
      {score != null ? (
        <View
          style={[
            styles.ticketScorePill,
            isLive
              ? { backgroundColor: "rgba(225, 0, 20, 0.10)" }
              : isFinished && winner
                ? { backgroundColor: COLORS.elev }
                : null,
          ]}
        >
          <Text
            style={[
              styles.ticketScoreText,
              isLive
                ? { color: COLORS.betclicRed }
                : isFinished && winner
                  ? { color: COLORS.ink }
                  : { color: COLORS.mist },
            ]}
          >
            {score}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function Amount({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "neutral" | "win" | "lost" | "cash" | "pot";
}) {
  const color =
    tone === "win"
      ? COLORS.win
      : tone === "lost"
        ? COLORS.betclicRed
        : tone === "cash"
          ? "#0369a1"
          : COLORS.ink;
  return (
    <View style={styles.amountInline}>
      <Text style={styles.amountLabel}>{label} :</Text>
      <Text style={[styles.amountVal, { color }]}>{value}</Text>
    </View>
  );
}

function LegMiniStatus({
  leg,
  live,
}: {
  leg: ClientComboLeg;
  live: boolean;
}) {
  if (leg.status === "won") {
    return (
      <View style={[styles.miniStatusCircle, { backgroundColor: COLORS.win }]}>
        <Check size={10} color="#ffffff" strokeWidth={3} />
      </View>
    );
  }
  if (leg.status === "lost") {
    return (
      <View
        style={[styles.miniStatusCircle, { backgroundColor: COLORS.betclicRed }]}
      >
        <X size={10} color="#ffffff" strokeWidth={3} />
      </View>
    );
  }
  if (leg.status === "void") {
    return (
      <View
        style={[
          styles.miniStatusCircle,
          { backgroundColor: "rgba(245,158,11,0.2)" },
        ]}
      >
        <RotateCcw size={10} color="#92400e" strokeWidth={2.6} />
      </View>
    );
  }
  if (live) {
    return (
      <View
        style={[
          styles.miniStatusCircle,
          { backgroundColor: "rgba(225,0,20,0.12)" },
        ]}
      >
        <View style={styles.liveDot} />
      </View>
    );
  }
  return <View style={styles.miniPendingDot} />;
}

export function BetTicket({ bet }: { bet: ClientBet }) {
  if (bet.kind === "combo") {
    return <ComboBetTicket bet={bet} legs={bet.legs ?? []} />;
  }
  return <SingleBetTicket bet={bet} />;
}

function ComboBetTicket({
  bet,
  legs,
}: {
  bet: ClientBet;
  legs: ClientComboLeg[];
}) {
  const router = useRouter();
  const { oddsFormat } = useApp();
  const won = bet.status === "won";
  const lost = bet.status === "lost";
  const cashed = bet.status === "cashed";
  const voided = bet.status === "void";

  const sortedLegs = useMemo(
    () => sortComboBetLegsChronologically(legs),
    [legs]
  );
  const totalLegs = sortedLegs.length;
  const wonCount = sortedLegs.filter((l) => l.status === "won").length;
  const lostCount = sortedLegs.filter((l) => l.status === "lost").length;
  const liveCount = sortedLegs.filter(
    (l) => l.status === "pending" && l.matchStatus === "live"
  ).length;
  const anyLive =
    bet.status === "pending" && (liveCount > 0 || bet.matchStatus === "live");

  const previewLegs = sortedLegs.slice(0, 2);
  const extraCount = Math.max(0, totalLegs - previewLegs.length);

  const progressSummary = (() => {
    if (won) return `${totalLegs}/${totalLegs} sélections validées`;
    if (cashed) {
      return `Vendu · ${wonCount}/${totalLegs} validée${wonCount > 1 ? "s" : ""}`;
    }
    if (voided) return "Combiné remboursé";
    if (lost) {
      return `${wonCount}/${totalLegs} validée${wonCount > 1 ? "s" : ""} · ${lostCount} perdue${lostCount > 1 ? "s" : ""}`;
    }
    if (liveCount > 0) {
      return `${wonCount}/${totalLegs} validée${wonCount > 1 ? "s" : ""} · ${liveCount} en direct`;
    }
    return `${wonCount}/${totalLegs} sélection${totalLegs > 1 ? "s" : ""} validée${wonCount > 1 ? "s" : ""}`;
  })();


  const openComboDetail = () => {
    seedSingleBetSnapshot(bet);
    router.push(`/paris/combine/${bet.id}`);
  };

  return (
    <View
      style={[
        styles.card,
      ]}
    >
      <Pressable
        onPress={openComboDetail}
        style={({ pressed }) => (pressed ? { opacity: 0.94 } : undefined)}
      >
        {/* Bandeau d'en-tête teinté (statut) — coupon */}
        <View
          style={[
            styles.headBand,
            { backgroundColor: headToneBg(bet.status, anyLive) },
          ]}
        >
          <View style={styles.headRow}>
          <View style={styles.headLeft}>
            <Layers size={14} color={COLORS.betclicRed} strokeWidth={2.3} />
            <Text style={styles.comboLabel}>Combiné</Text>
            {bet.boostPct != null && bet.boostPct > 0 ? (
              <View style={styles.boostMiniBadge}>
                <Text style={styles.boostMiniText}>+{bet.boostPct}%</Text>
              </View>
            ) : null}
            <Text style={styles.dot}>·</Text>
            <Text numberOfLines={1} style={styles.dateText}>
              {formatPlacedAt(
                bet.status !== "pending"
                  ? (bet.settledAt ?? bet.placedAt)
                  : bet.placedAt
              )}
            </Text>
          </View>

          <View style={styles.headRight}>
            <StatusPill
              status={bet.status}
              live={Boolean(anyLive)}
              minute={bet.matchMinute}
              clockSource={
                anyLive
                  ? (() => {
                      const liveLeg = legs.find(
                        (l) => l.status === "pending" && l.matchStatus === "live"
                      );
                      return {
                        matchId: bet.liveMatchId ?? liveLeg?.matchId ?? null,
                        status: "live",
                        minute: bet.matchMinute ?? liveLeg?.matchMinute ?? null,
                        startsAt:
                          bet.liveMatchStartsAt ?? liveLeg?.matchStartsAt ?? null,
                        source:
                          bet.liveMatchSource ?? liveLeg?.matchSource ?? null,
                        clockAnchor:
                          bet.matchClockAnchor ?? liveLeg?.matchClockAnchor ?? null,
                      };
                    })()
                  : null
              }
            />
          </View>
          </View>
        </View>

        {/* Aperçu 2 sélections + barre Détails */}
        <View style={styles.bodyWrap}>
          <View style={styles.previewRow}>
            <View style={{ flex: 1, gap: 6 }}>
              {previewLegs.map((leg, idx) => {
                const teams = resolveLegTeams(leg);
                const legLive =
                  leg.status === "pending" && leg.matchStatus === "live";
                const titleText = teams
                  ? `${teams.home} – ${teams.away}`
                  : leg.title;
                return (
                  <View key={idx} style={styles.previewLegRow}>
                    <View style={styles.previewLegLeft}>
                      <LegMiniStatus leg={leg} live={legLive} />
                      {teams ? (
                        <TeamAvatar
                          name={teams.home}
                          logo={leg.homeLogo}
                          size="2xs"
                        />
                      ) : (
                        <TrendingUp
                          size={14}
                          color={COLORS.betclicRed}
                          strokeWidth={2.2}
                        />
                      )}
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.previewLegTitle,
                          leg.status === "lost" && { color: COLORS.mist },
                        ]}
                      >
                        {titleText}
                      </Text>
                    </View>
                    <Text style={styles.previewLegOdds}>
                      {formatOdds(leg.odds, oddsFormat)}
                    </Text>
                  </View>
                );
              })}
            </View>
            <ChevronRight size={16} color={COLORS.dim} strokeWidth={2.2} />
          </View>

          <View style={styles.selectionBar}>
            <Text numberOfLines={1} style={styles.selectionBarText}>
              {progressSummary}
              {extraCount > 0
                ? ` · +${extraCount} autre${extraCount > 1 ? "s" : ""}`
                : ""}
            </Text>
            <View style={styles.detailsInline}>
              <Text style={styles.detailsText}>Détails</Text>
              <ChevronRight
                size={14}
                color={COLORS.betclicRed}
                strokeWidth={2.5}
              />
            </View>
          </View>
        </View>

        {/* Pied de coupon : montants sous une ligne pointillée avec encoches */}
        <View style={styles.amountsFooter}>
          <TicketDash />
          <View style={styles.amountsRow}>
          <Amount label="Mise" value={eur(bet.stake)} tone="neutral" />
          <Amount
            label="Cote"
            value={`×${formatOdds(bet.odds, oddsFormat)}`}
            tone="neutral"
          />
          {won ? (
            <Amount
              label="Gain reçu"
              value={`+${eur(bet.potentialWin)}`}
              tone="win"
            />
          ) : lost ? (
            <Amount
              label="Résultat"
              value={`-${eur(bet.stake)}`}
              tone="lost"
            />
          ) : cashed ? (
            <Amount
              label="Vendu pour"
              value={`+${eur(bet.cashOutAmount ?? 0)}`}
              tone="cash"
            />
          ) : voided ? (
            <Amount
              label="Remboursé"
              value={`+${eur(bet.stake)}`}
              tone="neutral"
            />
          ) : (
            <Amount
              label="Gain max"
              value={eur(bet.potentialWin)}
              tone="pot"
            />
          )}
          </View>
        </View>
      </Pressable>

    </View>
  );
}

/**
 * Bandeau d'en-tête teinté selon le statut — aspect coupon/ticket :
 * la couleur raconte le résultat d'un coup d'œil.
 */
function headToneBg(status: BetStatus, live: boolean): string {
  if (status === "won") return "#e9f6ef";
  if (status === "lost") return "#fdecec";
  if (status === "cashed") return "#e8f5fd";
  if (status === "void") return "#fdf3e3";
  return live ? "#fdeeee" : "#f4f5f7";
}

/**
 * Ligne pointillée du coupon avec encoches de découpe latérales
 * (cercles couleur page qui mordent sur les bords de la carte).
 */
function TicketDash() {
  return (
    <View style={styles.dashWrap}>
      <View style={[styles.dashNotch, { left: -8 }]} />
      <View style={[styles.dashNotch, { right: -8 }]} />
      <View style={styles.dashLine}>
        {Array.from({ length: 80 }).map((_, i) => (
          <View key={i} style={styles.dashTick} />
        ))}
      </View>
    </View>
  );
}

function SingleBetTicket({ bet }: { bet: ClientBet }) {
  const router = useRouter();
  const { oddsFormat } = useApp();
  const detailHref = singleBetHref(bet);

  const isPrediction = bet.kind === "prediction";
  const won = bet.status === "won";
  const lost = bet.status === "lost";
  const cashed = bet.status === "cashed";
  const voided = bet.status === "void";
  const live = bet.matchStatus === "live" && bet.status === "pending";


  const hasScore = bet.matchHomeScore != null && bet.matchAwayScore != null;
  const matchLive = bet.matchStatus === "live" && hasScore;
  const matchFinished = bet.matchStatus === "finished" && hasScore;
  const homeWon =
    matchFinished && (bet.matchHomeScore ?? 0) > (bet.matchAwayScore ?? 0);
  const awayWon =
    matchFinished &&
    bet.awayTeam != null &&
    (bet.matchAwayScore ?? 0) > (bet.matchHomeScore ?? 0);

  const openSingleDetail = () => {
    seedSingleBetSnapshot(bet);
    router.push(detailHref);
  };

  return (
    <View
      style={[
        styles.card,
      ]}
    >
      <Pressable
        onPress={openSingleDetail}
        style={({ pressed }) => (pressed ? { opacity: 0.94 } : undefined)}
      >
        {/* Bandeau d'en-tête teinté (statut) — coupon */}
        <View
          style={[
            styles.headBand,
            { backgroundColor: headToneBg(bet.status, live) },
          ]}
        >
          <View style={styles.headRow}>
          <View style={styles.headLeft}>
            {isPrediction ? (
              <TrendingUp
                size={14}
                color={COLORS.betclicRed}
                strokeWidth={2.3}
              />
            ) : (
              <SportIcon sport={bet.sport} size={14} color={COLORS.dim} />
            )}
            <Text numberOfLines={1} style={styles.leagueText}>
              {bet.league}
            </Text>
            {isPrediction || !bet.matchStartsAt || live ? (
              <>
                <Text style={styles.dot}>·</Text>
                <Text numberOfLines={1} style={styles.dateText}>
                  {formatPlacedAt(
                    bet.status !== "pending"
                      ? (bet.settledAt ?? bet.placedAt)
                      : bet.placedAt
                  )}
                </Text>
              </>
            ) : null}
          </View>

          <View style={styles.headRight}>
            {!isPrediction && bet.matchStartsAt && !live ? (
              <Text style={styles.kickoffText}>
                {formatKickoff(bet.matchStartsAt)}
              </Text>
            ) : null}
            <StatusPill
              status={bet.status}
              live={live}
              minute={bet.matchMinute}
              clockSource={
                live
                  ? {
                      matchId: bet.matchId,
                      status: "live",
                      minute: bet.matchMinute,
                      startsAt: bet.matchStartsAt,
                      source: bet.matchSource ?? null,
                      clockAnchor: bet.matchClockAnchor ?? null,
                    }
                  : null
              }
            />
          </View>
          </View>
        </View>

        {/* Corps */}
        <View style={styles.bodyWrap}>
          {isPrediction ? (
            <View style={styles.predRow}>
              <Text style={styles.predQuestion}>{bet.question}</Text>
              <ChevronRight size={16} color={COLORS.dim} strokeWidth={2.2} />
            </View>
          ) : (
            <View style={styles.previewRow}>
              <View style={{ flex: 1, gap: 6 }}>
                <TicketTeamRow
                  name={bet.homeTeam}
                  logo={bet.homeLogo}
                  score={hasScore ? bet.matchHomeScore : null}
                  winner={homeWon}
                  isLive={matchLive}
                  isFinished={matchFinished}
                />
                <TicketTeamRow
                  name={bet.awayTeam ?? ""}
                  logo={bet.awayLogo}
                  score={hasScore ? bet.matchAwayScore : null}
                  winner={awayWon}
                  isLive={matchLive}
                  isFinished={matchFinished}
                />
              </View>
              <ChevronRight size={16} color={COLORS.dim} strokeWidth={2.2} />
            </View>
          )}

          <View style={styles.selectionBar}>
            <Text numberOfLines={1} style={styles.selectionBarText}>
              {bet.selectionLabel}
            </Text>
            <Text style={styles.selectionOdds}>
              {formatOdds(bet.odds, oddsFormat)}
            </Text>
          </View>
        </View>

        {/* Pied de coupon : montants sous une ligne pointillée avec encoches */}
        <View style={styles.amountsFooter}>
          <TicketDash />
          <View style={styles.amountsRow}>
          <Amount label="Mise" value={eur(bet.stake)} tone="neutral" />
          <Amount
            label="Cote"
            value={formatOdds(bet.odds, oddsFormat)}
            tone="neutral"
          />
          {won ? (
            <Amount
              label="Gain reçu"
              value={`+${eur(bet.potentialWin)}`}
              tone="win"
            />
          ) : lost ? (
            <Amount
              label="Résultat"
              value={`-${eur(bet.stake)}`}
              tone="lost"
            />
          ) : cashed ? (
            <Amount
              label="Vendu pour"
              value={`+${eur(bet.cashOutAmount ?? 0)}`}
              tone="cash"
            />
          ) : voided ? (
            <Amount
              label="Remboursé"
              value={`+${eur(bet.stake)}`}
              tone="neutral"
            />
          ) : (
            <Amount
              label="Gain max"
              value={eur(bet.potentialWin)}
              tone="pot"
            />
          )}
          </View>
        </View>
      </Pressable>

    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e6e8ee",
    backgroundColor: "#ffffff",
    padding: 12,
    shadowColor: "#111827",
    shadowOpacity: 0.12,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
    overflow: "hidden",
  },
  headBand: {
    marginHorizontal: -12,
    marginTop: -12,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 6,
  },
  amountsFooter: {
    marginHorizontal: -12,
    marginBottom: -12,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingBottom: 12,
    backgroundColor: "#f8f9fb",
  },
  dashWrap: {
    position: "relative",
    height: 1,
    marginBottom: 10,
  },
  dashLine: {
    flexDirection: "row",
    gap: 4,
    height: 1,
    overflow: "hidden",
    alignItems: "center",
  },
  dashTick: {
    width: 4,
    height: 1,
    backgroundColor: "#d7dbe2",
    borderRadius: 1,
  },
  dashNotch: {
    position: "absolute",
    top: -8,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: COLORS.deep,
    zIndex: 2,
  },
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  comboLabel: {
    fontSize: 10.5,
    fontWeight: "600",
    color: COLORS.ink,
  },
  boostMiniBadge: {
    borderRadius: 6,
    backgroundColor: "rgba(21, 128, 61, 0.12)",
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  boostMiniText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: COLORS.win,
  },
  leagueText: {
    flexShrink: 1,
    fontSize: 10.5,
    fontWeight: "600",
    color: COLORS.mist,
  },
  dot: {
    fontSize: 10,
    color: COLORS.dim,
  },
  dateText: {
    fontSize: 10,
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  headRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  kickoffText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  statusWon: {
    backgroundColor: "rgba(21, 128, 61, 0.12)",
  },
  statusLost: {
    backgroundColor: "rgba(225, 0, 20, 0.12)",
  },
  statusCashed: {
    backgroundColor: "rgba(14, 165, 233, 0.14)",
  },
  statusVoid: {
    backgroundColor: "rgba(245, 158, 11, 0.15)",
  },
  statusPending: {
    backgroundColor: COLORS.elev,
  },
  statusText: {
    fontSize: 9.5,
    fontWeight: "600",
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.betclicRed,
  },
  bodyWrap: {
    marginTop: 8,
  },
  previewRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  predRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  predQuestion: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
    lineHeight: 20,
  },
  previewLegRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  previewLegLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  previewLegTitle: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: "600",
    color: COLORS.ink,
  },
  previewLegOdds: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.mist,
    fontVariant: ["tabular-nums"],
  },
  miniStatusCircle: {
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  miniPendingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "rgba(17,24,39,0.20)",
  },
  ticketTeamRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  ticketTeamName: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: "600",
  },
  ticketScorePill: {
    minWidth: 22,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  ticketScoreText: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  selectionBar: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#e1e4ea",
    backgroundColor: "#eef1f5",
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  selectionBarText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.ink,
  },
  selectionOdds: {
    fontSize: 11.5,
    fontWeight: "600",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  detailsInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  detailsText: {
    fontSize: 10.5,
    fontWeight: "600",
    color: COLORS.betclicRed,
  },
  amountsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  amountInline: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 4,
  },
  amountLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.dim,
  },
  amountVal: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
