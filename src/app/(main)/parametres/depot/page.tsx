"use client";

import { PaymentMethodMark } from "@/components/payment-method-mark";
import { buildDepositOptions, smsPaymentStatusLabel } from "@/lib/deposit-options";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  Gift,
  CreditCard,
  History,
  Loader2,
  Lock,
  ChevronRight,
  Check,
  ShieldCheck,
  Smartphone,
  Wallet,
} from "lucide-react";
import { ApiRequestError, api, type PaymentProvider, type SmsPayment } from "@/lib/api";
import { PlayerNotice } from "@/components/player-notice";
import {
  DepositCheckoutSheet,
  type DepositCheckoutSheetSession,
} from "@/components/deposit-checkout-sheet";
import {
  SmsPaymentSheet,
  type SmsPaymentAccount,
  type SmsPaymentSession,
} from "@/components/sms-payment-sheet";
import { generateIdempotencyKey } from "@/lib/odds-lock";
import { useApp } from "@/components/providers";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import {
  formatEurAsCurrency,
  formatLocalAmount,
  formatPresetChip,
  localToEur,
} from "@/lib/countries";
import { cn } from "@/lib/format";

export default function DepositPage() {
  const router = useRouter();
  const { authReady, toast, user, countryConfig, currency, currencyConfig } =
    useApp();
  const [bonusCapEur, setBonusCapEur] = useState(0);
  const [providers, setProviders] = useState<PaymentProvider[]>([]);
  const [paypalClientId, setPaypalClientId] = useState<string | null>(null);
  const [stripePublishableKey, setStripePublishableKey] = useState<
    string | null
  >(null);
  const [manualMethods, setManualMethods] = useState<{
    mobile_money: boolean; sepa: boolean; gift_card: boolean; sms: boolean;
  } | null>(null);
  const [configError, setConfigError] = useState(false);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [smsPayments, setSmsPayments] = useState<SmsPayment[]>([]);
  const [selectedOptionKey, setSelectedOptionKey] = useState("");
  const [smsAccounts, setSmsAccounts] = useState<SmsPaymentAccount[]>([]);
  const [smsWindowMinutes, setSmsWindowMinutes] = useState(30);
  const [smsSession, setSmsSession] = useState<SmsPaymentSession | null>(null);
  const [mobileMoneyAccounts, setMobileMoneyAccounts] = useState<
    Array<{ country: string; label: string; number: string }>
  >([]);
  const [prevCur, setPrevCur] = useState(currency);
  const [amountText, setAmountText] = useState(() =>
    String(currencyConfig.defaultDepositLocal)
  );
  if (prevCur !== currency) {
    setPrevCur(currency);
    setAmountText(String(currencyConfig.defaultDepositLocal));
  }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetSession, setSheetSession] =
    useState<DepositCheckoutSheetSession | null>(null);

  const inFlightRef = useRef(false);
  const idempotencySlotRef = useRef<{ key: string; sig: string } | null>(null);
  const popupWindowRef = useRef<Window | null>(null);
  const handledUrlReturnRef = useRef(false);

  useEffect(() => {
    let active = true;
    api.payments
      .providers()
      .then((r) => {
        if (!active) return;
        setProviders(r.providers);
        setPaypalClientId(r.paypalClientId ?? null);
        setStripePublishableKey(r.stripePublishableKey ?? null);
        setManualMethods({
          mobile_money: r.manualMethods?.mobile_money ?? false,
          sepa: r.manualMethods?.sepa ?? false,
          gift_card: r.manualMethods?.gift_card ?? false,
          sms: r.manualMethods?.sms ?? false,
        });
        setMobileMoneyAccounts(r.mobileMoneyAccounts ?? []);
        setConfigError(false);
      })
      .catch(() => {
        if (active) { setProviders([]); setConfigError(true); }
      });
    // Configuration du paiement par SMS (numéros + USSD) : une seule lecture.
    api.payments.sms
      .config()
      .then((r) => {
        if (!active) return;
        setSmsAccounts(r.accounts ?? []);
        setSmsWindowMinutes(r.windowMinutes ?? 30);
        setSmsEnabled(Boolean(r.enabled));
        setSmsPayments(r.payments ?? []);
      })
      .catch(() => {
        /* canal SMS indisponible : le moyen de paiement reste masqué */
      });
    return () => {
      active = false;
    };
  }, []);

  // Plafond du bonus de dépôt (configuré par l'admin) affiché dans la devise du joueur.
  useEffect(() => {
    let active = true;
    api.config
      .currency()
      .then((c) => {
        if (!active || !c.depositBonus?.enabled) return;
        setBonusCapEur(Math.max(0, Number(c.depositBonus.maxBonusEur) || 0));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Traitement sur place d'un éventuel retour `?deposit=stripe|paypal|cancelled` sur `/parametres/depot`
  useEffect(() => {
    if (handledUrlReturnRef.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const dep = params.get("deposit");
    if (!dep) return;
    handledUrlReturnRef.current = true;

    const ref = params.get("ref");
    const token = params.get("token") ?? params.get("ba_token");
    window.history.replaceState(null, "", "/parametres/depot");

    if (dep === "cancelled") {
      toast({ kind: "info", title: "Paiement annulé" });
      return;
    }
    if (dep === "stripe" && ref) {
      queueMicrotask(() => {
        setSheetSession({
          kind: "verifying",
          provider: "stripe",
          providerRef: ref,
        });
      });
      return;
    }
    if (dep === "paypal" && token) {
      queueMicrotask(() => {
        setSheetSession({
          kind: "verifying",
          provider: "paypal",
          providerRef: token,
        });
      });
    }
  }, [toast]);

  const options = buildDepositOptions({
    countryCode: countryConfig.code,
    manualMethods,
    providers,
    mobileMoneyAccounts,
    smsEnabled,
    smsAccounts,
  });
  const selectedOption = options.find((option) => option.key === selectedOptionKey);
  const method = selectedOption?.method;

  if (!authReady && !user) {
    return <PulseFlashLoader />;
  }

  if (!user) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-2 pt-3 pb-6 lg:px-0">
        <div className="glass-card rounded-xl p-4 text-center">
          <p className="font-display text-[12px] font-medium text-ink">
            Connectez-vous pour effectuer un dépôt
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

  const parsed = Number(amountText.replace(",", "."));
  const localAmount =
    Number.isFinite(parsed) && parsed > 0
      ? currencyConfig.decimals === 0
        ? Math.round(parsed)
        : Math.round(parsed * 100) / 100
      : 0;
  const amount = localToEur(localAmount, currency);
  const localFormatted =
    localAmount > 0 ? formatLocalAmount(localAmount, currency) : "";
  const isManual = method === "mobile_money" || method === "sepa" || method === "gift_card";
  const isSms = method === "sms";
  const effectiveMinLocal = isManual || isSms
    ? currencyConfig.minDepositLocal
    : Math.max(
        currencyConfig.minDepositLocal,
        currencyConfig.decimals === 0
          ? Math.ceil(0.5 * currencyConfig.rateFromEur)
          : Math.ceil(0.5 * currencyConfig.rateFromEur * 100) / 100
      );
  const validAmount =
    localAmount >= effectiveMinLocal &&
    localAmount <= currencyConfig.maxDepositLocal;

  const onlineProvider =
    method === "stripe" || method === "paypal"
      ? providers.find((p) => p.id === method)
      : undefined;

  const canSubmit =
    !loading &&
    !configError &&
    validAmount &&
    Boolean(selectedOption) &&
    (isManual || (isSms && smsAccounts.some((a) => a.operator === selectedOption?.smsOperator)) || Boolean(onlineProvider?.enabled));

  const submit = async () => {
    if (!canSubmit || inFlightRef.current) return;
    setError(null);

    if (method === "sms") {
      setSmsSession({
        amountLocal: localAmount,
        amountLabel: localFormatted,
        accounts: smsAccounts.filter((a) => a.operator === selectedOption?.smsOperator),
        windowMinutes: smsWindowMinutes,
      });
      return;
    }

    if (method === "mobile_money" || method === "sepa" || method === "gift_card") {
      setSheetSession({
        kind: "manual",
        method,
        amountEur: amount,
        amountLabel: localFormatted,
        account: selectedOption?.account,
      });
      return;
    }

    if (method !== "stripe" && method !== "paypal") return;
    inFlightRef.current = true;
    const useEmbeddedStripe =
      method === "stripe" && Boolean(stripePublishableKey);
    const sig = `${method}:${useEmbeddedStripe ? "emb" : "online"}:${amount}`;
    if (!idempotencySlotRef.current || idempotencySlotRef.current.sig !== sig) {
      idempotencySlotRef.current = {
        key: generateIdempotencyKey("dep"),
        sig,
      };
    }
    const idempotencyKey = idempotencySlotRef.current.key;

    // Si Stripe fonctionne en mode hébergé (sans clé publique `pk_...`) sur navigateur,
    // on pré-ouvre une fenêtre compacte centrée dans le geste utilisateur tout en gardant
    // le BottomSheet de suivi ouvert sur la page Déposer des fonds.
    let preOpenedPopup: Window | null = null;
    if (
      method === "stripe" &&
      !useEmbeddedStripe &&
      typeof window !== "undefined" &&
      !/PulseBetAndroid/i.test(window.navigator.userAgent)
    ) {
      const w = 460;
      const h = 680;
      const left = Math.max(0, Math.round((window.screen.width - w) / 2));
      const top = Math.max(0, Math.round((window.screen.height - h) / 2));
      preOpenedPopup = window.open(
        "about:blank",
        "pulse_deposit_checkout",
        `popup=yes,width=${w},height=${h},left=${left},top=${top}`
      );
      popupWindowRef.current = preOpenedPopup;
    }

    setLoading(true);
    try {
      const r = await api.payments.create(method, amount, idempotencyKey, {
        uiMode: useEmbeddedStripe ? "embedded" : "hosted",
        returnPath: "/parametres/depot",
      });
      idempotencySlotRef.current = null;

      if (method === "paypal") {
        setSheetSession({
          kind: "paypal",
          amountLabel: localFormatted,
          providerRef: r.providerRef || "",
          checkoutUrl: r.url,
          paypalClientId,
          chargeCurrency: r.chargeCurrency || "EUR",
        });
      } else {
        if (preOpenedPopup && !preOpenedPopup.closed && r.url) {
          preOpenedPopup.location.assign(r.url);
        }
        setSheetSession({
          kind: "stripe",
          amountLabel: localFormatted,
          providerRef: r.providerRef || "",
          checkoutUrl: r.url,
          clientSecret: r.clientSecret ?? null,
          stripePublishableKey,
        });
      }
      inFlightRef.current = false;
      setLoading(false);
    } catch (e) {
      if (preOpenedPopup && !preOpenedPopup.closed) {
        try {
          preOpenedPopup.close();
        } catch {
          /* ignore */
        }
      }
      popupWindowRef.current = null;
      if (e instanceof ApiRequestError && e.status >= 400 && e.status < 500) {
        idempotencySlotRef.current = null;
      }
      setError(e instanceof Error ? e.message : "Dépôt indisponible");
      inFlightRef.current = false;
      setLoading(false);
      toast({
        kind: "error",
        title: "Dépôt impossible",
        description: "Vérifiez les informations saisies",
      });
    }
  };

  return (
    <>
      <div className="mx-auto w-full max-w-[1080px] px-3 pb-10 pt-3 sm:px-5 lg:pt-6">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={() => {
              if (typeof window !== "undefined" && window.history.length > 1) router.back();
              else { triggerRouteLoader("/parametres"); router.push("/parametres"); }
            }} aria-label="Retour au compte" className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#e7e9ee] bg-white text-[#151b2b]">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#b81d2b]">PORTEFEUILLE</p><h1 className="text-xl font-bold tracking-tight text-[#151b2b]">Déposer des fonds</h1></div>
          </div>
          <Link href="/parametres/transactions" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#e7e9ee] bg-white px-3 text-xs font-semibold text-[#414957]"><History className="h-4 w-4" /> Historique</Link>
        </div>
        <PlayerNotice kind="deposit" />
        <div className="mb-5 mt-3 flex items-center gap-2 text-[11px] font-semibold text-[#838a98]" aria-label="Étapes du dépôt">
          <span className="flex items-center gap-1.5 text-[#d7192d]"><span className="grid h-6 w-6 place-items-center rounded-full bg-[#d7192d] text-white">1</span> Montant</span><span className="h-px flex-1 bg-[#e3e6eb]" />
          <span className="flex items-center gap-1.5 text-[#343a46]"><span className="grid h-6 w-6 place-items-center rounded-full bg-white ring-1 ring-[#dce0e6]">2</span> Paiement</span><span className="h-px flex-1 bg-[#e3e6eb]" />
          <span className="flex items-center gap-1.5"><span className="grid h-6 w-6 place-items-center rounded-full bg-white ring-1 ring-[#dce0e6]">3</span> Suivi</span>
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 shadow-[0_3px_16px_rgba(15,23,42,0.04)] sm:p-5">
              <div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">ÉTAPE 01</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Quel montant déposer ?</h2></div><span className="rounded-full bg-[#f3f4f6] px-3 py-1.5 text-[11px] font-bold text-[#525b6a]">{currency}</span></div>
              <label htmlFor="deposit-amount" className="sr-only">Montant du dépôt</label>
              <div className="mt-4 flex items-center gap-2 rounded-2xl border border-[#e4e7ec] bg-[#f8f9fb] px-4 py-3 focus-within:border-[#df2034]">
                <input id="deposit-amount" type="text" inputMode={currencyConfig.decimals === 0 ? "numeric" : "decimal"} value={amountText} onChange={(e) => setAmountText(e.target.value)} className="min-w-0 flex-1 bg-transparent text-[26px] font-bold tabular-nums text-[#151b2b] outline-none" placeholder={String(currencyConfig.defaultDepositLocal)} />
                <span className="text-sm font-semibold text-[#6b7280]">{currencyConfig.symbol}</span>
              </div>
              <p className="mt-2 text-[11px] text-[#7a8391]">Entre {formatLocalAmount(effectiveMinLocal, currency)} et {formatLocalAmount(currencyConfig.maxDepositLocal, currency)}</p>
              <div className="mt-4 grid grid-cols-5 gap-1.5">{currencyConfig.depositPresetsLocal.map((q) => <button key={q} type="button" onClick={() => setAmountText(String(q))} aria-pressed={localAmount === q} className={cn("h-10 min-w-0 rounded-xl border text-[10px] font-semibold tabular-nums transition", localAmount === q ? "border-[#dc1f33] bg-[#fff1f2] text-[#c7192c]" : "border-[#eceef2] bg-white text-[#525b6a]")}><span className="block truncate px-0.5">{formatPresetChip(q, currency)}</span></button>)}</div>
            </section>
            <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 shadow-[0_3px_16px_rgba(15,23,42,0.04)] sm:p-5">
              <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">ÉTAPE 02</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Choisir un moyen de paiement</h2><p className="mt-1 text-xs text-[#88909d]">Les moyens disponibles pour votre compte</p>
              {configError ? <p role="alert" className="mt-4 rounded-xl bg-[#fff1f2] p-3 text-xs text-[#b42332]">Impossible de charger les moyens de paiement. Actualisez la page pour réessayer.</p> : !manualMethods ? <p role="status" className="mt-4 text-xs text-[#7a8391]">Chargement des moyens de paiement…</p> : options.length === 0 ? <p className="mt-4 rounded-xl bg-[#f7f8fa] p-3 text-xs text-[#7a8391]">Aucun moyen de paiement disponible pour le moment.</p> : (
                <div className="mt-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Moyen de paiement">{options.map((option) => {
                  const selected = selectedOption?.key === option.key;
                  const Icon = option.method === "sepa" ? Building2 : option.method === "gift_card" ? Gift : option.method === "stripe" ? CreditCard : option.method === "paypal" ? Wallet : Smartphone;
                  return <button key={option.key} type="button" role="radio" aria-checked={selected} onClick={() => { setSelectedOptionKey(option.key); setError(null); }} className={cn("flex min-h-[76px] items-center gap-3 rounded-2xl border p-3 text-left transition", selected ? "border-[#db2034] bg-[#fff7f8] ring-1 ring-[#db2034]/10" : "border-[#ebedf1] bg-white hover:border-[#d5d9e0]")}>
                    <span className="grid h-10 min-w-10 place-items-center rounded-xl border border-[#eff0f2] bg-white px-1"><PaymentMethodMark method={option.brand ?? option.method} countryCode={countryConfig.code} max={option.brand ? 1 : 2} fallback={<Icon className="h-5 w-5 text-[#6b7280]" />} /></span>
                    <span className="min-w-0 flex-1"><span className="block text-[12px] font-bold text-[#1c2432]">{option.label}</span><span className="mt-1 block text-[10px] leading-4 text-[#7d8694]">{option.description}</span></span>
                    <span className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-full border", selected ? "border-[#d7192d] bg-[#d7192d] text-white" : "border-[#d3d8e0]")}>{selected && <Check className="h-3 w-3" />}</span>
                  </button>;
                })}</div>
              )}
            </section>
            {smsPayments.length > 0 && <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 sm:p-5"><div className="flex items-center justify-between gap-3"><h2 className="text-[15px] font-bold text-[#151b2b]">Suivi des demandes SMS</h2><button type="button" onClick={() => { void api.payments.sms.config().then((r) => setSmsPayments(r.payments ?? [])).catch(() => setError("Impossible d’actualiser les demandes SMS.")); }} className="rounded-lg bg-[#f3f4f6] px-3 py-2 text-[11px] font-semibold text-[#525b6a]">Actualiser</button></div><p className="mt-1 text-xs text-[#88909d]">Vos dernières demandes, y compris celles en attente</p><div className="mt-3 divide-y divide-[#eef0f3]">{smsPayments.map((payment) => <div key={payment.ref} className="flex items-center justify-between gap-3 py-3 text-xs"><div className="min-w-0"><p className="font-semibold text-[#253040]">{payment.operator.toUpperCase()} · {formatLocalAmount(payment.amountLocal, payment.currency)}</p><p className="mt-1 break-all text-[10px] text-[#89919e]">Réf. {payment.ref}</p></div><span className="text-right text-[11px] font-semibold text-[#626b79]">{smsPaymentStatusLabel(payment.status)}</span></div>)}</div></section>}
            <details className="rounded-2xl border border-[#f2e5c9] bg-[#fffaf0] px-4 py-3 text-[11px] leading-relaxed text-[#866c34]"><summary className="cursor-pointer font-semibold">Informations sur le bonus de dépôt</summary><p className="mt-2">Bonus de dépôt : +50 % sur le 1er, +75 % sur le 2e et +100 % sur le 3e dépôt {bonusCapEur > 0 && <>· maximum {formatEurAsCurrency(bonusCapEur, currency)} par bonus</>} · mises 4× à cote ≥ 1,30 avant retrait du bonus ; un retrait anticipé annule le bonus restant.</p></details>
          </div>
          <section className="rounded-[20px] border border-[#e8eaf0] bg-white p-4 shadow-[0_3px_16px_rgba(15,23,42,0.04)] sm:p-5 lg:sticky lg:top-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a0a6b1]">RÉCAPITULATIF</p><h2 className="mt-1 text-[15px] font-bold text-[#151b2b]">Votre dépôt</h2>
            <div className="mt-4 space-y-3 border-b border-[#eef0f3] pb-4 text-xs"><div className="flex justify-between gap-3"><span className="text-[#89919e]">Moyen</span><span className="text-right font-semibold text-[#253040]">{selectedOption?.label ?? "—"}</span></div><div className="flex justify-between gap-3"><span className="text-[#89919e]">Montant demandé</span><span className="font-semibold text-[#253040]">{localFormatted || "—"}</span></div><div className="flex justify-between gap-3"><span className="text-[#89919e]">Frais éventuels</span><span className="text-right text-[#626b79]">À vérifier auprès du prestataire</span></div></div>
            <div className="mt-4 flex justify-between gap-3"><span className="text-xs font-semibold text-[#485161]">Montant demandé au crédit</span><span className="text-base font-bold text-[#151b2b]">{localFormatted || "—"}</span></div>
            <p className="mt-2 text-[10px] leading-relaxed text-[#89919e]">Le solde est crédité après confirmation et vérification du paiement. Les frais éventuels peuvent être facturés séparément.</p>
            {error && <p role="alert" className="mt-3 rounded-xl bg-[#fff1f2] p-3 text-xs text-[#b42332]">{error}</p>}
            <button type="button" disabled={!canSubmit} onClick={() => void submit()} className={cn("mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-bold text-white", canSubmit ? "bg-[#dc1026] active:scale-[0.99]" : "cursor-not-allowed bg-[#cdd2da]")}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <>Continuer <ChevronRight className="h-4 w-4" /></>}</button>
            <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[10px] text-[#89919e]"><ShieldCheck className="h-3.5 w-3.5" /> Suivez vos demandes sur cette page et dans l’historique</p>
          </section>
        </div>
      </div>

      <DepositCheckoutSheet
        session={sheetSession}
        onClose={() => setSheetSession(null)}
        popupWindowRef={popupWindowRef}
      />

      <SmsPaymentSheet session={smsSession} onClose={() => { setSmsSession(null); void api.payments.sms.config().then((r) => setSmsPayments(r.payments ?? [])).catch(() => {}); }} />
    </>
  );
}
