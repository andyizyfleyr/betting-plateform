import React, { useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { acquirePredictionAttempt, readPredictionAttempt, resolvePredictionAttempt, PendingPredictionAttemptError, type PredictionAttempt } from "@/lib/prediction-bet-attempt";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, Layers, Sparkles, X } from "lucide-react-native";
import { useApp } from "@/context/app-context";
import {
  api,
  ApiHttpError,
  generateBetIdempotencyKey,
  ODDS_CHANGED_CODE,
  roundOdds2,
  type ClientPrediction,
  type OddsChangedDetails,
} from "@/lib/api";
import {
  formatLocalAmount,
  formatLocalInputString,
  localToEur,
} from "@/lib/countries";
import { eur, formatOdds } from "@/lib/format";
import { isPredictionBettingClosed } from "@/lib/prediction-live";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";
import { OddsLockControls } from "./odds-lock-controls";
import { useComboIsIn, useComboStore } from "@/lib/combo-store";
import { TouchStakePad } from "./touch-stake-pad";

export function PredictionBetModal({
  question: questionProp,
  selection: selectionProp,
  onClose,
}: {
  question: ClientPrediction | null;
  selection: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const {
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
  currency,
  currencyConfig,
  bettingLimits,
  bettingLimitsReady,
  maxPayoutEur,
  } = useApp();
  const toggleComboLeg = useComboStore((s) => s.toggle);
  const isInCombo = useComboIsIn();
  const authPending = !authReady || sessionRestoring;

  const predictionTarget =
    questionProp && selectionProp
      ? { question: questionProp, selection: selectionProp }
      : null;
  const inFlightRef = useRef(false);
  const closePredictionBet = () => { if (!inFlightRef.current) onClose(); };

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
  const [lockedOdds, setLockedOdds] = useState(1.85);
  const [oddsChanged, setOddsChanged] = useState<OddsChangedDetails | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [checkingAttempt, setCheckingAttempt] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState<PredictionAttempt | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const questionRef = useRef(questionProp);
  questionRef.current = questionProp;
  const questionId = questionProp?.id ?? null;
  const userId = user?.id ?? null;
  const targetKey = questionId !== null && selectionProp ? `${questionId}:${selectionProp}` : null;

  useEffect(() => {
    const question = questionRef.current;
    const selection = selectionProp;
    if (!question || !selection || !targetKey) return;
    const opt = question.options?.find((o) => o.key === selection);
    const initialOdds = opt
      ? opt.odds
      : selection === "yes"
        ? question.oddsYes
        : question.oddsNo;
    setStake(
      formatLocalInputString(currencyConfig.defaultStakeLocal, currency, ",")
    );
    setLockedOdds(roundOdds2(initialOdds));
    setOddsChanged(null);
    setErrorMsg(null);
  }, [currency, currencyConfig.defaultStakeLocal, targetKey, selectionProp]);

  useEffect(() => {
    if (!targetKey || questionId === null || userId === null) {
      setPendingAttempt(null);
      setCheckingAttempt(false);
      return;
    }
    let active = true;
    setCheckingAttempt(true);
    void readPredictionAttempt(AsyncStorage, userId, questionId)
      .then((attempt) => { if (active) setPendingAttempt(attempt); })
      .catch(() => { if (active) setErrorMsg("Impossible de vérifier une tentative précédente. Réessayez plus tard."); })
      .finally(() => { if (active) setCheckingAttempt(false); });
    return () => { active = false; };
  }, [targetKey, userId, questionId]);

  if (!predictionTarget) return null;

  const { question, selection } = predictionTarget;
  const opt = question.options?.find((o) => o.key === selection);
  const selectionLabel = opt
    ? opt.label
    : selection === "yes"
      ? "Oui"
      : "Non";

  const rawLocalStake = Math.max(0, parseFloat(stake.replace(",", ".")) || 0);
  const localStake =
    currencyConfig.decimals === 0
      ? Math.round(rawLocalStake)
      : Math.round(rawLocalStake * 100) / 100;
  const numericStake = localToEur(localStake, currency);
  const potentialWin = Math.min(maxPayoutEur, numericStake * lockedOdds);
  const uid = `pred-${question.id}`;
  const inCombo = isInCombo(uid, "prediction", selection);
  const shownSelection = pendingAttempt?.payload.selection ?? selection;
  const shownSelectionLabel = question.options?.find((o) => o.key === shownSelection)?.label ??
    (shownSelection === "yes" ? "Oui" : shownSelection === "no" ? "Non" : shownSelection);
  const shownOdds = pendingAttempt?.payload.expectedOdds ?? lockedOdds;

  // Paris fermés dès le coup d'envoi (miroir du refus serveur), hors
  // vérification d'une tentative déjà envoyée avant le coup d'envoi.
  const bettingClosed = isPredictionBettingClosed(question) && !pendingAttempt;

  const handleAddCombo = () => {
    if (inFlightRef.current || bettingClosed) return;
    const res = toggleComboLeg({
      uid,
      kind: "prediction",
      questionId: question.id,
      title: question.question,
      league: question.category,
      market: "prediction",
      selection,
      selectionLabel,
      odds: lockedOdds,
      startsAt: question.kickoffAt ?? question.resolvesAt,
      isLive: false,
    });
    if (res === "full") {
      toast({
        kind: "error",
        title: "Combiné complet",
        description: "Limite de sélections atteinte pour ce combiné.",
      });
      return;
    }
    closePredictionBet();
  };

  const handleConfirm = async () => {
    if (inFlightRef.current || checkingAttempt || bettingClosed) return;
    if (authPending && !user) return;
    if (!user) {
      closePredictionBet();
      router.push("/auth");
      return;
    }
    if (!pendingAttempt && (!bettingLimitsReady || localStake > currencyConfig.maxComboStakeLocal)) {
      setErrorMsg(!bettingLimitsReady ? "Limites indisponibles, veuillez réessayer." : `Mise maximale : ${formatLocalAmount(currencyConfig.maxComboStakeLocal, currency)}.`);
      return;
    }
    if (!pendingAttempt && localStake < currencyConfig.minStakeLocal) {
      setErrorMsg(
        `Mise minimale : ${formatLocalAmount(currencyConfig.minStakeLocal, currency)}.`
      );
      return;
    }
    if (!pendingAttempt && numericStake > balance) {
      setErrorMsg("Solde insuffisant pour cette mise.");
      return;
    }

    // Le verrou synchrone évite deux appuis avant le prochain rendu React.
    inFlightRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    let attempt: PredictionAttempt | null = null;
    let firstAttempt = false;
    try {
      const payload = pendingAttempt?.payload ?? {
        expectedMaxPayoutXof: bettingLimits.maxPayoutXof,
        questionId: question.id,
        selection,
        stake: numericStake,
        expectedOdds: lockedOdds,
        oddsPolicy,
      };
      // La clé est enregistrée avant l'envoi et réutilisée après une réponse incertaine.
      const acquired = await acquirePredictionAttempt(AsyncStorage, user.id, payload, generateBetIdempotencyKey);
      attempt = acquired.attempt;
      firstAttempt = acquired.isNew;
      setPendingAttempt(attempt);
      const res = await api.placePredictionBet({ ...payload, idempotencyKey: attempt.idempotencyKey });
      await resolvePredictionAttempt(AsyncStorage, user.id, attempt).catch(() => {});
      setPendingAttempt(null);
      setBalance(res.balance);
      if (!res.deduplicated) {
        setPendingCount(pendingCount + 1);
      }
      bumpBets();
      toast({
        kind: "success",
        title: "Prédiction enregistrée !",
        description: `Cote ${formatOdds(res.bet.odds, oddsFormat)} · Gain potentiel ${eur(res.bet.potentialWin)}`,
      });
      onClose();
    } catch (err) {
      const definitiveRejection = err instanceof ApiHttpError && (
        err.code === ODDS_CHANGED_CODE ||
        (err.status >= 400 && err.status < 500 && ![408, 409, 425, 429].includes(err.status))
      );
      // Un rejet de reprise ne prouve pas qu'un premier envoi incertain a échoué.
      if (attempt && firstAttempt && definitiveRejection) {
        await resolvePredictionAttempt(AsyncStorage, user.id, attempt).catch(() => {});
        setPendingAttempt(null);
      }
      if (attempt && !firstAttempt) {
        setErrorMsg("La tentative précédente reste non confirmée. Vérifiez Mes paris ou contactez le support avant un nouveau pari.");
      } else if (err instanceof PendingPredictionAttemptError) {
        const saved = await readPredictionAttempt(AsyncStorage, user.id, question.id).catch(() => null);
        if (saved) setPendingAttempt(saved);
        setErrorMsg(err.message);
      } else if (err instanceof ApiHttpError && err.code === ODDS_CHANGED_CODE) {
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
      } else if (attempt && !definitiveRejection) {
        setErrorMsg("Envoi non confirmé. Vérifiez Mes paris puis réessayez avec les mêmes paramètres ; une nouvelle mise différente est bloquée pour cette question.");
      } else if (err instanceof ApiHttpError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg("Impossible de sécuriser ou d'enregistrer la prédiction. Réessayez.");
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={closePredictionBet}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={closePredictionBet}
        />
        <View style={styles.sheet}>
          <View style={styles.grabber} />

          <View style={styles.topRow}>
            <View style={styles.catRow}>
              <Sparkles
                size={14}
                color={COLORS.betclicRed}
                strokeWidth={2.2}
              />
              <Text style={styles.catText}>{question.category}</Text>
            </View>
            <Pressable onPress={closePredictionBet} style={styles.closeBtn}>
              <X size={17} color={COLORS.mist} strokeWidth={2.2} />
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollBody}
          >
            <View style={styles.card}>
              <Text style={styles.question}>{question.question}</Text>
              <View style={styles.pickRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.subLabel}>Votre choix</Text>
                  <Text style={styles.pickLabel}>{shownSelectionLabel}</Text>
                </View>
                <View style={styles.oddsBadge}>
                  <Text style={styles.oddsText}>
                    {formatOdds(shownOdds, oddsFormat)}
                  </Text>
                </View>
              </View>
            </View>

            {pendingAttempt ? (
              <Text style={styles.pendingWarning} accessibilityRole="alert">
                Envoi précédent non confirmé : {shownSelectionLabel} · {eur(pendingAttempt.payload.stake)} · cote {formatOdds(pendingAttempt.payload.expectedOdds, oddsFormat)}. Vérifiez Mes paris ou relancez la vérification sans créer une nouvelle tentative.
              </Text>
            ) : null}
            {!pendingAttempt ? <>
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
            </> : null}

            {errorMsg ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{errorMsg}</Text>
                {user && !pendingAttempt && numericStake > balance ? (
                  <Pressable
                    onPress={() => {
                      closePredictionBet();
                      openRecharge();
                    }}
                    style={styles.rechargeBtn}
                  >
                    <Text style={styles.rechargeText}>Recharger</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <View style={styles.summaryBox}>
              <View>
                <Text style={styles.summaryLabel}>Cote fixe</Text>
                <Text style={styles.summaryVal}>
                  {formatOdds(shownOdds, oddsFormat)}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.summaryLabel}>{pendingAttempt ? "Mise envoyée" : "Gain potentiel"}</Text>
                <Text style={styles.summaryWin}>{eur(pendingAttempt ? pendingAttempt.payload.stake : potentialWin)}</Text>
              </View>
            </View>

            <View style={styles.actionsRow}>
              <Pressable
                onPress={handleAddCombo}
                disabled={submitting || checkingAttempt || bettingClosed || Boolean(pendingAttempt)}
                style={[styles.comboBtn, inCombo && styles.comboBtnActive]}
              >
                {inCombo ? (
                  <Check size={16} color="#ffffff" strokeWidth={2.6} />
                ) : (
                  <Layers size={16} color={COLORS.ink} strokeWidth={2.2} />
                )}
                <Text
                  style={[styles.comboText, inCombo && { color: "#ffffff" }]}
                >
                  {inCombo ? "Au combiné" : "Combiné"}
                </Text>
              </Pressable>

              <Pressable
                disabled={submitting || checkingAttempt || bettingClosed || (authPending && !user)}
                onPress={handleConfirm}
                style={[
                  styles.submitBtn,
                  (submitting || checkingAttempt || bettingClosed || (authPending && !user)) && { opacity: 0.65 },
                ]}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.submitText}>
                    {!user && !authPending
                      ? "Se connecter"
                      : pendingAttempt
                        ? "Vérifier la tentative précédente"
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
  pendingWarning: { color: "#92400e", backgroundColor: "#fffbeb", padding: 10, borderRadius: 8, marginVertical: 8, fontSize: 12 },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(17, 24, 39, 0.45)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 24,
    maxHeight: "90%",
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
  catRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  catText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.betclicRed,
    textTransform: "uppercase",
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollBody: {
    gap: 12,
    paddingBottom: 6,
  },
  card: {
    borderRadius: 14,
    backgroundColor: COLORS.elev,
    padding: 13,
    gap: 10,
  },
  question: {
    fontSize: 11.5,
    fontWeight: "500",
    color: COLORS.ink,
    lineHeight: 19,
  },
  pickRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  subLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.dim,
  },
  pickLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.ink,
  },
  oddsBadge: {
    borderRadius: 10,
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: COLORS.edge,
  },
  oddsText: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.betclicRed,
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
  rechargeBtn: {
    borderRadius: 8,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  rechargeText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: "#ffffff",
  },
  summaryBox: {
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  summaryLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.dim,
  },
  summaryVal: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  summaryWin: {
    fontSize: 12.5,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  actionsRow: {
    flexDirection: "row",
    gap: 8,
  },
  comboBtn: {
    height: 48,
    borderRadius: 13,
    paddingHorizontal: 13,
    backgroundColor: COLORS.elev,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  comboBtnActive: {
    backgroundColor: COLORS.outerSpace,
  },
  comboText: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.ink,
  },
  submitBtn: {
    flex: 1,
    height: 48,
    borderRadius: 13,
    backgroundColor: COLORS.betclicRed,
    alignItems: "center",
    justifyContent: "center",
  },
  submitText: {
    fontSize: 11.5,
    fontWeight: "500",
    color: "#ffffff",
    fontVariant: ["tabular-nums"],
  },
});
