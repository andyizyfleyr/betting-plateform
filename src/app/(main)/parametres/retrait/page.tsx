"use client";

import { previousDepositStep, type DepositStep } from "@/lib/deposit-wizard";
import { PaymentMethodMark } from "@/components/payment-method-mark";
import { MobileMoneyBrandStrip } from "@/components/mobile-money-brand-strip";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  ShieldCheck,
  Building2,
  Check,
  CreditCard,
  History,
  Loader2,
  Smartphone,
  Wallet,
} from "lucide-react";
import { ApiRequestError, api } from "@/lib/api";
import { PlayerNotice } from "@/components/player-notice";
import { getCachedWallet } from "@/lib/client-entity-cache";
import { playUiSound, triggerHaptic } from "@/lib/feedback";
import { generateIdempotencyKey } from "@/lib/odds-lock";
import { useApp } from "@/components/providers";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import {
  formatLocalAmount,
  formatLocalInputString,
  formatPresetChip,
  localToEur,
  maxSpendableLocalFromEur,
} from "@/lib/countries";
import { cn, eur } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";
import { ConfirmDialog } from "@/components/confirm-dialog";

const METHODS = [
  {
    id: "mobile_money",
    label: "Mobile Money",
    placeholder: "Opérateur + numéro Mobile Money",
    hint: "Opérateur + numéro Mobile Money",
    Icon: Smartphone,
  },
  {
    id: "iban",
    label: "Virement bancaire",
    placeholder: "FR76 3000 6000 0112 3456 7890 189",
    hint: "IBAN / compte bancaire",
    Icon: Building2,
  },
  {
    id: "paypal",
    label: "PayPal",
    placeholder: "votre.email@exemple.fr",
    hint: "Email du compte PayPal",
    Icon: Wallet,
  },
  {
    id: "card",
    label: "Carte",
    placeholder: "Visa / Mastercard •••• 4242",
    hint: "4 derniers chiffres ou réf. carte",
    Icon: CreditCard,
  },
] as const;

export default function WithdrawPage() {
  const router = useRouter();
  const {
    authReady,
    balance,
    setBalance,
    toast,
    user,
    bumpBets,
    betsVersion,
    countryConfig,
    currency,
    currencyConfig,
  } = useApp();
  const balanceHidden = useBalanceHidden();
  const [method, setMethod] =
    useState<(typeof METHODS)[number]["id"]>("mobile_money");
  const [destination, setDestination] = useState("");
  const [prevCur, setPrevCur] = useState(currency);
  const [amountText, setAmountText] = useState(() =>
    String(currencyConfig.defaultWithdrawalLocal)
  );
  if (prevCur !== currency) {
    setPrevCur(currency);
    setAmountText(String(currencyConfig.defaultWithdrawalLocal));
  }
  const [step, setStep] = useState<DepositStep>(1);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const idempotencySlotRef = useRef<{ key: string; sig: string } | null>(null);

  const [confirmForfeit, setConfirmForfeit] = useState(false);
  const [eligibility, setEligibility] = useState(() => {
    const cached = getCachedWallet();
    if (!cached) return null;
    return {
      withdrawable: cached.summary.withdrawable ?? cached.balance,
      bonusLocked: cached.summary.bonusLocked ?? 0,
      qualifiedWagered: cached.summary.qualifiedWagered ?? 0,
      bonusRemaining: cached.summary.bonusRemaining ?? 0,
      wagerRequired: cached.summary.wagerRequired ?? 0,
      wagerRemaining: cached.summary.wagerRemaining ?? 0,
    };
  });

  useEffect(() => {
    if (!user && authReady) return;
    let active = true;
    const syncEligibility = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      api
        .wallet()
        .then((w) => {
          if (!active) return;
          if (typeof w.balance === "number") setBalance(w.balance);
          setEligibility({
            withdrawable: w.summary.withdrawable ?? w.balance,
            bonusLocked: w.summary.bonusLocked ?? 0,
            qualifiedWagered: w.summary.qualifiedWagered ?? 0,
            bonusRemaining: w.summary.bonusRemaining ?? 0,
            wagerRequired: w.summary.wagerRequired ?? 0,
            wagerRemaining: w.summary.wagerRemaining ?? 0,
          });
        })
        .catch(() => {});
    };
    syncEligibility();
    const id = setInterval(syncEligibility, 8_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [authReady, betsVersion, balance, setBalance, user]);

  if (!authReady && !user) {
    return <PulseFlashLoader />;
  }

  if (!user) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-2 pt-3 pb-6 lg:px-0">
        <div className="glass-card rounded-xl p-4 text-center">
          <p className="font-display text-[12px] font-medium text-ink">
            Connectez-vous pour retirer vos gains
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

  const withdrawable = eligibility ? eligibility.withdrawable : balance;
  const bonusRemaining = eligibility?.bonusRemaining ?? 0;
  const qualifiedWagered = eligibility?.qualifiedWagered ?? 0;
  const wagerRequired = eligibility?.wagerRequired ?? 0;
  const wagerRemaining = eligibility?.wagerRemaining ?? 0;
  const progressPct =
    wagerRequired > 0
      ? Math.min(100, Math.round((qualifiedWagered / wagerRequired) * 100))
      : 100;

  const currentMethod = METHODS.find((m) => m.id === method) ?? METHODS[0];
  const methodPlaceholder =
    currentMethod.id === "mobile_money"
      ? `${countryConfig.mobileMoneyHint || "Mobile Money"} · numéro de compte`
      : currentMethod.placeholder;
  const parsed = Number(amountText.replace(",", "."));
  const localAmount =
    Number.isFinite(parsed) && parsed > 0
      ? currencyConfig.decimals === 0
        ? Math.round(parsed)
        : Math.round(parsed * 100) / 100
      : 0;
  const amount = localToEur(localAmount, currency);
  const overWithdrawable = amount > withdrawable;
  const overBalance = amount > balance;
  /** Tout retrait avant la fin des mises annule le bonus restant (confirmation obligatoire). */
  const forfeitNeeded = bonusRemaining > 0;
  const belowMin = localAmount > 0 && localAmount < currencyConfig.minWithdrawalLocal;
  const quickWithdrawPresets = currencyConfig.withdrawalPresetsLocal;

  const validAmount = localAmount >= currencyConfig.minWithdrawalLocal && !overWithdrawable;
  const validDestination = destination.trim().length >= 4 && destination.trim().length <= 120;
  const canSubmit = !loading && validAmount && validDestination;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step !== 3 || !canSubmit || inFlightRef.current) return;
    if (forfeitNeeded) {
      setConfirmForfeit(true);
      return;
    }
    await send(false);
  };

  const send = async (forfeit: boolean) => {
    if (!canSubmit || inFlightRef.current) { setConfirmForfeit(false); return; }
    setConfirmForfeit(false);
    inFlightRef.current = true;
    const cleanDest = destination.trim();
    const sig = `${method}:${cleanDest}:${amount}:${forfeit ? "forfeit" : "keep"}`;
    if (!idempotencySlotRef.current || idempotencySlotRef.current.sig !== sig) {
      idempotencySlotRef.current = {
        key: generateIdempotencyKey("wd"),
        sig,
      };
    }
    const idempotencyKey = idempotencySlotRef.current.key;

    setLoading(true);
    setError(null);
    try {
      const res = await api.requestWithdrawal({
        method,
        destination: cleanDest,
        amount,
        idempotencyKey,
        forfeitBonus: forfeit,
      });
      idempotencySlotRef.current = null;
      setBalance(res.balance);
      bumpBets();
      playUiSound(user.sound, "bet");
      triggerHaptic(user.haptics, [18, 28]);
      setDone(true);
      toast({
        kind: "success",
        title: "Demande de retrait enregistrée",
        description: `${eur(amount)} réservés en attente de validation`,
      });
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.status >= 400 &&
        err.status < 500
      ) {
        idempotencySlotRef.current = null;
      }
      if (
        err instanceof ApiRequestError &&
        (err.code === "bonus_locked" || err.code === "bonus_forfeit_required") &&
        bonusRemaining > 0
      ) {
        setConfirmForfeit(true);
        setError(null);
        return;
      }
      setError(err instanceof Error ? err.message : "Retrait impossible");
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1080px] px-3 pb-10 pt-3 sm:px-5 lg:pt-6">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3"><button type="button" disabled={loading} aria-label={!done && step > 1 ? "Étape précédente" : "Retour au compte"} onClick={() => { if (!done && step > 1) { setStep(previousDepositStep(step)); setError(null); } else if (typeof window !== "undefined" && window.history.length > 1) router.back(); else { triggerRouteLoader("/parametres"); router.push("/parametres"); } }} className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#e7e9ee] bg-white text-[#151b2b]"><ArrowLeft className="h-4 w-4" /></button><div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#b81d2b]">PORTEFEUILLE</p><h1 className="text-xl font-bold tracking-tight text-[#151b2b]">Retirer mes gains</h1></div></div>
        <Link href="/parametres/transactions" onClick={e => { if (loading) e.preventDefault(); }} aria-disabled={loading} className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#e7e9ee] bg-white px-3 text-xs font-semibold text-[#414957]"><History className="h-4 w-4" /> Historique</Link>
      </div>
      <PlayerNotice kind="withdrawal" />
      {!done && <nav className="mb-5 mt-3 flex items-center gap-2 text-[11px] font-semibold text-[#838a98]" aria-label="Étapes du retrait">{(["Montant", "Réception", "Récapitulatif"] as const).map((label, index) => { const number = index + 1; const active = step === number; const completed = step > number; return <div key={label} className={cn("flex items-center gap-2", index < 2 && "flex-1")}><span aria-current={active ? "step" : undefined} className={cn("flex items-center gap-1.5 whitespace-nowrap", active && "text-[#d7192d]", completed && "text-[#343a46]")}><span className={cn("grid h-6 w-6 place-items-center rounded-full", active ? "bg-[#d7192d] text-white" : completed ? "bg-[#343a46] text-white" : "bg-white ring-1 ring-[#dce0e6]")}>{completed ? <Check className="h-3 w-3" /> : number}</span>{label}</span>{index < 2 && <span className="h-px flex-1 bg-[#e3e6eb]" />}</div>; })}</nav>}
      <div className="mx-auto mt-3 max-w-[680px] space-y-4">
        {done ? <section role="status" className="rounded-[20px] border border-[#e8eaf0] bg-white p-6 text-center"><span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-win/15 text-win"><Check className="h-5 w-5" /></span><h2 className="mt-3 text-base font-bold text-[#151b2b]">Demande transmise</h2><p className="mt-2 text-xs leading-relaxed text-[#7a8391]">Votre demande de {eur(amount)} vers {destination.trim()} est en attente de traitement.</p><div className="mt-4 flex justify-center gap-2"><Link href="/parametres/transactions" className="rounded-xl bg-[#f3f4f6] px-4 py-3 text-xs font-semibold">Historique</Link><Link href="/parametres" className="rounded-xl bg-[#dc1026] px-4 py-3 text-xs font-semibold text-white">Compte</Link></div></section> : <form onSubmit={submit} className="space-y-4">
          {step === 1 && <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 sm:p-5"><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">ÉTAPE 01</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Quel montant retirer ?</h2><p className="mt-1 text-xs text-[#7a8391]">Solde retirable : {balanceHidden ? BALANCE_MASK : eur(withdrawable)}</p></div><span className="rounded-full bg-[#f3f4f6] px-3 py-1.5 text-[11px] font-bold text-[#525b6a]">{currency}</span></div>
            <label htmlFor="withdraw-amount" className="sr-only">Montant du retrait</label><div className="mt-4 flex items-center gap-2 rounded-2xl border border-[#e4e7ec] bg-[#f8f9fb] px-4 py-3 focus-within:border-[#df2034]"><input id="withdraw-amount" type="text" inputMode={currencyConfig.decimals === 0 ? "numeric" : "decimal"} value={amountText} onChange={e => setAmountText(e.target.value)} className="min-w-0 flex-1 bg-transparent text-[26px] font-bold tabular-nums text-[#151b2b] outline-none" placeholder={String(currencyConfig.defaultWithdrawalLocal)} /><span className="text-sm font-semibold text-[#6b7280]">{currencyConfig.symbol}</span></div>
            <p className="mt-2 text-[11px] text-[#7a8391]">Minimum {formatLocalAmount(currencyConfig.minWithdrawalLocal, currency)}</p><div className="mt-4 grid grid-cols-4 gap-1.5">{quickWithdrawPresets.map(q => <button key={q} type="button" aria-pressed={localAmount === q} onClick={() => setAmountText(String(q))} className={cn("h-10 rounded-xl border text-[10px] font-semibold", localAmount === q ? "border-[#dc1f33] bg-[#fff1f2] text-[#c7192c]" : "border-[#eceef2] text-[#525b6a]")}>{formatPresetChip(q, currency)}</button>)}<button type="button" onClick={() => { const max = maxSpendableLocalFromEur(withdrawable, currency); setAmountText(max > 0 ? formatLocalInputString(max, currency, ".") : "0"); }} className="h-10 rounded-xl border border-[#dc1f33]/30 bg-[#fff1f2] text-[10px] font-semibold text-[#c7192c]">MAX</button></div>
            {belowMin && <p role="alert" className="mt-2 text-xs text-[#b42332]">Minimum de retrait : {formatLocalAmount(currencyConfig.minWithdrawalLocal, currency)}.</p>}{overWithdrawable && <p role="alert" className="mt-2 text-xs text-[#b42332]">{overBalance ? "Dépasse votre solde disponible." : "Dépasse votre solde retirable."}</p>}
            {forfeitNeeded && <div className="mt-4 rounded-xl bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-900">Un retrait annule le bonus restant{balanceHidden ? "" : ` (${eur(bonusRemaining)})`}. Pour le conserver, misez encore {balanceHidden ? BALANCE_MASK : eur(wagerRemaining)} à cote ≥ 1,30.<div className="mt-2 h-1.5 overflow-hidden rounded-full bg-amber-100"><div className="h-full bg-[#dc1026]" style={{ width: `${progressPct}%` }} /></div></div>}
            <button type="button" disabled={!validAmount} onClick={() => { setError(null); setStep(2); }} className={cn("mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-bold text-white", validAmount ? "bg-[#dc1026]" : "bg-[#cdd2da]")}>Continuer <ChevronRight className="h-4 w-4" /></button>
          </section>}
          {step === 2 && <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 sm:p-5"><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">ÉTAPE 02</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Choisir la réception</h2><p className="mt-1 text-xs text-[#88909d]">Indiquez vos coordonnées de réception</p><div className="mt-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Moyen de réception">{METHODS.map(m => { const active = method === m.id; return <button key={m.id} type="button" role="radio" aria-checked={active} onClick={() => { if (m.id !== method) setDestination(""); setMethod(m.id); setError(null); }} className={cn("flex min-h-[66px] items-center gap-2 rounded-2xl border p-3 text-left", active ? "border-[#db2034] bg-[#fff7f8]" : "border-[#ebedf1] bg-white")}><PaymentMethodMark method={m.id} countryCode={countryConfig.code} fallback={<m.Icon className="h-5 w-5 text-[#6b7280]" />} /><span className="flex-1 text-xs font-bold text-[#1c2432]">{m.label}</span>{active && <Check className="h-4 w-4 text-[#d7192d]" />}</button>; })}</div>
            {method === "mobile_money" && <MobileMoneyBrandStrip countryCode={countryConfig.code} className="mt-2" />}<label htmlFor="withdraw-destination" className="mt-4 block text-[11px] font-semibold text-[#525b6a]">{currentMethod.hint}</label><input id="withdraw-destination" type="text" maxLength={120} value={destination} onChange={e => setDestination(e.target.value)} placeholder={methodPlaceholder} className="mt-2 h-12 w-full rounded-xl border border-[#e4e7ec] bg-[#f8f9fb] px-3 text-sm outline-none focus:border-[#df2034]" />
            <div className="mt-5 flex gap-2"><button type="button" onClick={() => setStep(1)} className="h-12 rounded-xl border border-[#e4e7ec] px-4 text-sm font-semibold text-[#525b6a]">Retour</button><button type="button" disabled={!validDestination || !validAmount} onClick={() => setStep(3)} className={cn("flex h-12 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-bold text-white", validDestination && validAmount ? "bg-[#dc1026]" : "bg-[#cdd2da]")}>Continuer <ChevronRight className="h-4 w-4" /></button></div></section>}
          {step === 3 && <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 sm:p-5"><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">RÉCAPITULATIF</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Votre retrait</h2><div className="mt-4 space-y-3 border-b border-[#eef0f3] pb-4 text-xs"><div className="flex justify-between gap-3"><span className="text-[#89919e]">Montant demandé</span><strong>{formatLocalAmount(localAmount, currency)}</strong></div><div className="flex justify-between gap-3"><span className="text-[#89919e]">Réception</span><strong>{currentMethod.label}</strong></div><div className="flex justify-between gap-3"><span className="text-[#89919e]">Coordonnées</span><span className="max-w-[65%] break-all text-right">{destination.trim()}</span></div><div className="flex justify-between gap-3"><span className="text-[#89919e]">Frais et montant reçu</span><span>À confirmer</span></div></div><p className="mt-3 text-[11px] leading-relaxed text-[#89919e]">Votre demande sera examinée avant son traitement.</p>{forfeitNeeded && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-[11px] text-amber-900">Ce retrait entraîne l’annulation du bonus restant. Une confirmation vous sera demandée.</p>}{error && <p role="alert" className="mt-3 rounded-xl bg-[#fff1f2] p-3 text-xs text-[#b42332]">{error}</p>}<button type="submit" disabled={!canSubmit} className={cn("mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-bold text-white", canSubmit ? "bg-[#dc1026]" : "bg-[#cdd2da]")}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <><ArrowUpRight className="h-4 w-4" /> Confirmer la demande</>}</button><button type="button" disabled={loading} onClick={() => { setError(null); setStep(2); }} className="mt-2 h-11 w-full rounded-xl border border-[#e4e7ec] text-sm font-semibold text-[#525b6a]">Retour</button><p className="mt-3 flex justify-center gap-1.5 text-[10px] text-[#89919e]"><ShieldCheck className="h-3.5 w-3.5" /> Traitement après vérification</p></section>}
        </form>}
      </div>
      <ConfirmDialog open={confirmForfeit} title="Retirer annule ton bonus" description={balanceHidden ? "Le bonus restant sera annulé et retiré de ton solde." : `Le bonus restant de ${eur(bonusRemaining)} sera annulé et retiré de ton solde.`} note={balanceHidden ? "Ton propre argent reste retirable. Pour garder le bonus, mise encore et annule ce retrait." : `Ton propre argent reste retirable (${eur(withdrawable)}). Pour garder le bonus, mise encore ${eur(wagerRemaining)} à cote ≥ 1,30 et annule ce retrait.`} confirmLabel="Annuler le bonus et retirer" cancelLabel="Garder le bonus" onCancel={() => setConfirmForfeit(false)} onConfirm={() => void send(true)} />
    </div>
  );
}
