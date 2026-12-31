"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useDragControls } from "framer-motion";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Coins,
  Copy,
  Loader2,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import QRCode from "qrcode";
import { api, type CryptoPayment } from "@/lib/api";
import { playUiSound, triggerHaptic } from "@/lib/feedback";
import { generateIdempotencyKey } from "@/lib/odds-lock";
import { useApp } from "@/components/providers";
import { cn } from "@/lib/format";
import { cryptoPaymentStatusLabel } from "@/lib/deposit-options";
import { formatEurAsCurrency } from "@/lib/countries";

export interface CryptoPaymentSession {
  /** Montant USDT proposé (converti du montant saisi dans la devise du compte). */
  amountUsdt: number;
  /** Libellé du montant dans la devise du compte, pour les textes d’aide. */
  amountLabel: string;
  /** Demande déjà créée (reprise depuis l'historique). */
  initialRef?: string;
}

type Step = "amount" | "prepare" | "submit" | "wait" | "done" | "failed";

const POLL_INTERVAL_MS = 5_000;
/** TXID TRON : 64 caractères hexadécimaux (préfixe `0x` toléré côté saisie). */
const TXID_RE = /^(0x)?[0-9a-fA-F]{64}$/;

/** QR code SVG (même rendu que les codes de transfert). */
function AddressQr({ value }: { value: string }) {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  return (
    <svg
      role="img"
      aria-label="QR code de l’adresse de réception USDT (TRC20)"
      viewBox={`0 0 ${size + 8} ${size + 8}`}
      className="mx-auto h-44 w-44"
      shapeRendering="crispEdges"
    >
      <rect width={size + 8} height={size + 8} fill="white" />
      {Array.from(qr.modules.data, (dark, i) =>
        dark ? (
          <rect
            key={i}
            x={(i % size) + 4}
            y={Math.floor(i / size) + 4}
            width="1"
            height="1"
            fill="#151b2b"
          />
        ) : null
      )}
    </svg>
  );
}

export function CryptoPaymentSheet({
  session,
  onClose,
}: {
  session: CryptoPaymentSession | null;
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {session ? (
        <CryptoPaymentSheetBody
          key={`${session.amountUsdt}-${session.initialRef ?? "new"}`}
          session={session}
          onClose={onClose}
        />
      ) : null}
    </AnimatePresence>
  );
}

function CryptoPaymentSheetBody({
  session,
  onClose,
}: {
  session: CryptoPaymentSession;
  onClose: () => void;
}) {
  const { applyUser, bumpBets, currency, setBalance, toast, user } = useApp();
  const dragControls = useDragControls();

  const [step, setStep] = useState<Step>(session.initialRef ? "wait" : "amount");
  const [amountText, setAmountText] = useState(String(session.amountUsdt));
  const [ref, setRef] = useState<string | null>(session.initialRef ?? null);
  const [payment, setPayment] = useState<CryptoPayment | null>(null);
  const [txid, setTxid] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"address" | "amount" | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);
  const [waitTicks, setWaitTicks] = useState(0);

  const inFlightRef = useRef(false);
  const idempotencyRef = useRef<string | null>(null);
  const handledSuccessRef = useRef(false);

  const creditSucceeded = useCallback(async () => {
    if (handledSuccessRef.current) return;
    handledSuccessRef.current = true;
    try {
      const [settingsRes, walletRes] = await Promise.all([
        api.settings().catch(() => null),
        api.wallet({ forceRefresh: true }).catch(() => null),
      ]);
      if (settingsRes?.user) applyUser(settingsRes.user);
      else if (walletRes && typeof walletRes.balance === "number") setBalance(walletRes.balance);
      bumpBets();
    } catch {
      /* le solde se rafraîchira à la navigation suivante */
    }
    playUiSound(user?.sound, "win");
    triggerHaptic(user?.haptics, [18, 28]);
    setStep("done");
    toast({ kind: "success", title: "Solde rechargé", description: "Dépôt USDT confirmé sur TRON" });
  }, [applyUser, bumpBets, setBalance, toast, user?.haptics, user?.sound]);

  const parsedUsdt = Number(amountText.replace(",", "."));
  const amountValid =
    Number.isFinite(parsedUsdt) && parsedUsdt > 0 && /^\d+(\.\d{1,6})?$/.test(amountText.trim().replace(",", "."));

  // Création de la demande : la fenêtre de validité démarre quand le joueur
  // voit l'adresse. Le montant confirmé ici est figé côté serveur.
  const createPayment = useCallback(async () => {
    if (inFlightRef.current || !amountValid) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    if (!idempotencyRef.current) idempotencyRef.current = generateIdempotencyKey("crydep");
    try {
      const res = await api.payments.crypto.create({
        amountUsdt: parsedUsdt,
        idempotencyKey: idempotencyRef.current,
      });
      setPayment(res.payment);
      setRef(res.payment.ref);
      if (res.payment.status === "credited") {
        await creditSucceeded();
      } else if (
        res.payment.status === "verifying" ||
        res.payment.status === "detected"
      ) {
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
  }, [amountValid, creditSucceeded, parsedUsdt]);

  // Reprise d'une demande existante : on charge son état courant.
  useEffect(() => {
    if (!session.initialRef) return;
    let stopped = false;
    api.payments.crypto
      .status(session.initialRef)
      .then(async (res) => {
        if (stopped) return;
        setPayment(res.payment);
        if (res.payment.txHash) setTxid(res.payment.txHash);
        if (res.payment.credited) await creditSucceeded();
      })
      .catch(() => {
        /* le polling ci-dessous réessaiera */
      });
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Suivi en direct : une requête toutes les 5 secondes, arrêtée dès l'issue.
  useEffect(() => {
    if (!ref || step !== "wait") return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await api.payments.crypto.status(ref);
        if (stopped) return;
        setPayment(res.payment);
        if (res.payment.credited) {
          await creditSucceeded();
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
        /* réseau instable : le prochain cycle réessaie */
      }
    };
    void poll();
    const id = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [creditSucceeded, ref, step]);

  const copy = async (value: string, kind: "address" | "amount") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      triggerHaptic(user?.haptics, [8]);
      setTimeout(() => setCopied(null), 1_800);
    } catch {
      toast({ kind: "info", title: "Copie impossible", description: "Notez la valeur manuellement." });
    }
  };

  const submitTx = async () => {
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
        await creditSucceeded();
      } else if (res.payment.status === "detected" || res.payment.status === "verifying") {
        setWaitTicks(0);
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
    setRef(null);
    setPayment(null);
    setTxid("");
    setFailReason(null);
    setError(null);
    idempotencyRef.current = null;
    handledSuccessRef.current = false;
    setStep("amount");
  };

  const close = () => {
    triggerHaptic(user?.haptics, [6]);
    onClose();
  };

  const address = payment?.receivingAddress ?? null;
  const usdtAmount = payment ? payment.amountUsdt : parsedUsdt;
  const eurLabel = payment
    ? formatEurAsCurrency(payment.creditedAmountEur ?? payment.amountEur, currency)
    : null;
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

  return (
    <div className="fixed inset-0 z-[90]">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        onClick={close}
        className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
      />
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", stiffness: 390, damping: 36 }}
        drag={busy ? false : "y"}
        dragListener={false}
        dragControls={dragControls}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.45 }}
        onDragEnd={(_, info) => {
          if (info.offset.y > 120 || info.velocity.y > 550) close();
        }}
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[92dvh] w-full max-w-[460px] flex-col rounded-t-3xl border-t border-edge bg-surface shadow-2xl"
      >
        <div className="px-4 pt-2.5 pb-2">
          <div
            onPointerDown={(e) => dragControls.start(e)}
            className="mx-auto h-1 w-10 cursor-grab rounded-full bg-edge active:cursor-grabbing"
          />
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate font-display text-[12.5px] font-bold text-ink">
                {title}
                {payment && step !== "done" && step !== "failed"
                  ? ` · ${payment.amountUsdt} USDT`
                  : ""}
              </h2>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Fermer"
              className="grid h-7.5 w-7.5 shrink-0 place-items-center rounded-full bg-elev text-ink hover:bg-edge"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2.3} />
            </button>
          </div>
        </div>

        <div className="h-px w-full bg-edge" />

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-6">
          {step !== "done" && step !== "failed" ? (
            <div className="mb-3 flex items-center gap-1.5">
              {[
                { id: "amount", label: "Montant" },
                { id: "prepare", label: "Envoi" },
                { id: "submit", label: "TXID" },
                { id: "wait", label: "Vérification" },
              ].map((s, i) => {
                const order = ["amount", "prepare", "submit", "wait"];
                const activeIdx = order.indexOf(step);
                const done = i < activeIdx;
                const current = i === activeIdx;
                return (
                  <div key={s.id} className="flex flex-1 items-center gap-1.5">
                    <div
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-display text-[9px] font-bold",
                        done
                          ? "bg-win text-white"
                          : current
                            ? "bg-betclic-red text-white"
                            : "bg-elev text-dim"
                      )}
                    >
                      {done ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : i + 1}
                    </div>
                    <span
                      className={cn(
                        "truncate text-[9.5px] font-medium",
                        current ? "text-ink" : "text-mist"
                      )}
                    >
                      {s.label}
                    </span>
                    {i < 3 ? <div className="ml-0.5 h-px flex-1 bg-edge" /> : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {step === "amount" ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 rounded-xl border border-edge bg-elev/60 px-3 py-2.5">
                <Coins className="h-4 w-4 shrink-0 text-betclic-red" strokeWidth={2.2} />
                <p className="text-[11px] leading-snug text-ink">
                  <b>USDT · TRON (TRC20)</b> — envoyez uniquement des USDT sur le réseau TRON
                  vers l’adresse affichée à l’étape suivante, puis collez votre TXID pour la
                  vérification automatique.
                </p>
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Montant à envoyer (USDT)
                </label>
                <div className="mt-1 flex h-11 items-center gap-2 rounded-xl border border-edge bg-white px-3 focus-within:border-betclic-red">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountText}
                    onChange={(e) => {
                      setAmountText(e.target.value.replace(/[^0-9.,]/g, ""));
                      if (error) setError(null);
                    }}
                    className="w-full bg-transparent font-display text-[15px] font-bold tabular-nums text-ink outline-none"
                    aria-label="Montant en USDT"
                  />
                  <span className="shrink-0 font-display text-[10.5px] font-semibold text-dim">USDT</span>
                </div>
                <p className="mt-1 text-[9.5px] text-dim">
                  Équivalent indicatif de {session.amountLabel} au taux affiché après création.
                  Le montant exact envoyé sera vérifié sur la chaîne.
                </p>
              </div>

              {error ? (
                <p role="alert" className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10px] font-medium text-betclic-red">
                  {error}
                </p>
              ) : null}

              <button
                type="button"
                disabled={!amountValid || busy}
                onClick={() => void createPayment()}
                className={cn(
                  "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-display text-[11px] font-medium transition-all",
                  amountValid && !busy
                    ? "bg-betclic-red text-white shadow-xs active:scale-[0.99]"
                    : "cursor-not-allowed bg-elev text-dim"
                )}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                Afficher l’adresse de réception
              </button>
            </div>
          ) : null}

          {step === "prepare" ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-edge bg-elev/50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                      Montant exact à envoyer
                    </p>
                    <p className="mt-0.5 font-display text-[19px] font-bold tabular-nums text-ink">
                      {usdtAmount} USDT
                    </p>
                    <p className="mt-0.5 text-[9.5px] text-dim">
                      TRON (TRC20) uniquement — tout autre réseau ou token sera rejeté.
                      {eurLabel ? ` Équivaut à ${eurLabel} crédités.` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!address}
                    onClick={() => address && void copy(String(usdtAmount), "amount")}
                    className="flex shrink-0 items-center gap-1 rounded-xl bg-elev px-2.5 py-1.5 font-display text-[9.5px] font-medium text-ink active:scale-[0.98]"
                  >
                    {copied === "amount" ? <Check className="h-3 w-3 text-win" /> : <Copy className="h-3 w-3" />}
                    {copied === "amount" ? "Copié" : "Copier"}
                  </button>
                </div>
              </div>

              {address ? (
                <div className="rounded-xl border border-edge bg-white p-3">
                  <AddressQr value={address} />
                </div>
              ) : (
                <div className="grid h-44 place-items-center rounded-xl border border-edge bg-elev/50">
                  <Loader2 className="h-5 w-5 animate-spin text-dim" />
                </div>
              )}

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Adresse de réception (TRC20)
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <div className="flex h-10 min-w-0 flex-1 items-center overflow-hidden rounded-xl border border-edge bg-white px-3 font-mono text-[11px] font-medium tracking-wide text-ink">
                    <span className="truncate">{address ?? "—"}</span>
                  </div>
                  <button
                    type="button"
                    disabled={!address}
                    onClick={() => address && void copy(address, "address")}
                    className="flex h-10 shrink-0 items-center gap-1 rounded-xl bg-elev px-3 font-display text-[10px] font-medium text-ink active:scale-[0.98]"
                  >
                    {copied === "address" ? <Check className="h-3 w-3 text-win" /> : <Copy className="h-3 w-3" />}
                    {copied === "address" ? "Copié" : "Copier"}
                  </button>
                </div>
                <p className="mt-1 text-[9.5px] text-dim">
                  Référence {ref ?? "—"} · vérifiez toujours l’adresse complète avant l’envoi.
                </p>
              </div>

              {error ? (
                <p role="alert" className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10px] font-medium text-betclic-red">
                  {error}
                </p>
              ) : null}

              <button
                type="button"
                disabled={!ref || busy}
                onClick={() => setStep("submit")}
                className={cn(
                  "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-display text-[11px] font-medium transition-all",
                  ref && !busy
                    ? "bg-win text-white shadow-xs active:scale-[0.99]"
                    : "cursor-not-allowed bg-elev text-dim"
                )}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                J’ai envoyé les USDT
              </button>
            </div>
          ) : null}

          {step === "submit" ? (
            <div className="space-y-3">
              <div className="rounded-xl bg-elev px-3 py-2 text-[10px] leading-relaxed text-mist">
                Collez le <b>TXID</b> (64 caractères hexadécimaux) de votre transfert USDT
                (TRC20) vers l’adresse affichée. Le serveur vérifie directement sur la chaîne
                TRON : token, destinataire, montant exact et confirmations.
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  TXID de la transaction
                </label>
                <input
                  type="text"
                  autoFocus
                  value={txid}
                  onChange={(e) => {
                    setTxid(e.target.value.trim());
                    if (error) setError(null);
                  }}
                  placeholder="a1b2c3… (64 caractères)"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="mt-1 h-10 w-full rounded-xl border border-edge bg-white px-3 font-mono text-[12px] font-medium tracking-wide text-ink outline-none focus:border-betclic-red"
                />
                <p className="mt-1 text-[9.5px] text-dim">
                  Montant attendu : <b>{usdtAmount} USDT</b> vers {address ?? "l’adresse affichée"}.
                </p>
              </div>

              {error ? (
                <p role="alert" className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10px] font-medium text-betclic-red">
                  {error}
                </p>
              ) : null}

              {payment && payment.attempts > 0 ? (
                <p className="text-center text-[9.5px] text-dim">
                  {payment.attempts} tentative(s) enregistrée(s).
                </p>
              ) : null}

              <button
                type="button"
                disabled={busy || !TXID_RE.test(txid.trim())}
                onClick={() => void submitTx()}
                className={cn(
                  "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-display text-[11px] font-medium transition-all",
                  !busy && TXID_RE.test(txid.trim())
                    ? "bg-betclic-red text-white shadow-xs active:scale-[0.99]"
                    : "cursor-not-allowed bg-elev text-dim"
                )}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                Vérifier mon TXID
              </button>
              <button
                type="button"
                onClick={() => setStep("prepare")}
                className="h-9 w-full rounded-xl bg-elev font-display text-[10px] font-medium text-ink"
              >
                Revoir l’adresse de réception
              </button>
            </div>
          ) : null}

          {step === "wait" ? (
            <div className="space-y-3">
              <div className="flex flex-col items-center py-2 text-center">
                <div className="relative grid h-14 w-14 place-items-center">
                  <span className="absolute inset-0 animate-ping rounded-full bg-betclic-red/15" />
                  <span className="grid h-12 w-12 place-items-center rounded-full bg-betclic-red/10">
                    <Loader2 className="h-5 w-5 animate-spin text-betclic-red" strokeWidth={2.4} />
                  </span>
                </div>
                <p className="mt-2 font-display text-[11px] font-semibold text-ink">
                  {payment ? cryptoPaymentStatusLabel(payment.status) : "Vérification en cours"}
                </p>
                {payment?.status === "detected" && payment.confirmations != null ? (
                  <p className="mt-0.5 text-[10px] text-dim">
                    {payment.confirmations} confirmation(s) — le crédit intervient au seuil requis.
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5 rounded-xl border border-edge bg-elev/50 p-3 text-[10.5px]">
                <Row label="Référence" value={ref ?? "—"} mono />
                <Row label="Montant" value={`${usdtAmount} USDT`} />
                <Row label="Réseau" value="TRON (TRC20)" />
                <Row label="TXID" value={txid || payment?.txHash || "—"} mono />
              </div>

              <div className="flex items-start gap-1.5 rounded-xl bg-win/8 px-3 py-2 text-[9.5px] leading-relaxed text-mist">
                <ShieldCheck className="mt-px h-3 w-3 shrink-0 text-win" strokeWidth={2.4} />
                Vous pouvez fermer cette fenêtre. Le crédit n’intervient qu’après confirmation
                complète de la transaction sur TRON ; contactez le support si besoin.
              </div>

              {waitTicks >= 12 ? (
                <div className="flex items-start gap-1.5 rounded-xl bg-betclic-red/8 px-3 py-2 text-[9.5px] leading-relaxed text-mist">
                  <Clock className="mt-px h-3 w-3 shrink-0 text-betclic-red" strokeWidth={2.4} />
                  La transaction n’est pas encore confirmée. Vérifiez que le TXID collé est bien
                  celui du transfert USDT (TRC20) et patientez quelques instants.
                </div>
              ) : null}

              <button
                type="button"
                onClick={close}
                className="h-10 w-full rounded-xl bg-elev font-display text-[11px] font-medium text-ink"
              >
                Fermer et suivre plus tard
              </button>
              <button
                type="button"
                onClick={() => {
                  setWaitTicks(0);
                  setStep("submit");
                }}
                className="w-full text-center font-display text-[10px] font-medium text-win underline decoration-win/40 underline-offset-2"
              >
                Modifier le TXID ?
              </button>
            </div>
          ) : null}

          {step === "done" ? (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-win/15 text-win">
                <CheckCircle2 className="h-7 w-7" strokeWidth={2.6} />
              </div>
              <h3 className="mt-2.5 font-display text-[13.5px] font-bold text-ink">
                Solde rechargé
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-mist">
                Votre dépôt de {usdtAmount} USDT a été confirmé sur TRON
                {eurLabel ? ` et crédité (${eurLabel})` : ""} sur votre compte.
              </p>
              <button
                type="button"
                onClick={close}
                className="mt-4 h-10 w-full rounded-xl bg-betclic-red font-display text-[11px] font-medium text-white"
              >
                Continuer
              </button>
            </div>
          ) : null}

          {step === "failed" ? (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-betclic-red/12 text-betclic-red">
                <XCircle className="h-7 w-7" strokeWidth={2.4} />
              </div>
              <h3 className="mt-2.5 font-display text-[13.5px] font-bold text-ink">
                Transaction non validée
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-mist">
                {failReason ?? "La transaction n'a pas pu être vérifiée."}
              </p>
              <p className="mt-2 text-[10px] text-dim">
                Si vous avez bien envoyé les USDT, contactez le support avec la référence {ref ?? "—"}.
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={close}
                  className="h-10 flex-1 rounded-xl bg-elev font-display text-[10.5px] font-medium text-ink"
                >
                  Fermer
                </button>
                {canRetryTxid ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFailReason(null);
                      setStep("submit");
                    }}
                    className="h-10 flex-1 rounded-xl bg-betclic-red font-display text-[10.5px] font-medium text-white"
                  >
                    Modifier le TXID
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={restart}
                    className="h-10 flex-1 rounded-xl bg-betclic-red font-display text-[10.5px] font-medium text-white"
                  >
                    Recommencer
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </motion.div>
    </div>
  );
}

function Row({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-mist">{label}</span>
      <span
        className={cn(
          "max-w-[65%] truncate font-medium",
          mono && "font-mono tracking-wide",
          "text-ink"
        )}
      >
        {value}
      </span>
    </div>
  );
}
