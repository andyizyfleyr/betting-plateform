import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, Layers, X } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useApp } from "@/context/app-context";
import {
  api,
  ApiHttpError,
  generateBetIdempotencyKey,
  ODDS_CHANGED_CODE,
  roundOdds2,
  type OddsChangedDetails,
} from "@/lib/api";
import {
  formatLocalAmount,
  formatLocalInputString,
  localToEur,
} from "@/lib/countries";
import { oddsStableThreshold } from "@/components/odds-trend-corner";
import { eur, formatOdds } from "@/lib/format";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";
import { OddsLockControls } from "./odds-lock-controls";
import { LiveMatchClock } from "./live-match-clock";
import { SportIcon } from "./sport-icon";
import { TeamAvatar } from "./team-avatar";
import { mobileQueryClient, writeMatchEverywhere } from "@/lib/query-client";
import { useComboIsIn, useComboStore } from "@/lib/combo-store";
import { TouchStakePad } from "./touch-stake-pad";

export function BetModal() {
  const router = useRouter();
  const {
  target,
  closeBet,
  authReady,
  sessionRestoring,
  user,
  balance,
  setBalance,
  pendingCount,
  setPendingCount,
  bumpBets,
  oddsFormat,
  oddsPolicy,
  setOddsPolicy,
  openRecharge,
  toast,
  feedMatches,
  currency,
  currencyConfig,
  bettingLimits,
  bettingLimitsReady,
  maxPayoutEur,
  } = useApp();
  const toggleComboLeg = useComboStore((s) => s.toggle);
  const isInCombo = useComboIsIn();
  const authPending = !authReady || sessionRestoring;

  const [prevCur, setPrevCur] = useState(currency);
  const [stake, setStake] = useState(() =>
    formatLocalInputString(currencyConfig.defaultStakeLocal, currency, ",")
  );
  if (prevCur !== currency) {
    setPrevCur(currency);
    setStake(
      formatLocalInputString(currencyConfig.defaultStakeLocal, currency, ",")
    );
  }
  const [lockedOdds, setLockedOdds] = useState<number>(1.8);
  const [oddsChanged, setOddsChanged] = useState<OddsChangedDetails | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [polledMatch, setPolledMatch] = useState<typeof target extends null ? never : NonNullable<typeof target>["match"] | null>(null);
  const idempotencyRef = useRef<string>(generateBetIdempotencyKey());

  const liveMatch = useMemo(() => {
    if (!target) return null;
    if (polledMatch && polledMatch.id === target.match.id) return polledMatch;
    return (
      feedMatches?.find((m) => m.id === target.match.id) ?? target.match
    );
  }, [feedMatches, polledMatch, target]);

  useEffect(() => {
    if (!target) {
      setPolledMatch(null);
      return;
    }
    setStake(
      formatLocalInputString(currencyConfig.defaultStakeLocal, currency, ",")
    );
    setLockedOdds(roundOdds2(target.odds));
    setOddsChanged(null);
    setErrorMsg(null);
    setSubmitting(false);
    setPolledMatch(null);
    idempotencyRef.current = generateBetIdempotencyKey();
  }, [currency, currencyConfig.defaultStakeLocal, target]);

  useEffect(() => {
    if (!target || target.match.status === "finished") return;
    let active = true;
    const poll = async () => {
      try {
        const r = await api.matchById(target.match.id);
        if (!active || !r.match) return;
        // Source unique : la fiche fraîche alimente aussi les caches partagés.
        writeMatchEverywhere(mobileQueryClient, r);
        setPolledMatch(r.match);
        const groups = r.match.markets ?? [];
        const grp = groups.find(
          (g) =>
            g.key === target.market ||
            (target.market === "result" && g.key === "1x2")
        );
        let nextOdds: number | null =
          grp?.outcomes.find((o) => o.key === target.selection)?.odds ?? null;
        if (nextOdds == null && grp?.rows) {
          for (const row of grp.rows) {
            const hit = row.outcomes.find((o) => o.key === target.selection);
            if (hit) {
              nextOdds = hit.odds;
              break;
            }
          }
        }
        if (nextOdds != null && Number.isFinite(nextOdds) && nextOdds > 1) {
          const rounded = roundOdds2(nextOdds);
          // Deadband bookmaker : la cote affichée ne bouge que sur un
          // mouvement significatif (voir oddsStableThreshold).
          setLockedOdds((prev) =>
            Math.abs(prev - rounded) >= oddsStableThreshold(prev)
              ? rounded
              : prev
          );
        }
      } catch {
        /* silencieux */
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 3_500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [target]);

  if (!target || !liveMatch) return null;

  const rawLocalStake = Math.max(0, parseFloat(stake.replace(",", ".")) || 0);
  const localStake =
    currencyConfig.decimals === 0
      ? Math.round(rawLocalStake)
      : Math.round(rawLocalStake * 100) / 100;
  const numericStake = localToEur(localStake, currency, balance);
  const potentialWin = Math.min(maxPayoutEur, numericStake * lockedOdds);
  const uid = `sport-${liveMatch.id}`;
  const inCombo = isInCombo(uid, target.market, target.selection);

  const handleAddCombo = () => {
    const res = toggleComboLeg({
      uid,
      kind: "sport",
      matchId: liveMatch.id,
      matchSource: liveMatch.source,
      title: `${liveMatch.homeTeam} – ${liveMatch.awayTeam}`,
      homeTeam: liveMatch.homeTeam,
      awayTeam: liveMatch.awayTeam,
      homeLogo: liveMatch.homeLogo ?? null,
      awayLogo: liveMatch.awayLogo ?? null,
      league: liveMatch.league,
      market: target.market,
      selection: target.selection,
      selectionLabel:
        target.market === "result"
          ? target.label
          : `${target.marketLabel} · ${target.label}`,
      odds: lockedOdds,
      startsAt: liveMatch.startsAt,
      isLive: liveMatch.status === "live",
    });
    if (res === "full") {
      toast({
        kind: "error",
        title: "Combiné complet",
        description: "Limite de sélections atteinte pour ce combiné.",
      });
      return;
    }
    if (res === "source_conflict") {
      toast({
        kind: "error",
        title: "Mélange interdit",
        description:
          "Impossible de combiner un match officiel et un match virtuel.",
      });
      return;
    }
    closeBet();
  };

  const handleConfirm = async () => {
    if (authPending && !user) return;
    if (!user) {
      closeBet();
      router.push("/auth");
      return;
    }
    if (!bettingLimitsReady || localStake > currencyConfig.maxComboStakeLocal) {
      setErrorMsg(!bettingLimitsReady ? "Limites indisponibles, veuillez réessayer." : `Mise maximale : ${formatLocalAmount(currencyConfig.maxComboStakeLocal, currency)}.`);
      return;
    }
    if (localStake < currencyConfig.minStakeLocal) {
      setErrorMsg(
        `Mise minimale : ${formatLocalAmount(currencyConfig.minStakeLocal, currency)}.`
      );
      return;
    }
    if (numericStake > balance + 1e-5) {
      setErrorMsg("Solde insuffisant pour cette mise.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.placeBet({
        expectedMaxPayoutXof: bettingLimits.maxPayoutXof,
        matchId: liveMatch.id,
        selection: target.selection,
        market: target.market,
        stake: numericStake,
        expectedOdds: lockedOdds,
        oddsPolicy,
        idempotencyKey: idempotencyRef.current,
      });
      setBalance(res.balance);
      if (!res.deduplicated) {
        setPendingCount(pendingCount + 1);
      }
      bumpBets();
      toast({
        kind: "success",
        title: "Pari placé !",
        description: `${target.label} @ ${formatOdds(res.bet.odds, oddsFormat)} · Gain potentiel ${eur(res.bet.potentialWin)}`,
      });
      closeBet();
    } catch (err) {
      idempotencyRef.current = generateBetIdempotencyKey();
      if (err instanceof ApiHttpError && err.code === ODDS_CHANGED_CODE) {
        const nextOdds = roundOdds2(
          err.details?.currentOdds ?? err.currentOdds ?? lockedOdds
        );
        setOddsChanged(
          err.details ?? {
            previousOdds: lockedOdds,
            currentOdds: nextOdds,
            direction: nextOdds > lockedOdds ? "up" : "down",
          }
        );
        setLockedOdds(nextOdds);
      } else if (err instanceof ApiHttpError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Impossible de valider le pari. Réessayez.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={closeBet}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={closeBet} />
        <View style={styles.sheet}>
          <View style={styles.grabber} />

          <View style={styles.topRow}>
            <View style={styles.leagueRow}>
              <SportIcon sport={liveMatch.sport} size={14} color={COLORS.dim} />
              <Text numberOfLines={1} style={styles.leagueText}>
                {liveMatch.league}
              </Text>
              {liveMatch.status === "live" ? (
                <View style={styles.liveBadge}>
                  <LiveMatchClock
                    match={liveMatch}
                    fallback={liveMatch.minute ?? "LIVE"}
                    style={styles.liveText}
                  />
                </View>
              ) : null}
            </View>
            <Pressable onPress={closeBet} style={styles.closeBtn}>
              <X size={17} color={COLORS.mist} strokeWidth={2.2} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollBody}
          >
            <View style={styles.selectionCard}>
              <View style={styles.matchLine}>
                <TeamAvatar
                  name={liveMatch.homeTeam}
                  logo={liveMatch.homeLogo}
                  size="xs"
                />
                <Text numberOfLines={1} style={styles.matchTeams}>
                  {liveMatch.homeTeam} – {liveMatch.awayTeam}
                </Text>
                <TeamAvatar
                  name={liveMatch.awayTeam}
                  logo={liveMatch.awayLogo}
                  size="xs"
                />
              </View>

              <View style={styles.pickRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.marketLabel}>{target.marketLabel}</Text>
                  <Text style={styles.pickLabel}>{target.label}</Text>
                </View>
                <LinearGradient
                  colors={["#e10014", "#c40011"]}
                  style={styles.oddsBadge}
                >
                  <Text style={styles.oddsBadgeText}>
                    {formatOdds(lockedOdds, oddsFormat)}
                  </Text>
                </LinearGradient>
              </View>
            </View>

            <TouchStakePad
              value={stake}
              onChange={(v) => {
                setStake(v);
                setErrorMsg(null);
              }}
              balance={balance}
              maxCap={currencyConfig.maxComboStakeLocal}
              isLoggedIn={Boolean(user)}
            />

            <OddsLockControls
              oddsFormat={oddsFormat}
              oddsPolicy={oddsPolicy}
              onChangePolicy={setOddsPolicy}
              oddsChanged={oddsChanged}
            />

            {errorMsg ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
                {user && numericStake > balance ? (
                  <Pressable
                    onPress={() => {
                      closeBet();
                      openRecharge();
                    }}
                    style={styles.rechargeInlineBtn}
                  >
                    <Text style={styles.rechargeInlineText}>Recharger</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <View style={styles.summaryBox}>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>Cote fixe</Text>
                <Text style={styles.summaryVal}>
                  {formatOdds(lockedOdds, oddsFormat)}
                </Text>
              </View>
              <View style={[styles.summaryCol, { alignItems: "flex-end" }]}>
                <Text style={styles.summaryLabel}>Gain potentiel</Text>
                <Text style={styles.summaryWin}>{eur(potentialWin)}</Text>
                <Text style={styles.summaryLabel}>Plafond: {eur(maxPayoutEur)}</Text>
              </View>
            </View>

            <View style={styles.actionsRow}>
              <Pressable
                onPress={handleAddCombo}
                style={[
                  styles.comboBtn,
                  inCombo && styles.comboBtnActive,
                ]}
              >
                {inCombo ? (
                  <Check size={16} color="#ffffff" strokeWidth={2.6} />
                ) : (
                  <Layers size={16} color={COLORS.ink} strokeWidth={2.2} />
                )}
                <Text
                  style={[
                    styles.comboBtnText,
                    inCombo && { color: "#ffffff" },
                  ]}
                >
                  {inCombo ? "Au combiné" : "Combiné"}
                </Text>
              </Pressable>

              <Pressable
                disabled={submitting || liveMatch.suspended || (authPending && !user)}
                onPress={handleConfirm}
                style={[
                  styles.submitBtn,
                  (submitting || liveMatch.suspended || (authPending && !user)) && {
                    opacity: 0.65,
                  },
                ]}
              >
                <LinearGradient
                  colors={["#e10014", "#c40011"]}
                  style={StyleSheet.absoluteFill}
                  pointerEvents="none"
                />
                {submitting ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.submitText}>
                    {!user && !authPending
                      ? "Se connecter pour parier"
                      : oddsChanged
                        ? `Accepter ${formatOdds(lockedOdds, oddsFormat)} · ${eur(numericStake)}`
                        : `Parier · ${eur(numericStake)}`}
                  </Text>
                )}
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(17, 24, 39, 0.45)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 18,
    maxHeight: "74%",
  },
  grabber: {
    alignSelf: "center",
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.edge,
    marginBottom: 10,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  leagueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
  },
  leagueText: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.mist,
    flexShrink: 1,
  },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: "rgba(225, 0, 20, 0.15)",
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  liveDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: COLORS.betclicRed,
    shadowColor: "#e10014",
    shadowOpacity: 0.85,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2,
  },
  liveText: {
    fontSize: 9.5,
    fontWeight: "600",
    color: COLORS.betclicRedDeep,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: "rgba(255, 255, 255, 0.7)",
    borderWidth: 1,
    borderColor: COLORS.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollBody: {
    gap: 12,
    paddingBottom: 6,
  },
  selectionCard: {
    borderRadius: 16,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e6e8ee",
    padding: 12,
    gap: 10,
    shadowColor: "#111827",
    shadowOpacity: 0.12,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  matchLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  matchTeams: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.ink,
    flex: 1,
  },
  pickRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: "#eef1f5",
    borderWidth: 1,
    borderColor: "#e1e4ea",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  marketLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.dim,
  },
  pickLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
    marginTop: 1,
  },
  oddsBadge: {
    borderRadius: 10,
    backgroundColor: "#c40011",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: "#c40011",
    shadowColor: "#e10014",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  oddsBadgeText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
  errorBox: {
    borderRadius: 12,
    backgroundColor: "rgba(225, 0, 20, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(225, 0, 20, 0.24)",
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  errorText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.betclicRed,
    flex: 1,
  },
  rechargeInlineBtn: {
    borderRadius: 8,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  rechargeInlineText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: "#ffffff",
  },
  summaryBox: {
    borderRadius: 16,
    backgroundColor: "rgba(21, 128, 61, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(21, 128, 61, 0.25)",
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  summaryCol: {
    gap: 1,
  },
  summaryLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.dim,
  },
  summaryVal: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  summaryWin: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.win,
    fontVariant: ["tabular-nums"],
  },
  actionsRow: {
    flexDirection: "row",
    gap: 8,
  },
  comboBtn: {
    height: 42,
    borderRadius: 12,
    paddingHorizontal: 12,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e1e4ea",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    shadowColor: "#111827",
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  comboBtnActive: {
    backgroundColor: "#c40011",
    borderColor: "#c40011",
    shadowColor: "#e10014",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  comboBtnText: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.ink,
  },
  submitBtn: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    backgroundColor: "#c40011",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    overflow: "hidden",
    shadowColor: "#e10014",
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  submitText: {
    fontSize: 11.5,
    fontWeight: "600",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
});
