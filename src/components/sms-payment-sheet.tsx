"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useDragControls } from "framer-motion";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  MessageSquare,
  Send,
  ShieldCheck,
  Smartphone,
  X,
  XCircle,
} from "lucide-react";
import { api } from "@/lib/api";
import { playUiSound, triggerHaptic } from "@/lib/feedback";
import { generateIdempotencyKey } from "@/lib/odds-lock";
import { useApp } from "@/components/providers";
import { cn } from "@/lib/format";
import { formatLocalAmount, getCurrencyConfig } from "@/lib/countries";

export interface SmsPaymentAccount {
  operator: "mtn" | "moov" | "celtiis";
  label: string;
  number: string;
  ussd: string;
}

export interface SmsPaymentSession {
  amountLocal: number;
  amountLabel: string;
  accounts: SmsPaymentAccount[];
  windowMinutes: number;
  /** Référence d'un paiement déjà créé (reprise depuis l'historique). */
  initialRef?: string;
}

type Step = "prepare" | "submit" | "wait" | "done" | "failed";

const POLL_INTERVAL_MS = 5_000;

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
function formatRemaining(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total >= 86_400) {
    const days = Math.floor(total / 86_400);
    const hours = Math.floor((total % 86_400) / 3_600);
    return hours > 0 ? `${days} j ${hours} h` : `${days} j`;
  }
  if (total >= 3_600) {
    const hours = Math.floor(total / 3_600);
    const minutes = Math.floor((total % 3_600) / 60);
    return `${hours} h ${String(minutes).padStart(2, "0")} min`;
  }
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}


const OPERATOR_TINT: Record<string, string> = {
  mtn: "bg-[#ffcc00]/15 text-[#8a6d00]",
  moov: "bg-[#0a63b0]/12 text-[#0a63b0]",
  celtiis: "bg-[#7c3aed]/12 text-[#7c3aed]",
};

export function SmsPaymentSheet({
  session,
  onClose,
}: {
  session: SmsPaymentSession | null;
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {session ? (
        <SmsPaymentSheetBody
          key={`${session.amountLocal}-${session.initialRef ?? "new"}`}
          session={session}
          onClose={onClose}
        />
      ) : null}
    </AnimatePresence>
  );
}

function SmsPaymentSheetBody({
  session,
  onClose,
}: {
  session: SmsPaymentSession;
  onClose: () => void;
}) {
  const { applyUser, bumpBets, setBalance, toast, user } = useApp();
  const dragControls = useDragControls();
  const cfg = useMemo(() => getCurrencyConfig("XOF"), []);

  const [step, setStep] = useState<Step>(session.initialRef ? "wait" : "prepare");
  const [accounts] = useState<SmsPaymentAccount[]>(session.accounts);
  const [accountIndex, setAccountIndex] = useState(0);
  const account = accounts[accountIndex] ?? accounts[0] ?? null;

  const [ref, setRef] = useState<string | null>(session.initialRef ?? null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [txnRef, setTxnRef] = useState("");
  const [declared, setDeclared] = useState(String(session.amountLocal));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"number" | "ussd" | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [failReason, setFailReason] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  // Lectures du statut depuis l'entrée en attente (message d'aide après ~60 s).
  const [waitTicks, setWaitTicks] = useState(0);
  // Le compteur ne vaut que pendant l'attente : toute autre étape le remet à zéro.
  useEffect(() => {
    if (step !== "wait") setWaitTicks(0);
  }, [step]);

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
    toast({ kind: "success", title: "Solde rechargé", description: "Paiement par SMS confirmé" });
  }, [applyUser, bumpBets, setBalance, toast, user?.haptics, user?.sound]);

  // Création de la demande dès l'ouverture : la fenêtre de validité démarre
  // quand le joueur voit le numéro à payer.
  const createPayment = useCallback(
    async (operator: string | null) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setBusy(true);
      setError(null);
      if (!idempotencyRef.current) idempotencyRef.current = generateIdempotencyKey("smsdep");
      try {
        const res = await api.payments.sms.create({
          amountLocal: session.amountLocal,
          operator,
          idempotencyKey: idempotencyRef.current,
        });
        setRef(res.payment.ref);
        setExpiresAt(new Date(res.payment.expiresAt).getTime());
        setSecondsLeft(res.payment.secondsLeft);
        if (res.payment.status === "credited") {
          await creditSucceeded();
        } else if (res.payment.status === "submitted") {
          setStep("wait");
        }
      } catch (e) {
        idempotencyRef.current = null;
        setError(e instanceof Error ? e.message : "Impossible de créer la demande");
      } finally {
        inFlightRef.current = false;
        setBusy(false);
      }
    },
    [creditSucceeded, session.amountLocal]
  );

  useEffect(() => {
    if (!session.initialRef) void createPayment(account?.operator ?? null);
    // Une seule création par ouverture : le changement d'opérateur n'en recrée pas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Compte à rebours local (l'API reste la source de vérité).
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setSecondsLeft(Math.max(0, Math.round((expiresAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  // Suivi en direct : une requête toutes les 5 secondes, arrêtée dès l'issue.
  useEffect(() => {
    if (!ref || step !== "wait") return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await api.payments.sms.status(ref);
        if (stopped) return;
        setAttempts(res.payment.attempts);
        if (res.payment.credited) {
          await creditSucceeded();
          return;
        }
        setWaitTicks((n) => n + 1);
        if (res.payment.status === "expired") {
          setFailReason(
            `La fenêtre de ${formatWindowLabel(session.windowMinutes)} est dépassée. Créez une nouvelle demande.`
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
  }, [creditSucceeded, ref, step]);

  const copy = async (value: string, kind: "number" | "ussd") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      triggerHaptic(user?.haptics, [8]);
      setTimeout(() => setCopied(null), 1_800);
    } catch {
      toast({ kind: "info", title: "Copie impossible", description: "Notez la valeur manuellement." });
    }
  };

  const submitTxn = async () => {
    if (!ref || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.payments.sms.submit(ref, {
        txnRef,
        amountLocal: Number(declared.replace(/[^\d]/g, "")),
      });
      setAttempts(res.payment.attempts);
      if (res.payment.credited || res.matched) {
        await creditSucceeded();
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
    triggerHaptic(user?.haptics, [6]);
    onClose();
  };

  const amountBadge = formatLocalAmount(session.amountLocal, cfg.code);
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
        className="absolute inset-x-0 bottom-0 mx-auto flex max-h-[90dvh] w-full max-w-[460px] flex-col rounded-t-3xl border-t border-edge bg-surface shadow-2xl"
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
                {step !== "done" && step !== "failed" ? ` · ${amountBadge}` : ""}
              </h2>
              <p className="mt-0.5 flex items-center gap-1 text-[10px] text-mist">
                <MessageSquare className="h-2.5 w-2.5 text-win" strokeWidth={2.4} />
                Validation automatique par SMS de confirmation
              </p>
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
          {/* Barre d'étapes */}
          {step !== "done" && step !== "failed" ? (
            <div className="mb-3 flex items-center gap-1.5">
              {[
                { id: "prepare", label: "Payer" },
                { id: "submit", label: "Réf." },
                { id: "wait", label: "Vérification" },
              ].map((s, i) => {
                const order = ["prepare", "submit", "wait"];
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
                    {i < 2 ? <div className="ml-0.5 h-px flex-1 bg-edge" /> : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {step === "prepare" ? (
            <div className="space-y-3">
              {accounts.length > 1 ? (
                <div>
                  <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                    Opérateur à utiliser
                  </label>
                  <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                    {accounts.map((a, i) => (
                      <button
                        key={a.operator}
                        type="button"
                        onClick={() => setAccountIndex(i)}
                        className={cn(
                          "rounded-lg border px-1.5 py-1.5 text-center font-display text-[9.5px] font-semibold transition-all",
                          i === accountIndex
                            ? "border-betclic-red bg-betclic-red/8 text-ink"
                            : "border-edge bg-elev/50 text-mist"
                        )}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="rounded-xl border border-edge bg-elev/50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                      Montant exact à envoyer
                    </p>
                    <p className="mt-0.5 font-display text-[19px] font-bold tabular-nums text-ink">
                      {amountBadge}
                    </p>
                    <p className="mt-0.5 text-[9.5px] text-dim">
                      Frais de l&apos;opérateur à votre charge — un montant différent bloque la
                      validation.
                    </p>
                  </div>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[9px] font-semibold",
                      OPERATOR_TINT[account?.operator ?? "mtn"] ?? "bg-elev text-ink"
                    )}
                  >
                    {account?.label ?? "Mobile Money"}
                  </span>
                </div>
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Numéro à payer
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <div className="flex h-10 flex-1 items-center rounded-xl border border-edge bg-white px-3 font-display text-[12.5px] font-semibold tabular-nums tracking-wide text-ink">
                    {busy && !ref ? <Loader2 className="h-3.5 w-3.5 animate-spin text-dim" /> : (account?.number ?? "—")}
                  </div>
                  <button
                    type="button"
                    onClick={() => account && void copy(account.number, "number")}
                    className="flex h-10 items-center gap-1 rounded-xl bg-elev px-3 font-display text-[10px] font-medium text-ink active:scale-[0.98]"
                  >
                    {copied === "number" ? <Check className="h-3 w-3 text-win" /> : <Copy className="h-3 w-3" />}
                    {copied === "number" ? "Copié" : "Copier"}
                  </button>
                </div>
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Code USSD
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <div className="flex h-10 flex-1 items-center rounded-xl border border-edge bg-white px-3 font-mono text-[13px] font-bold tracking-wider text-ink">
                    {account?.ussd ?? "—"}
                  </div>
                  <button
                    type="button"
                    onClick={() => account && void copy(account.ussd, "ussd")}
                    className="flex h-10 items-center gap-1 rounded-xl bg-elev px-3 font-display text-[10px] font-medium text-ink active:scale-[0.98]"
                  >
                    {copied === "ussd" ? <Check className="h-3 w-3 text-win" /> : <Copy className="h-3 w-3" />}
                    {copied === "ussd" ? "Copié" : "Copier"}
                  </button>
                </div>
              </div>

              <ol className="space-y-1 rounded-xl bg-elev/60 px-3 py-2 text-[10px] leading-relaxed text-mist">
                <li>1. Composez le code USSD, choisissez « transfert d&apos;argent ».</li>
                <li>
                  2. Envoyez exactement {amountBadge} au {account?.number ?? "numéro affiché"}.
                </li>
                <li>3. Notez la référence indiquée après « Ref : » dans le SMS, puis continuez.</li>
              </ol>

              <p className="rounded-xl bg-win/8 px-3 py-2 text-[9.5px] leading-relaxed text-mist">
                Un SMS reçu il y a moins de {formatWindowLabel(session.windowMinutes)} est accepté,
                même s&apos;il est arrivé <b>avant</b> la création de cette demande.
              </p>

              {error ? (
                <p className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10px] font-medium text-betclic-red">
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
                J&apos;ai envoyé l&apos;argent
              </button>
              <p className="flex items-center justify-center gap-1 text-[9.5px] text-dim">
                <Clock className="h-2.5 w-2.5" />
                {ref
                  ? `Demande ${ref} · valable ${formatRemaining(secondsLeft ?? session.windowMinutes * 60)}`
                  : "Création de la demande…"}
              </p>
            </div>
          ) : null}

          {step === "submit" ? (
            <div className="space-y-3">
              <div className="rounded-xl bg-elev px-3 py-2 text-[10px] leading-relaxed text-mist">
                Recopiez la <b>référence</b> indiquée après « Ref : » dans le SMS de votre
                opérateur (c&apos;est le même identifiant que l&apos;« ID de transaction »), puis le
                montant exactement envoyé. Le serveur rapproche ces informations du SMS reçu sur le
                numéro marchand.
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Référence du SMS (Ref)
                </label>
                <input
                  type="text"
                  autoFocus
                  value={txnRef}
                  onChange={(e) => {
                    setTxnRef(e.target.value.toUpperCase());
                    if (error) setError(null);
                  }}
                  placeholder="032549536824"
                  className="mt-1 h-10 w-full rounded-xl border border-edge bg-white px-3 font-mono text-[12px] font-medium tracking-wide uppercase text-ink outline-none focus:border-betclic-red"
                />
                <p className="mt-1 text-[9.5px] text-dim">
                  4 à 40 caractères, chiffres et lettres. Repérez-la après « Ref : » (Moov
                  Money : 12 chiffres). Une référence ne peut servir qu&apos;une seule fois.
                </p>
              </div>

              <div>
                <label className="text-[9.5px] font-medium uppercase tracking-wider text-mist">
                  Montant envoyé
                </label>
                <div className="mt-1 flex h-10 items-center gap-2 rounded-xl border border-edge bg-white px-3">
                  <input
                    type="text"
                    inputMode="numeric"
                    value={declared}
                    onChange={(e) => {
                      setDeclared(e.target.value.replace(/[^\d]/g, ""));
                      if (error) setError(null);
                    }}
                    className="w-full bg-transparent font-display text-[12.5px] font-semibold tabular-nums text-ink outline-none"
                  />
                  <span className="shrink-0 font-display text-[10.5px] text-dim">
                    {cfg.symbol}
                  </span>
                </div>
                <p className="mt-1 text-[9.5px] text-dim">
                  Doit être identique à {amountBadge} (hors frais).
                </p>
              </div>

              {error ? (
                <p className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10px] font-medium text-betclic-red">
                  {error}
                </p>
              ) : null}

              {attempts > 0 ? (
                <p className="text-center text-[9.5px] text-dim">
                  {attempts} tentative(s) enregistrée(s) — 3 maximum par demande.
                </p>
              ) : null}

              <button
                type="button"
                disabled={busy || txnRef.trim().length < 4}
                onClick={() => void submitTxn()}
                className={cn(
                  "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-display text-[11px] font-medium transition-all",
                  !busy && txnRef.trim().length >= 4
                    ? "bg-betclic-red text-white shadow-xs active:scale-[0.99]"
                    : "cursor-not-allowed bg-elev text-dim"
                )}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                Vérifier mon paiement
              </button>
              <button
                type="button"
                onClick={() => setStep("prepare")}
                className="h-9 w-full rounded-xl bg-elev font-display text-[10px] font-medium text-ink"
              >
                Revoir les instructions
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
                <h3 className="mt-2 font-display text-[13px] font-bold text-ink">
                  Vérification automatique
                </h3>
                <p className="mt-1 max-w-[300px] text-[10.5px] leading-relaxed text-mist">
                  Dès que le SMS de confirmation du marchand arrive, votre solde est crédité
                  automatiquement. Cette page se met à jour toute les 5 secondes.
                </p>
              </div>

              <div className="space-y-1.5 rounded-xl border border-edge bg-elev/50 p-3 text-[10.5px]">
                <Row label="Référence" value={ref ?? "—"} mono />
                <Row label="Montant" value={amountBadge} />
                <Row label="Référence SMS" value={txnRef || "—"} mono />
                <Row label="Numéro payé" value={account?.number ?? "—"} mono />
                <Row
                  label="Temps restant"
                  value={
                    secondsLeft != null
                      ? `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`
                      : "—"
                  }
                  accent={secondsLeft != null && secondsLeft < 300}
                />
              </div>

              <div className="flex items-start gap-1.5 rounded-xl bg-win/8 px-3 py-2 text-[9.5px] leading-relaxed text-mist">
                <ShieldCheck className="mt-px h-3 w-3 shrink-0 text-win" strokeWidth={2.4} />
                Vous pouvez fermer cette fenêtre : le crédit se fera de toute façon et apparaîtra
                dans votre historique.
              </div>

              {waitTicks >= 12 ? (
                <div className="flex items-start gap-1.5 rounded-xl bg-betclic-red/8 px-3 py-2 text-[9.5px] leading-relaxed text-mist">
                  <Clock className="mt-px h-3 w-3 shrink-0 text-betclic-red" strokeWidth={2.4} />
                  Aucun SMS correspondant pour l&apos;instant. Vérifiez que la référence saisie est
                  identique à celle du SMS ; si le transfert est bien reçu, un administrateur peut
                  valider la demande.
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
                className="h-8 w-full rounded-xl text-center font-display text-[9.5px] font-medium text-mist underline decoration-edge underline-offset-2"
              >
                Modifier la référence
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
                Votre paiement de {amountBadge} a été vérifié et crédité sur votre compte.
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
                Paiement non validé
              </h3>
              <p className="mt-1 text-[11px] leading-relaxed text-mist">
                {failReason ?? "Le paiement n'a pas pu être vérifié."}
              </p>
              <p className="mt-2 text-[10px] text-dim">
                Si vous avez bien été débité, contactez le support avec la référence {ref ?? "—"}.
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={close}
                  className="h-10 flex-1 rounded-xl bg-elev font-display text-[10.5px] font-medium text-ink"
                >
                  Fermer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRef(null);
                    setStep("prepare");
                    setFailReason(null);
                    idempotencyRef.current = null;
                    void createPayment(account?.operator ?? null);
                  }}
                  className="h-10 flex-1 rounded-xl bg-betclic-red font-display text-[10.5px] font-medium text-white"
                >
                  Recommencer
                </button>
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
  accent,
}: {
  label: string;
  value: string;
  mono?: boolean;
  accent?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-mist">{label}</span>
      <span
        className={cn(
          "truncate font-medium",
          mono && "font-mono tracking-wide",
          accent ? "text-betclic-red" : "text-ink"
        )}
      >
        {value}
      </span>
    </div>
  );
}
