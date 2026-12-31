import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useRef, useState } from "react";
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
import Svg, { Rect } from "react-native-svg";
import QRCode from "qrcode";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Coins,
  Copy,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react-native";
import { useApp } from "@/context/app-context";
import { api, type CryptoPaymentInfo } from "@/lib/api";
import { cryptoPaymentStatusLabel } from "@/lib/deposit-options";
import { createIdempotencyKey } from "@/lib/http";
import { COLORS, triggerHaptic } from "@/theme/tokens";

type Step = "amount" | "prepare" | "submit" | "wait" | "done" | "failed";

const POLL_INTERVAL_MS = 10_000;
const TXID_RE = /^(0x)?[0-9a-fA-F]{64}$/;

/** QR code de l'adresse de réception (rendu SVG, comme les codes de transfert). */
function AddressQr({ value }: { value: string }) {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  return (
    <Svg width={150} height={150} viewBox={`0 0 ${size + 8} ${size + 8}`}>
      <Rect x={0} y={0} width={size + 8} height={size + 8} fill="#ffffff" />
      {Array.from(qr.modules.data, (dark, i) =>
        dark ? (
          <Rect
            key={i}
            x={(i % size) + 4}
            y={Math.floor(i / size) + 4}
            width={1}
            height={1}
            fill={COLORS.ink}
          />
        ) : null
      )}
    </Svg>
  );
}

/**
 * Parcours « Dépôt USDT (TRON/TRC20) », porté depuis le web
 * (`src/components/crypto-payment-sheet.tsx`) pour l'app Android :
 * montant USDT, adresse de réception + QR code, saisie du TXID, vérification
 * on-chain suivie automatiquement, crédit après confirmation.
 */
export function CryptoPaymentSheet({
  visible,
  amountUsdt,
  amountLabel,
  onClose,
  onCredited,
}: {
  visible: boolean;
  amountUsdt: number;
  amountLabel: string;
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
        <CryptoSheetBody
          amountUsdt={amountUsdt}
          amountLabel={amountLabel}
          onClose={onClose}
          onCredited={onCredited}
        />
      ) : null}
    </Modal>
  );
}

function CryptoSheetBody({
  amountUsdt,
  amountLabel,
  onClose,
  onCredited,
}: {
  amountUsdt: number;
  amountLabel: string;
  onClose: () => void;
  onCredited: () => void;
}) {
  const { toast, hapticsEnabled } = useApp();

  const [step, setStep] = useState<Step>("amount");
  const [amountText, setAmountText] = useState(String(amountUsdt));
  const [payment, setPayment] = useState<CryptoPaymentInfo | null>(null);
  const [txid, setTxid] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"address" | "amount" | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);
  const [waitTicks, setWaitTicks] = useState(0);

  useEffect(() => {
    if (step !== "wait") setWaitTicks(0);
  }, [step]);

  const inFlightRef = useRef(false);
  const idempotencyRef = useRef<string | null>(null);
  const creditedRef = useRef(false);

  const parsedUsdt = Number(amountText.replace(",", "."));
  const amountValid =
    Number.isFinite(parsedUsdt) &&
    parsedUsdt > 0 &&
    /^\d+(\.\d{1,6})?$/.test(amountText.trim().replace(",", "."));

  const markCredited = useCallback(() => {
    if (creditedRef.current) return;
    creditedRef.current = true;
    setStep("done");
    triggerHaptic("success", hapticsEnabled);
    toast({
      kind: "success",
      title: "Solde rechargé",
      description: "Dépôt USDT confirmé sur TRON",
    });
    onCredited();
  }, [hapticsEnabled, onCredited, toast]);

  const createPayment = useCallback(async () => {
    if (inFlightRef.current || !amountValid) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    if (!idempotencyRef.current) idempotencyRef.current = createIdempotencyKey("crydep");
    try {
      const res = await api.payments.crypto.create({
        amountUsdt: parsedUsdt,
        idempotencyKey: idempotencyRef.current,
      });
      setPayment(res.payment);
      if (res.payment.credited) {
        markCredited();
      } else if (res.payment.status === "verifying" || res.payment.status === "detected") {
        setStep("wait");
      } else {
        setStep("prepare");
      }
    } catch (e) {
      idempotencyRef.current = null;
      setError(e instanceof Error ? e.message : "Impossible de créer la demande de dépôt");
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [amountValid, markCredited, parsedUsdt]);

  // Suivi automatique : une lecture du statut toutes les 10 s pendant l'attente.
  useEffect(() => {
    const ref = payment?.ref;
    if (!ref || step !== "wait") return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await api.payments.crypto.status(ref);
        if (stopped) return;
        setPayment(res.payment);
        if (res.payment.credited) {
          markCredited();
          return;
        }
        setWaitTicks((n) => n + 1);
        if (res.payment.status === "expired") {
          setFailReason("Cette demande a expiré ou la transaction est introuvable. Créez une nouvelle demande.");
          setStep("failed");
        } else if (
          res.payment.status === "invalid" ||
          res.payment.status === "already_used" ||
          res.payment.status === "failed"
        ) {
          setFailReason(res.payment.failReason ?? cryptoPaymentStatusLabel(res.payment.status));
          setStep("failed");
        }
      } catch {
        /* réseau instable : le prochain cycle réessaiera */
      }
    };
    void poll();
    const id = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [markCredited, payment?.ref, step]);

  const copy = async (value: string, kind: "address" | "amount") => {
    try {
      await Clipboard.setStringAsync(value);
      triggerHaptic("light", hapticsEnabled);
      setCopied(kind);
      setTimeout(() => setCopied(null), 1_800);
    } catch {
      toast({ kind: "info", title: "Copie impossible", description: "Notez la valeur manuellement." });
    }
  };

  const submitTx = async () => {
    const ref = payment?.ref;
    const clean = txid.trim();
    if (!ref || busy || !TXID_RE.test(clean)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.payments.crypto.submit(ref, {
        txHash: clean.replace(/^0x/i, "").toLowerCase(),
      });
      setPayment(res.payment);
      if (res.payment.credited) {
        markCredited();
      } else if (res.payment.status === "detected" || res.payment.status === "verifying") {
        setStep("wait");
      } else {
        setFailReason(res.payment.failReason ?? cryptoPaymentStatusLabel(res.payment.status));
        setStep("failed");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Vérification impossible");
    } finally {
      setBusy(false);
    }
  };

  const restart = () => {
    setPayment(null);
    setTxid("");
    setFailReason(null);
    setError(null);
    idempotencyRef.current = null;
    creditedRef.current = false;
    setStep("amount");
  };

  const close = () => {
    triggerHaptic("light", hapticsEnabled);
    onClose();
  };

  const address = payment?.receivingAddress ?? null;
  const usdtAmount = payment ? payment.amountUsdt : parsedUsdt;
  const canRetryTxid =
    step === "failed" &&
    payment != null &&
    payment.status !== "expired" &&
    payment.status !== "failed";
  const title =
    step === "done"
      ? "Paiement confirmé"
      : step === "failed"
        ? "Transaction non validée"
        : step === "wait"
          ? "Vérification en cours"
          : step === "submit"
            ? "Confirmez votre envoi"
            : step === "prepare"
              ? "Envoyez vos USDT"
              : "Dépôt USDT (TRON)";

  const steps: Array<{ id: Step; label: string }> = [
    { id: "amount", label: "Montant" },
    { id: "prepare", label: "Envoi" },
    { id: "submit", label: "TXID" },
    { id: "wait", label: "Vérif." },
  ];
  const order = steps.map((s) => s.id);

  return (
    <View style={styles.backdrop}>
      <View style={styles.sheet}>
        <View style={styles.grabber} />
        <View style={styles.header}>
          <Text style={styles.title}>
            {title}
            {payment && step !== "done" && step !== "failed" ? ` · ${payment.amountUsdt} USDT` : ""}
          </Text>
          <Pressable onPress={close} style={styles.closeBtn} accessibilityLabel="Fermer">
            <X size={15} color={COLORS.ink} strokeWidth={2.4} />
          </Pressable>
        </View>
        <View style={styles.divider} />

        <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
          {step !== "done" && step !== "failed" ? (
            <View style={styles.stepBar}>
              {steps.map((s, i) => {
                const activeIdx = order.indexOf(step);
                const done = i < activeIdx;
                const current = i === activeIdx;
                return (
                  <View key={s.id} style={styles.stepItem}>
                    <View
                      style={[
                        styles.stepDot,
                        done && styles.stepDotDone,
                        current && styles.stepDotCurrent,
                      ]}
                    >
                      {done ? (
                        <Check size={10} color="#fff" strokeWidth={3} />
                      ) : (
                        <Text
                          style={[
                            styles.stepDotText,
                            current && styles.stepDotTextCurrent,
                          ]}
                        >
                          {i + 1}
                        </Text>
                      )}
                    </View>
                    <Text style={[styles.stepLabel, current && styles.stepLabelCurrent]}>
                      {s.label}
                    </Text>
                    {i < steps.length - 1 ? <View style={styles.stepLine} /> : null}
                  </View>
                );
              })}
            </View>
          ) : null}

          {step === "amount" ? (
            <View style={styles.section}>
              <View style={styles.note}>
                <Coins size={15} color={COLORS.betclicRed} strokeWidth={2.2} />
                <Text style={styles.noteText}>
                  <Text style={styles.noteStrong}>USDT · TRON (TRC20)</Text> — envoyez uniquement
                  des USDT sur le réseau TRON vers l'adresse affichée à l'étape suivante, puis
                  collez votre TXID pour la vérification automatique.
                </Text>
              </View>

              <View>
                <Text style={styles.caps}>Montant à envoyer (USDT)</Text>
                <View style={styles.inputRow}>
                  <TextInput
                    value={amountText}
                    onChangeText={(v) => {
                      setAmountText(v.replace(/[^0-9.,]/g, ""));
                      if (error) setError(null);
                    }}
                    keyboardType="decimal-pad"
                    style={styles.inputAmount}
                    accessibilityLabel="Montant en USDT"
                  />
                  <Text style={styles.inputSuffix}>USDT</Text>
                </View>
                <Text style={styles.hint}>
                  Équivalent indicatif de {amountLabel} au taux affiché après création. Le
                  montant exact envoyé sera vérifié sur la chaîne.
                </Text>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                disabled={!amountValid || busy}
                onPress={() => void createPayment()}
                style={[styles.cta, (!amountValid || busy) && styles.ctaDisabled]}
              >
                {busy ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <ArrowRight size={15} color="#fff" strokeWidth={2.4} />
                )}
                <Text style={styles.ctaText}>Afficher l'adresse de réception</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "prepare" ? (
            <View style={styles.section}>
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <View>
                    <Text style={styles.caps}>Montant exact à envoyer</Text>
                    <Text style={styles.bigAmount}>{usdtAmount} USDT</Text>
                    <Text style={styles.hint}>
                      TRON (TRC20) uniquement — tout autre réseau ou token sera rejeté.
                    </Text>
                  </View>
                  <Pressable
                    disabled={!address}
                    onPress={() => address && void copy(String(usdtAmount), "amount")}
                    style={styles.copyBtn}
                  >
                    {copied === "amount" ? (
                      <Check size={12} color={COLORS.win} strokeWidth={2.6} />
                    ) : (
                      <Copy size={12} color={COLORS.ink} strokeWidth={2.2} />
                    )}
                    <Text style={styles.copyText}>{copied === "amount" ? "Copié" : "Copier"}</Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.qrBox}>
                {address ? (
                  <AddressQr value={address} />
                ) : (
                  <ActivityIndicator color={COLORS.dim} />
                )}
              </View>

              <View>
                <Text style={styles.caps}>Adresse de réception (TRC20)</Text>
                <View style={styles.copyRow}>
                  <View style={styles.copyField}>
                    <Text style={styles.addressText} numberOfLines={1}>
                      {address ?? "—"}
                    </Text>
                  </View>
                  <Pressable
                    disabled={!address}
                    onPress={() => address && void copy(address, "address")}
                    style={styles.copyBtnWide}
                  >
                    {copied === "address" ? (
                      <Check size={13} color={COLORS.win} strokeWidth={2.6} />
                    ) : (
                      <Copy size={13} color={COLORS.ink} strokeWidth={2.2} />
                    )}
                    <Text style={styles.copyText}>{copied === "address" ? "Copié" : "Copier"}</Text>
                  </Pressable>
                </View>
                <Text style={styles.hint}>
                  Référence {payment?.ref ?? "—"} · vérifiez toujours l'adresse complète avant
                  l'envoi.
                </Text>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                disabled={!payment?.ref || busy}
                onPress={() => setStep("submit")}
                style={[styles.ctaWin, !(payment?.ref) && styles.ctaDisabled]}
              >
                {busy ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Send size={14} color="#fff" strokeWidth={2.3} />
                )}
                <Text style={styles.ctaText}>J'ai envoyé les USDT</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "submit" ? (
            <View style={styles.section}>
              <View style={styles.noteFlat}>
                <Text style={styles.noteText}>
                  Collez le <Text style={styles.noteStrong}>TXID</Text> (64 caractères
                  hexadécimaux) de votre transfert USDT (TRC20). Le serveur vérifie directement
                  sur la chaîne TRON : token, destinataire, montant exact et confirmations.
                </Text>
              </View>

              <View>
                <Text style={styles.caps}>TXID de la transaction</Text>
                <TextInput
                  value={txid}
                  onChangeText={(v) => {
                    setTxid(v.trim());
                    if (error) setError(null);
                  }}
                  placeholder="a1b2c3… (64 caractères)"
                  placeholderTextColor={COLORS.dim}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.inputMono}
                />
                <Text style={styles.hint}>
                  Montant attendu : <Text style={styles.noteStrong}>{usdtAmount} USDT</Text> vers{" "}
                  {address ?? "l'adresse affichée"}.
                </Text>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                disabled={busy || !TXID_RE.test(txid.trim())}
                onPress={() => void submitTx()}
                style={[
                  styles.cta,
                  (busy || !TXID_RE.test(txid.trim())) && styles.ctaDisabled,
                ]}
              >
                {busy ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <ArrowRight size={15} color="#fff" strokeWidth={2.4} />
                )}
                <Text style={styles.ctaText}>Vérifier mon TXID</Text>
              </Pressable>
              <Pressable onPress={() => setStep("prepare")} style={styles.secondaryBtn}>
                <Text style={styles.secondaryText}>Revoir l'adresse de réception</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "wait" ? (
            <View style={styles.section}>
              <View style={styles.waitBox}>
                <ActivityIndicator size="large" color={COLORS.betclicRed} />
                <Text style={styles.waitTitle}>
                  {payment ? cryptoPaymentStatusLabel(payment.status) : "Vérification en cours"}
                </Text>
                {payment?.status === "detected" && payment.confirmations != null ? (
                  <Text style={styles.hintCenter}>
                    {payment.confirmations} confirmation(s) — le crédit intervient au seuil requis.
                  </Text>
                ) : null}
              </View>

              <View style={styles.card}>
                <Row label="Référence" value={payment?.ref ?? "—"} mono />
                <Row label="Montant" value={`${usdtAmount} USDT`} />
                <Row label="Réseau" value="TRON (TRC20)" />
                <Row label="TXID" value={txid || payment?.txHash || "—"} mono />
              </View>

              <View style={styles.note}>
                <ShieldCheck size={13} color={COLORS.win} strokeWidth={2.4} />
                <Text style={styles.noteText}>
                  Vous pouvez fermer cette fenêtre. Le crédit n'intervient qu'après confirmation
                  complète de la transaction sur TRON ; contactez le support si besoin.
                </Text>
              </View>

              {waitTicks >= 6 ? (
                <View style={styles.warn}>
                  <Text style={styles.noteText}>
                    La transaction n'est pas encore confirmée. Vérifiez que le TXID collé est bien
                    celui du transfert USDT (TRC20) et patientez quelques instants.
                  </Text>
                </View>
              ) : null}

              <Pressable onPress={close} style={styles.secondaryBtn}>
                <Text style={styles.secondaryText}>Fermer et suivre plus tard</Text>
              </Pressable>
              <Pressable
                onPress={() => setStep("submit")}
                style={styles.linkBtn}
              >
                <Text style={styles.linkText}>Modifier le TXID ?</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "done" ? (
            <View style={styles.resultBox}>
              <View style={styles.resultIconWin}>
                <CheckCircle2 size={28} color={COLORS.win} strokeWidth={2.4} />
              </View>
              <Text style={styles.resultTitle}>Solde rechargé</Text>
              <Text style={styles.resultText}>
                Votre dépôt de {usdtAmount} USDT a été confirmé sur TRON et crédité sur votre compte.
              </Text>
              <Pressable onPress={close} style={styles.cta}>
                <Text style={styles.ctaText}>Continuer</Text>
              </Pressable>
            </View>
          ) : null}

          {step === "failed" ? (
            <View style={styles.resultBox}>
              <View style={styles.resultIconFail}>
                <XCircle size={26} color={COLORS.betclicRed} strokeWidth={2.4} />
              </View>
              <Text style={styles.resultTitle}>Transaction non validée</Text>
              <Text style={styles.resultText}>
                {failReason ?? "La transaction n'a pas pu être vérifiée."}
              </Text>
              <Text style={styles.hintCenter}>
                Si vous avez bien envoyé les USDT, contactez le support avec la référence{" "}
                {payment?.ref ?? "—"}.
              </Text>
              <View style={styles.resultActions}>
                <Pressable onPress={close} style={[styles.secondaryBtn, styles.flex1]}>
                  <Text style={styles.secondaryText}>Fermer</Text>
                </Pressable>
                {canRetryTxid ? (
                  <Pressable
                    onPress={() => {
                      setFailReason(null);
                      setStep("submit");
                    }}
                    style={[styles.cta, styles.flex1]}
                  >
                    <Text style={styles.ctaText}>Modifier le TXID</Text>
                  </Pressable>
                ) : (
                  <Pressable onPress={restart} style={[styles.cta, styles.flex1]}>
                    <Text style={styles.ctaText}>Recommencer</Text>
                  </Pressable>
                )}
              </View>
            </View>
          ) : null}
        </ScrollView>
      </View>
    </View>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, mono && styles.rowMono]} numberOfLines={1}>
        {value}
      </Text>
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
    maxHeight: "92%",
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
  title: { flex: 1, color: COLORS.ink, fontSize: 13.5, fontWeight: "700" },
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
  section: { gap: 12 },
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
  stepDotDone: { backgroundColor: COLORS.win },
  stepDotCurrent: { backgroundColor: COLORS.betclicRed },
  stepDotText: { color: COLORS.dim, fontSize: 9, fontWeight: "700" },
  stepDotTextCurrent: { color: "#fff" },
  stepLabel: { color: COLORS.mist, fontSize: 9.5, fontWeight: "600", flexShrink: 1 },
  stepLabelCurrent: { color: COLORS.ink },
  stepLine: { flex: 1, height: 1, backgroundColor: COLORS.edge, marginLeft: 4 },
  caps: {
    color: COLORS.mist,
    fontSize: 9.5,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    marginBottom: 5,
  },
  note: {
    flexDirection: "row",
    gap: 8,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    padding: 10,
  },
  noteFlat: { borderRadius: 12, backgroundColor: COLORS.elev, padding: 10 },
  noteText: { flex: 1, fontSize: 10.5, lineHeight: 15, color: COLORS.mist },
  noteStrong: { color: COLORS.ink, fontWeight: "700" },
  hint: { fontSize: 9.5, color: COLORS.dim, marginTop: 4, lineHeight: 13 },
  hintCenter: { fontSize: 10, color: COLORS.dim, textAlign: "center", lineHeight: 14 },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 12,
  },
  inputAmount: { flex: 1, fontSize: 15, fontWeight: "700", color: COLORS.ink },
  inputSuffix: { fontSize: 10.5, fontWeight: "600", color: COLORS.dim },
  inputMono: {
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 12,
    fontSize: 12,
    color: COLORS.ink,
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    padding: 12,
    gap: 6,
  },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 },
  bigAmount: { fontSize: 19, fontWeight: "700", color: COLORS.ink },
  qrBox: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#fff",
    padding: 12,
    minHeight: 174,
    justifyContent: "center",
  },
  copyRow: { flexDirection: "row", gap: 6, alignItems: "center" },
  copyField: {
    flex: 1,
    height: 40,
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 12,
  },
  addressText: { fontSize: 11, fontWeight: "600", color: COLORS.ink },
  copyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  copyBtnWide: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 12,
    height: 40,
  },
  copyText: { fontSize: 10, fontWeight: "600", color: COLORS.ink },
  errorText: {
    borderRadius: 10,
    backgroundColor: "rgba(220, 38, 38, 0.10)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 10.5,
    color: COLORS.betclicRed,
    overflow: "hidden",
  },
  cta: {
    flexDirection: "row",
    height: 42,
    borderRadius: 12,
    backgroundColor: COLORS.betclicRed,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  ctaWin: {
    flexDirection: "row",
    height: 42,
    borderRadius: 12,
    backgroundColor: COLORS.win,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  ctaDisabled: { backgroundColor: COLORS.elev },
  ctaText: { fontSize: 11.5, fontWeight: "700", color: "#fff" },
  secondaryBtn: {
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: { fontSize: 11, fontWeight: "600", color: COLORS.ink },
  linkBtn: { alignItems: "center", paddingVertical: 2 },
  linkText: { fontSize: 10.5, fontWeight: "600", color: COLORS.win },
  waitBox: { alignItems: "center", gap: 8, paddingVertical: 6 },
  waitTitle: { fontSize: 11.5, fontWeight: "700", color: COLORS.ink, textAlign: "center" },
  warn: {
    borderRadius: 12,
    backgroundColor: "rgba(220, 38, 38, 0.08)",
    padding: 10,
  },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  rowLabel: { fontSize: 10.5, color: COLORS.mist },
  rowValue: { fontSize: 10.5, fontWeight: "600", color: COLORS.ink, flexShrink: 1 },
  rowMono: { fontSize: 10 },
  resultBox: { alignItems: "center", gap: 8, paddingVertical: 14 },
  resultIconWin: {
    height: 56,
    width: 56,
    borderRadius: 28,
    backgroundColor: "rgba(22, 163, 74, 0.15)",
    alignItems: "center",
    justifyContent: "center",
  },
  resultIconFail: {
    height: 56,
    width: 56,
    borderRadius: 28,
    backgroundColor: "rgba(220, 38, 38, 0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  resultTitle: { fontSize: 14, fontWeight: "700", color: COLORS.ink, textAlign: "center" },
  resultText: { fontSize: 11, lineHeight: 16, color: COLORS.mist, textAlign: "center" },
  resultActions: { flexDirection: "row", gap: 8, alignSelf: "stretch", marginTop: 8 },
  flex1: { flex: 1 },
});
