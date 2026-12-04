import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  MessageSquare,
  Send,
  X,
  XCircle,
} from "lucide-react-native";
import { useApp } from "@/context/app-context";
import {
  api,
  type SmsPaymentAccountInfo,
  type SmsPaymentInfo,
} from "@/lib/api";
import { formatLocalAmount } from "@/lib/countries";
import { createIdempotencyKey } from "@/lib/http";
import { COLORS, triggerHaptic } from "@/theme/tokens";

type Step = "prepare" | "submit" | "wait" | "done" | "failed";

const POLL_INTERVAL_MS = 5_000;

const OPERATOR_TINT: Record<string, string> = {
  mtn: "#8a6d00",
  moov: "#0a63b0",
  celtiis: "#7c3aed",
};

/** « 30 min » / « 2 h 30 min » / « 30 jours » — fenêtre de validité. */
function formatWindowLabel(minutes: number): string {
  const total = Math.max(1, Math.round(Number.isFinite(minutes) ? minutes : 0));
  if (total >= 1440) {
    const days = Math.round(total / 1440);
    return `${days} jour${days > 1 ? "s" : ""}`;
  }
  if (total >= 60) {
    const hours = Math.floor(total / 60);
    const rest = total % 60;
    return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
  }
  return `${total} min`;
}

/** Temps restant lisible, quel que soit l'ordre de grandeur de la fenêtre. */
function mmss(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe >= 86_400) {
    const days = Math.floor(safe / 86_400);
    const hours = Math.floor((safe % 86_400) / 3_600);
    return hours > 0 ? `${days} j ${hours} h` : `${days} j`;
  }
  if (safe >= 3_600) {
    const hours = Math.floor(safe / 3_600);
    const minutes = Math.floor((safe % 3_600) / 60);
    return `${hours} h ${String(minutes).padStart(2, "0")} min`;
  }
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Parcours « Paiement par SMS » (Mobile Money USSD + confirmation SMS), porté
 * depuis le web (`src/components/sms-payment-sheet.tsx`) pour l'app Android :
 * création de la demande, affichage du numéro et du code USSD, saisie de l'ID
 * de transaction, suivi automatique toutes les 5 s, crédit du solde.
 */
export function SmsPaymentSheet({
  visible,
  amountLocal,
  currency,
  accounts,
  windowMinutes,
  onClose,
  onCredited,
}: {
  visible: boolean;
  amountLocal: number;
  currency: string;
  accounts: SmsPaymentAccountInfo[];
  windowMinutes: number;
  onClose: () => void;
  onCredited: () => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="slide"
      onRequestClose={onClose}
    >
      {visible ? (
        <SmsSheetBody
          amountLocal={amountLocal}
          currency={currency}
          accounts={accounts}
          windowMinutes={windowMinutes}
          onClose={onClose}
          onCredited={onCredited}
        />
      ) : null}
    </Modal>
  );
}

function SmsSheetBody({
  amountLocal,
  currency,
  accounts,
  windowMinutes,
  onClose,
  onCredited,
}: {
  amountLocal: number;
  currency: string;
  accounts: SmsPaymentAccountInfo[];
  windowMinutes: number;
  onClose: () => void;
  onCredited: () => void;
}) {
  const { toast, hapticsEnabled } = useApp();

  const [step, setStep] = useState<Step>("prepare");
  const [accountIndex, setAccountIndex] = useState(0);
  const account = accounts[accountIndex] ?? accounts[0] ?? null;

  const [payment, setPayment] = useState<SmsPaymentInfo | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [txnRef, setTxnRef] = useState("");
  const [declared, setDeclared] = useState(String(amountLocal));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"number" | "ussd" | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);
  // Nombre de lectures du statut depuis l'entrée en attente (message d'aide après ~60 s).
  const [waitTicks, setWaitTicks] = useState(0);
  // Le compteur ne vaut que pendant l'attente : toute autre étape le remet à zéro.
  useEffect(() => {
    if (step !== "wait") setWaitTicks(0);
  }, [step]);

  const inFlightRef = useRef(false);
  const idempotencyRef = useRef<string | null>(null);
  const creditedRef = useRef(false);

  const amountLabel = useMemo(
    () => formatLocalAmount(amountLocal, currency),
    [amountLocal, currency]
  );

  const markCredited = useCallback(() => {
    if (creditedRef.current) return;
    creditedRef.current = true;
    setStep("done");
    triggerHaptic("success", hapticsEnabled);
    toast({
      kind: "success",
      title: "Solde rechargé",
      description: "Paiement par SMS confirmé",
    });
    onCredited();
  }, [hapticsEnabled, onCredited, toast]);

  const createPayment = useCallback(
    async (operator: string | null) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setBusy(true);
      setError(null);
      if (!idempotencyRef.current) {
        idempotencyRef.current = createIdempotencyKey("smsdep");
      }
      try {
        const res = await api.payments.sms.create({
          amountLocal,
          operator,
          idempotencyKey: idempotencyRef.current,
        });
        setPayment(res.payment);
        setExpiresAt(new Date(res.payment.expiresAt).getTime());
        setSecondsLeft(res.payment.secondsLeft);
        if (res.payment.credited) {
          markCredited();
        } else if (res.payment.status === "submitted") {
          setStep("wait");
        } else if (res.payment.status === "expired" || res.payment.status === "rejected") {
          setFailReason(
            res.payment.reviewedNote ??
              `La fenêtre de ${formatWindowLabel(windowMinutes)} est dépassée. Créez une nouvelle demande.`
          );
          setStep("failed");
        }
      } catch (e) {
        idempotencyRef.current = null;
        setError(e instanceof Error ? e.message : "Impossible de créer la demande");
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [amountLocal, markCredited, windowMinutes]
  );

  // Une seule création par ouverture : le changement d'opérateur n'en recrée pas.
  useEffect(() => {
    void createPayment(account?.operator ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Compte à rebours local (l'API reste la source de vérité).
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () =>
      setSecondsLeft(Math.max(0, Math.round((expiresAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1_000);
    return () => clearInterval(id);
  }, [expiresAt]);

  // Suivi automatique : une lecture du statut toutes les 5 s tant que la
  // demande est ouverte et non résolue.
  useEffect(() => {
    const ref = payment?.ref;
    if (!ref || step === "done" || step === "failed") return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await api.payments.sms.status(ref);
        if (stopped) return;
        setPayment(res.payment);
        if (res.payment.credited) {
          markCredited();
          return;
        }
        setWaitTicks((n) => n + 1);
        if (res.payment.status === "expired") {
          setFailReason(
            `La fenêtre de ${formatWindowLabel(windowMinutes)} est dépassée. Créez une nouvelle demande.`
          );
          setStep("failed");
          return;
        }
        if (res.payment.status === "rejected") {
          setFailReason(res.payment.reviewedNote ?? "Demande refusée par un administrateur.");
          setStep("failed");
        }
      } catch {
        /* réseau instable : le prochain cycle réessaie */
      }
    };
    void poll();
    const id = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [markCredited, payment?.ref, step, windowMinutes]);

  const copy = async (value: string, kind: "number" | "ussd") => {
    if (!value) return;
    try {
      await Clipboard.setStringAsync(value);
      setCopied(kind);
      triggerHaptic("light", hapticsEnabled);
      setTimeout(() => setCopied(null), 1_800);
    } catch {
      toast({
        kind: "info",
        title: "Copie impossible",
        description: "Notez la valeur manuellement.",
      });
    }
  };

  const submitTxn = async () => {
    const ref = payment?.ref;
    if (!ref || busy) return;
    const cleanTxn = txnRef.trim();
    if (cleanTxn.length < 4) {
      setError("Saisissez la référence indiquée après « Ref : » dans le SMS (4 caractères minimum).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.payments.sms.submit(ref, {
        txnRef: cleanTxn,
        amountLocal: Number(declared.replace(/[^\d]/g, "")) || amountLocal,
      });
      setPayment(res.payment);
      if (res.payment.credited || res.matched) {
        markCredited();
      } else {
        setStep("wait");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Vérification impossible");
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    triggerHaptic("light", hapticsEnabled);
    onClose();
  };

  const restart = () => {
    creditedRef.current = false;
    idempotencyRef.current = null;
    setPayment(null);
    setExpiresAt(null);
    setSecondsLeft(null);
    setFailReason(null);
    setError(null);
    setTxnRef("");
    setDeclared(String(amountLocal));
    setStep("prepare");
    void createPayment(account?.operator ?? null);
  };

  const title =
    step === "done"
      ? "Paiement confirmé"
      : step === "failed"
        ? "Paiement non validé"
        : step === "wait"
          ? "Vérification en cours"
          : step === "submit"
            ? "Confirmez votre transfert"
            : "Payez par Mobile Money";

  const stepOrder: Step[] = ["prepare", "submit", "wait"];
  const activeIdx = Math.max(0, stepOrder.indexOf(step));

  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={close} />
      <View style={styles.sheet}>
        <View style={styles.grabber} />

        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.title}>
              {title}
              {step !== "done" && step !== "failed" ? ` · ${amountLabel}` : ""}
            </Text>
            <View style={styles.headerSubRow}>
              <MessageSquare size={11} color={COLORS.win} strokeWidth={2.4} />
              <Text numberOfLines={1} style={styles.headerSub}>
                Validation automatique par SMS de confirmation
              </Text>
            </View>
          </View>
          <Pressable onPress={close} style={styles.closeBtn} accessibilityLabel="Fermer">
            <X size={15} color={COLORS.ink} strokeWidth={2.3} />
          </Pressable>
        </View>

        <View style={styles.divider} />

        <ScrollView
          style={{ flexGrow: 0 }}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
        >
          {step !== "done" && step !== "failed" ? (
            <View style={styles.stepBar}>
              {["Payer", "ID", "Vérification"].map((label, i) => {
                const done = i < activeIdx;
                const current = i === activeIdx;
                return (
                  <View key={label} style={styles.stepItem}>
                    <View
                      style={[
                        styles.stepDot,
                        done && { backgroundColor: COLORS.win },
                        current && { backgroundColor: COLORS.betclicRed },
                      ]}
                    >
                      {done ? (
                        <Check size={9} color="#ffffff" strokeWidth={3} />
                      ) : (
                        <Text style={styles.stepDotText}>{i + 1}</Text>
                      )}
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[styles.stepLabel, current && { color: COLORS.ink }]}
                    >
                      {label}
                    </Text>
                    {i < 2 ? <View style={styles.stepLine} /> : null}
                  </View>
                );
              })}
            </View>
          ) : null}

          {step === "prepare" ? (
            <View style={{ gap: 12 }}>
              {accounts.length > 1 ? (
                <View>
                  <Text style={styles.caps}>Opérateur à utiliser</Text>
                  <View style={styles.operatorRow}>
                    {accounts.map((a, i) => {
                      const selected = i === accountIndex;
                      return (
                        <Pressable
                          key={a.operator}
                          onPress={() => setAccountIndex(i)}
                          style={[styles.operatorChip, selected && styles.operatorChipActive]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.operatorChipText,
                              selected && { color: COLORS.ink },
                            ]}
                          >
                            {a.label || a.operator.toUpperCase()}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={styles.amountCard}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.caps}>Montant exact à envoyer</Text>
                  <Text style={styles.amountValue}>{amountLabel}</Text>
                  <Text style={styles.hint}>
                    Frais de l&apos;opérateur à votre charge — un montant différent bloque la
                    validation.
                  </Text>
                </View>
                <View
                  style={[
                    styles.operatorBadge,
                    { borderColor: OPERATOR_TINT[account?.operator ?? "mtn"] ?? COLORS.edge },
                  ]}
                >
                  <Text
                    style={[
                      styles.operatorBadgeText,
                      { color: OPERATOR_TINT[account?.operator ?? "mtn"] ?? COLORS.ink },
                    ]}
                  >
                    {account?.label ?? "Mobile Money"}
                  </Text>
                </View>
              </View>

              <View>
                <Text style={styles.caps}>Numéro à payer</Text>
                <View style={styles.valueRow}>
                  <View style={styles.valueBox}>
                    {busy && !payment ? (
                      <ActivityIndicator size="small" color={COLORS.dim} />
                    ) : (
                      <Text selectable style={styles.valueText}>
                        {account?.number || "—"}
                      </Text>
                    )}
                  </View>
                  <Pressable
                    onPress={() => void copy(account?.number ?? "", "number")}
                    style={styles.copyBtn}
                  >
                    {copied === "number" ? (
                      <Check size={13} color={COLORS.win} strokeWidth={2.4} />
                    ) : (
                      <Copy size={13} color={COLORS.ink} strokeWidth={2.2} />
                    )}
                    <Text style={styles.copyText}>
                      {copied === "number" ? "Copié" : "Copier"}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <View>
                <Text style={styles.caps}>Code USSD</Text>
                <View style={styles.valueRow}>
                  <View style={styles.valueBox}>
                    <Text selectable style={[styles.valueText, styles.ussdText]}>
                      {account?.ussd || "—"}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => void copy(account?.ussd ?? "", "ussd")}
                    style={styles.copyBtn}
                  >
                    {copied === "ussd" ? (
                      <Check size={13} color={COLORS.win} strokeWidth={2.4} />
                    ) : (
                      <Copy size={13} color={COLORS.ink} strokeWidth={2.2} />
                    )}
                    <Text style={styles.copyText}>
                      {copied === "ussd" ? "Copié" : "Copier"}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.steps}>
                <Text style={styles.stepsLine}>1. Composez le code USSD, choisissez « transfert d&apos;argent ».</Text>
                <Text style={styles.stepsLine}>
                  2. Envoyez exactement {amountLabel} au {account?.number || "numéro affiché"}.
                </Text>
                <Text style={styles.stepsLine}>
                  3. Notez la référence indiquée après « Ref : » dans le SMS, puis continuez.
                </Text>
              </View>

              <View style={styles.steps}>
                <Text style={styles.stepsLine}>
                  Un SMS reçu il y a moins de {formatWindowLabel(windowMinutes)} est accepté, même
                  s&apos;il est arrivé avant la création de cette demande.
                </Text>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                disabled={!payment || busy}
                onPress={() => {
                  triggerHaptic("light", hapticsEnabled);
                  setError(null);
                  setStep("submit");
                }}
                style={[
                  styles.primaryBtn,
                  payment && !busy ? styles.primaryBtnReady : styles.primaryBtnDisabled,
                ]}
              >
                {busy && payment ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <>
                    <Send
                      size={14}
                      color={payment && !busy ? "#ffffff" : COLORS.dim}
                      strokeWidth={2.3}
                    />
                    <Text
                      style={[
                        styles.primaryBtnText,
                        !(payment && !busy) && styles.primaryBtnTextDisabled,
                      ]}
                    >
                      J&apos;ai envoyé l&apos;argent
                    </Text>
                  </>
                )}
              </Pressable>
              <Text style={styles.footNote}>
                Demande valable {formatWindowLabel(windowMinutes)} · validation automatique
              </Text>
            </View>
          ) : null}

          {step === "submit" ? (
            <View style={{ gap: 12 }}>
              <Text style={styles.blockTitle}>Référence du SMS (Ref)</Text>
              <Text style={styles.hint}>
                C&apos;est le numéro indiqué après « Ref : » dans le SMS de votre opérateur —
                par exemple 032549536824 pour Moov Money.
              </Text>
              <TextInput
                value={txnRef}
                onChangeText={setTxnRef}
                placeholder="032549536824"
                placeholderTextColor={COLORS.dim}
                autoCapitalize="characters"
                autoCorrect={false}
                style={styles.input}
              />
              <Text style={styles.blockTitle}>Montant réellement envoyé</Text>
              <TextInput
                value={declared}
                onChangeText={setDeclared}
                keyboardType="number-pad"
                placeholder={String(amountLocal)}
                placeholderTextColor={COLORS.dim}
                style={styles.input}
              />
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              <Pressable
                disabled={busy}
                onPress={() => void submitTxn()}
                style={[styles.primaryBtn, busy ? styles.primaryBtnDisabled : styles.primaryBtnReady]}
              >
                {busy ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <>
                    <CheckCircle2 size={14} color="#ffffff" strokeWidth={2.3} />
                    <Text style={styles.primaryBtnText}>Vérifier mon paiement</Text>
                  </>
                )}
              </Pressable>
              <Pressable onPress={() => setStep("prepare")} style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>Revenir au numéro à payer</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "wait" ? (
            <View style={{ gap: 12, alignItems: "center" }}>
              <ActivityIndicator size="large" color={COLORS.betclicRed} />
              <Text style={styles.waitTitle}>Nous vérifions votre transfert</Text>
              <Text style={styles.hintCenter}>
                L&apos;application lit les SMS de l&apos;opérateur et crédite votre solde
                automatiquement dès que le paiement est reconnu.
              </Text>
              <View style={styles.countdownRow}>
                <Clock size={13} color={COLORS.mist} strokeWidth={2.3} />
                <Text style={styles.countdownText}>
                  {secondsLeft != null ? mmss(secondsLeft) : "—"} restantes
                </Text>
                {payment && payment.attempts > 0 ? (
                  <Text style={styles.attemptsText}>· {payment.attempts} essai(s)</Text>
                ) : null}
              </View>
              {waitTicks >= 12 ? (
                <Text style={styles.hintCenter}>
                  Aucun SMS correspondant pour l&apos;instant. Vérifiez que la référence saisie
                  est identique à celle du SMS ; si le transfert est bien reçu, un administrateur
                  peut valider la demande.
                </Text>
              ) : null}
              <Pressable
                onPress={() => {
                  setError(null);
                  setWaitTicks(0);
                  setStep("submit");
                }}
                style={styles.primaryBtnReady}
              >
                <Text style={styles.primaryBtnText}>Saisir la référence du SMS</Text>
              </Pressable>
              <Text style={styles.footNote}>Vérification automatique toutes les 5 secondes</Text>
            </View>
          ) : null}

          {step === "done" ? (
            <View style={{ gap: 10, alignItems: "center" }}>
              <View style={styles.doneCircle}>
                <CheckCircle2 size={26} color={COLORS.win} strokeWidth={2.4} />
              </View>
              <Text style={styles.doneTitle}>Solde rechargé</Text>
              <Text style={styles.hintCenter}>
                Votre dépôt de {amountLabel} a été confirmé et crédité.
              </Text>
              <Pressable onPress={close} style={[styles.primaryBtnReady, { alignSelf: "stretch" }]}>
                <Text style={styles.primaryBtnText}>Fermer</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "failed" ? (
            <View style={{ gap: 10, alignItems: "center" }}>
              <View style={[styles.doneCircle, { backgroundColor: COLORS.redSoft }]}>
                <XCircle size={26} color={COLORS.betclicRed} strokeWidth={2.3} />
              </View>
              <Text style={styles.doneTitle}>Paiement non validé</Text>
              <Text style={styles.hintCenter}>{failReason ?? "La demande n'a pas abouti."}</Text>
              <Pressable
                onPress={restart}
                style={[styles.primaryBtnReady, { alignSelf: "stretch" }]}
              >
                <Text style={styles.primaryBtnText}>Nouvelle demande</Text>
              </Pressable>
              <Pressable onPress={close} style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>Fermer</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(17, 24, 39, 0.45)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingBottom: 18,
    maxHeight: "90%",
  },
  grabber: {
    alignSelf: "center",
    marginTop: 8,
    height: 4,
    width: 40,
    borderRadius: 2,
    backgroundColor: COLORS.edge,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 8,
  },
  headerSubRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  title: { color: COLORS.ink, fontSize: 13.5, fontWeight: "700" },
  headerSub: { color: COLORS.mist, fontSize: 10.5 },
  closeBtn: {
    height: 30,
    width: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.elev,
  },
  divider: { height: 1, backgroundColor: COLORS.edge },
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 },

  stepBar: { flexDirection: "row", alignItems: "center", marginBottom: 12 },
  stepItem: { flexDirection: "row", alignItems: "center", flex: 1, gap: 5 },
  stepDot: {
    height: 19,
    width: 19,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.elev,
  },
  stepDotText: { color: COLORS.dim, fontSize: 9, fontWeight: "700" },
  stepLabel: { color: COLORS.mist, fontSize: 9.5, fontWeight: "600", flexShrink: 1 },
  stepLine: { flex: 1, height: 1, backgroundColor: COLORS.edge, marginLeft: 4 },

  caps: {
    color: COLORS.mist,
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    marginBottom: 5,
  },
  operatorRow: { flexDirection: "row", gap: 6 },
  operatorChip: {
    flex: 1,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    borderRadius: 9,
    paddingVertical: 7,
    alignItems: "center",
  },
  operatorChipActive: { borderColor: COLORS.betclicRed, backgroundColor: COLORS.redSoft },
  operatorChipText: { color: COLORS.mist, fontSize: 10, fontWeight: "700" },

  amountCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    borderRadius: 12,
    padding: 11,
  },
  amountValue: { color: COLORS.ink, fontSize: 19, fontWeight: "800" },
  hint: { color: COLORS.dim, fontSize: 10, lineHeight: 14, marginTop: 2 },
  hintCenter: { color: COLORS.mist, fontSize: 11, lineHeight: 15, textAlign: "center" },
  operatorBadge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    alignSelf: "flex-start",
    backgroundColor: "#ffffff",
  },
  operatorBadgeText: { fontSize: 9, fontWeight: "700" },

  valueRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  valueBox: {
    flex: 1,
    minHeight: 42,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 11,
    backgroundColor: "#ffffff",
    paddingHorizontal: 11,
  },
  valueText: { color: COLORS.ink, fontSize: 13, fontWeight: "700", letterSpacing: 0.4 },
  ussdText: { fontSize: 14, letterSpacing: 1.1 },
  copyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 42,
    paddingHorizontal: 11,
    borderRadius: 11,
    backgroundColor: COLORS.elev,
  },
  copyText: { color: COLORS.ink, fontSize: 10, fontWeight: "600" },

  steps: {
    backgroundColor: COLORS.edgeSoft,
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 3,
  },
  stepsLine: { color: COLORS.mist, fontSize: 10, lineHeight: 14 },

  errorText: {
    color: COLORS.betclicRed,
    fontSize: 10.5,
    fontWeight: "600",
    backgroundColor: COLORS.redSoft,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },

  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    borderRadius: 12,
  },
  primaryBtnReady: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.win,
    paddingHorizontal: 14,
  },
  primaryBtnDisabled: { backgroundColor: COLORS.elev },
  primaryBtnText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  primaryBtnTextDisabled: { color: COLORS.dim },
  ghostBtn: { alignItems: "center", justifyContent: "center", height: 34 },
  ghostBtnText: { color: COLORS.mist, fontSize: 11, fontWeight: "600" },
  footNote: { color: COLORS.dim, fontSize: 9.5, textAlign: "center" },

  blockTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "700" },
  input: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 11,
    backgroundColor: "#ffffff",
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: "600",
    paddingHorizontal: 11,
    paddingVertical: 11,
  },

  waitTitle: { color: COLORS.ink, fontSize: 14, fontWeight: "700", textAlign: "center" },
  countdownRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  countdownText: { color: COLORS.ink, fontSize: 12, fontWeight: "700" },
  attemptsText: { color: COLORS.dim, fontSize: 10.5 },

  doneCircle: {
    height: 54,
    width: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.winSoft,
  },
  doneTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800" },
});
