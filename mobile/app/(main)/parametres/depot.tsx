import { nextDepositStep, previousDepositStep, type DepositStep } from "@/lib/deposit-wizard";
import { PaymentMethodMark } from "@/components/payment-method-mark";
import { buildDepositOptions, type DepositAccount } from "@/lib/deposit-options";
import * as Clipboard from "expo-clipboard";
import { GiftCardMark } from "@/components/gift-card-mark";
import React, { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  ArrowLeft,
  Building2,
  Check,
  ChevronRight,
  Copy,
  ShieldCheck,
  CreditCard,
  Gift,
  History,
  Lock,
  Smartphone,
  Wallet,
  X,
  Coins,
} from "lucide-react-native";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { SmsPaymentSheet } from "@/components/sms-payment-sheet";
import { CryptoPaymentSheet } from "@/components/crypto-payment-sheet";
import { useApp } from "@/context/app-context";
import {
  api,
  ApiHttpError,
  type PaymentProvider,
  type SmsPublicConfig,
} from "@/lib/api";
import {
  formatEurAsCurrency,
  formatLocalAmount,
  formatPresetChip,
  localToEur,
} from "@/lib/countries";
import { openInAppUrl } from "@/lib/external-url";
import { createIdempotencyKey } from "@/lib/http";
import { useActivePathname, useRouter } from "@/lib/router";
import {
  GIFT_CARDS,
  GiftCardId,
  getGiftCardDef,
  validateGiftCard,
} from "@/lib/gift-cards";
import { COLORS, triggerHaptic } from "@/theme/tokens";
import { PlayerNotice } from "@/components/player-notice";

// Cache mémoire de la disponibilité SMS (hydratation synchrone entre montages).
let smsRemoteMemoryCache: boolean | null = null;

export default function DepositScreen() {
  const router = useRouter();
  const activePathname = useActivePathname();
  const {
    authReady,
    sessionRestoring,
    toast,
    user,
    bumpBets,
    hapticsEnabled,
    setBalance,
    countryConfig,
    currency,
    currencyConfig,
  } = useApp();

  const [bonusCapEur, setBonusCapEur] = useState(0);
  const [providers, setProviders] = useState<PaymentProvider[]>([]);
  const [manualMethods, setManualMethods] = useState<{ mobile_money: boolean; sepa: boolean; gift_card: boolean; sms: boolean } | null>(null);
  const [configError, setConfigError] = useState(false);
  const [mobileMoneyAccounts, setMobileMoneyAccounts] = useState<DepositAccount[]>([]);
  const [selectedOptionKey, setSelectedOptionKey] = useState("");
  const [step, setStep] = useState<DepositStep>(1);
  const previousActivePath = useRef(activePathname);
  useEffect(() => {
    if (activePathname === "/parametres/depot" && previousActivePath.current !== activePathname) {
      setStep(1);
    }
    previousActivePath.current = activePathname;
  }, [activePathname]);
  const [manualAccount, setManualAccount] = useState<DepositAccount | undefined>();
  const [manualSheetMethod, setManualSheetMethod] = useState<"mobile_money" | "sepa" | "gift_card">("mobile_money");
  const [smsSheetAccounts, setSmsSheetAccounts] = useState<SmsPublicConfig["accounts"]>([]);
  const [numberCopied, setNumberCopied] = useState(false);
  // Canal « Paiement par SMS » (Mobile Money USSD) piloté par l'admin.
  const [smsConfig, setSmsConfig] = useState<SmsPublicConfig | null>(null);
  const [smsSheetOpen, setSmsSheetOpen] = useState(false);
  const [cryptoSheetOpen, setCryptoSheetOpen] = useState(false);
  const [cryptoSheetAmountUsdt, setCryptoSheetAmountUsdt] = useState(0);
  const [cryptoEnabled, setCryptoEnabled] = useState(false);
  const [cryptoRate, setCryptoRate] = useState(0);
  // Canal ouvert d'après `/api/payments` (source déjà chargée par l'écran) et
  // état de chargement détaillé de `/api/payments/sms`.
  const [smsRemoteEnabled, setSmsRemoteEnabled] = useState(false);
  const smsRemoteConfirmedRef = useRef(false);
  // Hydratation depuis le cache : le bouton SMS ne « flip » plus de
  // indisponible à disponible à chaque montage.
  useEffect(() => {
    if (smsRemoteMemoryCache !== null) {
      setSmsRemoteEnabled(smsRemoteMemoryCache);
      return;
    }
    if (smsRemoteConfirmedRef.current) return;
    void AsyncStorage.getItem("pulse.smsRemoteEnabled")
      .then((v) => {
        if (v === null || smsRemoteConfirmedRef.current) return;
        const b = v === "1";
        smsRemoteMemoryCache = b;
        setSmsRemoteEnabled(b);
      })
      .catch(() => {});
  }, []);
  const [smsConfigState, setSmsConfigState] = useState<"loading" | "ready" | "error">(
    "loading"
  );
  useEffect(() => {
    let active = true;
    api
      .config()
      .then((c) => {
        if (!active || !c.depositBonus?.enabled) return;
        setBonusCapEur(Math.max(0, Number(c.depositBonus.maxBonusEur) || 0));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const [prevCur, setPrevCur] = useState(currency);
  const [amountText, setAmountText] = useState(() =>
    String(currencyConfig.defaultDepositLocal)
  );
  if (prevCur !== currency) {
    setPrevCur(currency);
    setAmountText(String(currencyConfig.defaultDepositLocal));
  }
  const [reference, setReference] = useState("");
  const [selectedGiftCardId, setSelectedGiftCardId] = useState<GiftCardId>("transcash");
  const [giftCardCode, setGiftCardCode] = useState("");
  const giftCardDef = getGiftCardDef(selectedGiftCardId);
  const giftValidation = validateGiftCard(selectedGiftCardId, giftCardCode);
  const [loading, setLoading] = useState(false);
  const [manualSheetOpen, setManualSheetOpen] = useState(false);
  const [manualSheetDone, setManualSheetDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);

  useEffect(() => {
    if (activePathname !== "/parametres/depot" || step === 1 || manualSheetOpen || smsSheetOpen || cryptoSheetOpen) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setError(null);
      setStep(previousDepositStep(step));
      return true;
    });
    return () => subscription.remove();
  }, [activePathname, step, manualSheetOpen, smsSheetOpen, cryptoSheetOpen]);

  const inFlightRef = useRef(false);
  const idempotencySlotRef = useRef<{ key: string; sig: string } | null>(null);

  const loadProviders = useCallback(async () => {
    try {
      const r = await api.payments.providers();
      setProviders(r.providers);
      setManualMethods({ mobile_money: r.manualMethods?.mobile_money ?? false, sepa: r.manualMethods?.sepa ?? false, gift_card: r.manualMethods?.gift_card ?? false, sms: r.manualMethods?.sms ?? false });
      if (r.manualMethods?.crypto) setCryptoEnabled(true);
      setMobileMoneyAccounts(r.mobileMoneyAccounts ?? []);
      setConfigError(false);
      const smsOn = Boolean(r.manualMethods?.sms);
      smsRemoteConfirmedRef.current = true;
      smsRemoteMemoryCache = smsOn;
      setSmsRemoteEnabled(smsOn);
      void AsyncStorage.setItem(
        "pulse.smsRemoteEnabled",
        smsOn ? "1" : "0",
      ).catch(() => {});
    } catch {
      setConfigError(true);
    }
  }, []);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  /**
   * Configuration du canal SMS avec réessais : au premier montage l'instance
   * serverless peut être froide et la requête expirer (12 s). Sans cela la
   * tuile restait bloquée sur « Non configuré » jusqu'au redémarrage de l'app.
   */
  const loadSmsConfig = useCallback(async (): Promise<SmsPublicConfig | null> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const c = await api.payments.sms.config();
        setSmsConfig(c);
        setSmsConfigState("ready");
        return c;
      } catch {
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
        }
      }
    }
    setSmsConfigState("error");
    return null;
  }, []);

  useEffect(() => {
    void loadSmsConfig();
  }, [loadSmsConfig]);

  // Configuration du canal USDT (TRON) : activation + taux EUR/USDT.
  useEffect(() => {
    let active = true;
    api.payments.crypto
      .config()
      .then((c) => {
        if (!active) return;
        setCryptoEnabled((prev) => prev || Boolean(c.enabled));
        setCryptoRate(Number(c.usdtEurRate) || 0);
      })
      .catch(() => {
        /* canal crypto indisponible : le moyen de paiement reste masqué */
      });
    return () => {
      active = false;
    };
  }, []);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([loadProviders(), loadSmsConfig()]);
    } finally {
      setRefreshing(false);
    }
  }, [loadProviders, loadSmsConfig]);

  const options = buildDepositOptions({ countryCode: countryConfig.code, manualMethods, providers, mobileMoneyAccounts, smsEnabled: Boolean(smsConfig?.enabled), smsAccounts: smsConfig?.accounts ?? [], cryptoEnabled });
  const selectedOption = options.find((option) => option.key === selectedOptionKey);
  const method = selectedOption?.method;

  if ((!authReady || sessionRestoring) && !user) {
    return (
      <View style={styles.page}>
        <PulseFlashLoader />
      </View>
    );
  }

  if (!user) {
    return (
      <View style={[styles.page, styles.guestWrap]}>
        <View style={styles.card}>
          <Text style={styles.guestTitle}>
            Connectez-vous pour effectuer un dépôt
          </Text>
          <Pressable
            onPress={() => router.push("/auth?mode=login")}
            style={styles.redBtn}
          >
            <Text style={styles.redBtnText}>Connexion</Text>
          </Pressable>
        </View>
      </View>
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
  const localFormatted = validLocalLabel(localAmount, currency);
  const isManual = method === "mobile_money" || method === "sepa" || method === "gift_card";
  const isSms = method === "sms";
  const isCrypto = method === "crypto";
  const smsAvailable = Boolean(smsConfig?.enabled) || smsRemoteEnabled;
  const effectiveMinLocal = !method || isManual || isSms || isCrypto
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

  const validBaseAmount = localAmount >= currencyConfig.minDepositLocal && localAmount <= currencyConfig.maxDepositLocal;

  const onlineProvider =
    method === "stripe" || method === "paypal"
      ? providers.find((p) => p.id === method)
      : undefined;

  const canOpenCheckout =
    !loading &&
    !configError &&
    validAmount &&
    Boolean(selectedOption) &&
    (isManual ||
      isCrypto ||
      Boolean(onlineProvider?.enabled) ||
      (isSms && smsAvailable));

  const openCheckoutSheet = async () => {
    if (!canOpenCheckout || inFlightRef.current) return;
    setError(null);

    if (isCrypto) {
      // Montant saisi dans la devise du compte → USDT (taux public, micro-USDT
      // exact pour l'affichage ; le serveur refige son taux à la création).
      const rate = cryptoRate > 0 ? cryptoRate : 0.92;
      setCryptoSheetAmountUsdt(Math.round((amount / rate) * 1_000_000) / 1_000_000);
      triggerHaptic("light", hapticsEnabled);
      setCryptoSheetOpen(true);
      return;
    }

    if (isSms) {
      let channel = smsConfig;
      if (!channel || channel.accounts.length === 0) {
        setLoading(true);
        channel = await loadSmsConfig();
        setLoading(false);
      }
      if (!channel?.enabled || channel.accounts.length === 0) {
        setError(
          channel
            ? "Le paiement par SMS est désactivé par l'administrateur."
            : "Canal SMS injoignable. Vérifiez votre connexion puis réessayez."
        );
        return;
      }
      const selectedAccounts = channel.accounts.filter((a) => a.operator === selectedOption?.smsOperator);
      if (!selectedAccounts.length) { setError("Cet opérateur n’est plus disponible. Choisissez un autre moyen."); return; }
      setSmsSheetAccounts(selectedAccounts);
      triggerHaptic("light", hapticsEnabled);
      setSmsSheetOpen(true);
      return;
    }

    if (method === "mobile_money" || method === "sepa" || method === "gift_card") {
      setManualSheetMethod(method);
      setManualAccount(selectedOption?.account);
      setNumberCopied(false);
      setSheetError(null);
      setManualSheetDone(false);
      setManualSheetOpen(true);
      return;
    }

    if (method !== "stripe" && method !== "paypal") return;
    inFlightRef.current = true;
    const sig = `${method}:online:${amount}`;
    if (!idempotencySlotRef.current || idempotencySlotRef.current.sig !== sig) {
      idempotencySlotRef.current = {
        key: createIdempotencyKey("dep"),
        sig,
      };
    }
    const idempotencyKey = idempotencySlotRef.current.key;

    setLoading(true);
    try {
      const r = await api.payments.create(method, amount, idempotencyKey, {
        returnPath: "/parametres/depot",
      });
      idempotencySlotRef.current = null;
      openInAppUrl(r.url, {
        title: method === "paypal" ? "Paiement PayPal" : "Paiement par carte",
        provider: method,
        providerRef: r.providerRef,
        amountLabel: localFormatted,
      });
      inFlightRef.current = false;
      setLoading(false);
    } catch (e) {
      if (e instanceof ApiHttpError && e.status >= 400 && e.status < 500) {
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

    const submitManualInSheet = async () => {
    if (loading || inFlightRef.current || !validAmount) return;

    if (manualSheetMethod === "gift_card") {
      if (!giftValidation.valid) {
        setSheetError(giftValidation.error ?? "Code invalide");
        return;
      }
      inFlightRef.current = true;
      const sig = `gift_card:${selectedGiftCardId}:${giftValidation.cleaned}:${amount}`;
      if (!idempotencySlotRef.current || idempotencySlotRef.current.sig !== sig) {
        idempotencySlotRef.current = {
          key: createIdempotencyKey("dep"),
          sig,
        };
      }
      const idempotencyKey = idempotencySlotRef.current.key;
      setLoading(true);
      setSheetError(null);
      try {
        await api.payments.manual({
          method: "gift_card",
          cardType: selectedGiftCardId,
          code: giftValidation.cleaned,
          amount,
          idempotencyKey,
        });
        idempotencySlotRef.current = null;
        triggerHaptic("success", hapticsEnabled);
        bumpBets();
        setManualSheetDone(true);
        setGiftCardCode("");
      } catch (e) {
        if (e instanceof ApiHttpError && e.status >= 400 && e.status < 500) {
          idempotencySlotRef.current = null;
        }
        setSheetError(e instanceof Error ? e.message : "Dépôt indisponible");
        toast({
          kind: "error",
          title: "Dépôt impossible",
          description: "Vérifiez les informations saisies",
        });
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
      return;
    }

    const cleanRef = reference.trim();
    if (cleanRef.length < 4) {
      setSheetError("Saisissez la référence ou le numéro. Minimum 4 caractères.");
      return;
    }

    inFlightRef.current = true;
    const manualMethod = manualSheetMethod === "sepa" ? "sepa" : "mobile_money";
    const sig = `${manualMethod}:${cleanRef}:${amount}`;
    if (!idempotencySlotRef.current || idempotencySlotRef.current.sig !== sig) {
      idempotencySlotRef.current = {
        key: createIdempotencyKey("dep"),
        sig,
      };
    }
    const idempotencyKey = idempotencySlotRef.current.key;

    setLoading(true);
    setSheetError(null);
    try {
      await api.payments.manual({
        method: manualMethod,
        reference: cleanRef,
        amount,
        idempotencyKey,
      });
      idempotencySlotRef.current = null;
      triggerHaptic("success", hapticsEnabled);
      bumpBets();
      setManualSheetDone(true);
      setReference("");
    } catch (e) {
      if (e instanceof ApiHttpError && e.status >= 400 && e.status < 500) {
        idempotencySlotRef.current = null;
      }
      setSheetError(e instanceof Error ? e.message : "Dépôt indisponible");
      toast({
        kind: "error",
        title: "Dépôt impossible",
        description: "Vérifiez les informations saisies",
      });
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  };

  const closeManualSheet = () => {
    if (loading) return;
    setManualSheetOpen(false);
    setManualSheetDone(false);
    setSheetError(null);
  };

  return (
    <>
            <PullToRefresh refreshing={refreshing} onRefresh={onRefresh}>
      <ScrollView
        style={styles.page}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        
      >
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <Pressable accessibilityRole="button" accessibilityLabel={step > 1 ? "Étape précédente" : "Retour au compte"} onPress={() => { if (step > 1) { setStep(previousDepositStep(step)); setError(null); } else router.back("/parametres"); }} style={styles.roundBackBtn}><ArrowLeft size={17} color={COLORS.ink} /></Pressable>
            <View style={{ flex: 1 }}><Text style={styles.eyebrowRed}>PORTEFEUILLE</Text><Text style={styles.pageTitle}>Déposer des fonds</Text></View>
          </View>
          <Pressable accessibilityRole="button" onPress={() => router.push("/parametres/transactions")} style={styles.historyPill}><History size={14} color={COLORS.ink} /><Text style={styles.historyPillText}>Historique</Text></Pressable>
        </View>
        <PlayerNotice kind="deposit" />
        <View accessibilityLabel={`Étape ${step} sur 3 : ${["montant", "paiement", "récapitulatif"][step - 1]}`} style={styles.stepsRow}>
          {(["Montant", "Paiement", "Récapitulatif"] as const).map((label, index) => {
            const number = index + 1;
            const active = step === number;
            const done = step > number;
            return <React.Fragment key={label}><View style={styles.stepItem}><Text style={[styles.stepCircle, active && styles.stepCircleActive, done && styles.stepCircleDone]}>{done ? "✓" : number}</Text><Text style={active ? styles.stepActiveText : styles.stepText}>{label}</Text></View>{index < 2 ? <View style={styles.stepLine} /> : null}</React.Fragment>;
          })}
        </View>
        <View style={{ gap: 14 }}>
          {step === 1 ? <>
          <View style={styles.card}>
            <View style={styles.sectionHeading}><View><Text style={styles.eyebrow}>ÉTAPE 01</Text><Text style={styles.sectionTitle}>Quel montant déposer ?</Text></View><Text style={styles.currencyBadge}>{currency}</Text></View>
            <View style={styles.amountInputWrap}><TextInput accessibilityLabel="Montant du dépôt" value={amountText} onChangeText={setAmountText} keyboardType={currencyConfig.decimals === 0 ? "number-pad" : "decimal-pad"} placeholder={String(currencyConfig.defaultDepositLocal)} placeholderTextColor={COLORS.dim} style={styles.amountInput} /><Text style={styles.euroSymbol}>{currencyConfig.symbol}</Text></View>
            <Text style={styles.amountHint}>Entre {formatLocalAmount(currencyConfig.minDepositLocal, currency)} et {formatLocalAmount(currencyConfig.maxDepositLocal, currency)}</Text>
            <View style={styles.quickGrid}>{currencyConfig.depositPresetsLocal.map((q) => <Pressable key={q} accessibilityRole="button" accessibilityState={{ selected: localAmount === q }} onPress={() => setAmountText(String(q))} style={[styles.quickChip, localAmount === q && styles.quickChipActive]}><Text numberOfLines={1} style={[styles.quickChipText, localAmount === q && { color: "#c7192c" }]}>{formatPresetChip(q, currency)}</Text></Pressable>)}</View>
            <Pressable accessibilityRole="button" disabled={!validBaseAmount} onPress={() => { setError(null); setStep(nextDepositStep(1, validBaseAmount, false)); }} style={[styles.submitBtn, validBaseAmount ? styles.submitBtnReady : styles.submitBtnDisabled]}><Text style={[styles.submitBtnText, !validBaseAmount && { color: COLORS.dim }]}>Continuer</Text><ChevronRight size={16} color={validBaseAmount ? "#ffffff" : COLORS.dim} /></Pressable>
          </View>
          <View style={styles.bonusNote}><Text style={styles.bonusNoteText}>Bonus de dépôt : +50 % sur le 1er dépôt, +75 % sur le 2e, +100 % sur le 3e{bonusCapEur > 0 ? ` · maximum ${formatEurAsCurrency(bonusCapEur, currency)} par bonus` : ""} · mises 4× à cote ≥ 1,30 avant retrait du bonus · un retrait anticipé annule le bonus restant.</Text></View>
          </> : null}
          {step === 2 ? <>

          <View style={styles.card}>
            <Text style={styles.eyebrow}>ÉTAPE 02</Text><Text style={styles.sectionTitle}>Choisir un moyen de paiement</Text><Text style={styles.sectionSub}>Les moyens disponibles pour votre compte</Text>
            {configError ? <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.errorText}>Impossible de charger les moyens de paiement. Actualisez la page pour réessayer.</Text></View> : !manualMethods ? <Text style={styles.sectionSub}>Chargement des moyens de paiement…</Text> : options.length === 0 ? <Text style={styles.sectionSub}>Aucun moyen de paiement disponible pour le moment.</Text> : <View style={styles.methodsGrid} accessibilityRole="radiogroup">{options.map((option) => {
              const selected = selectedOption?.key === option.key;
              const Icon = option.method === "sepa" ? Building2 : option.method === "gift_card" ? Gift : option.method === "stripe" ? CreditCard : option.method === "paypal" ? Wallet : option.method === "crypto" ? Coins : Smartphone;
              return <Pressable key={option.key} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => { setSelectedOptionKey(option.key); setError(null); }} style={[styles.methodCell, selected && styles.methodCellSelected]}>
                <View style={styles.methodIcon}><PaymentMethodMark method={option.brand ?? option.method} countryCode={countryConfig.code} max={option.brand ? 1 : 2} fallback={<Icon size={19} color={COLORS.mist} />} /></View>
                <View style={{ flex: 1 }}><Text style={styles.methodLabel}>{option.label}</Text><Text style={styles.methodSub}>{option.description}</Text></View>
                <View style={[styles.radio, selected && styles.radioSelected]}>{selected ? <Check size={12} color="#ffffff" /> : null}</View>
              </Pressable>;
            })}</View>}
            {selectedOption && !validAmount ? <Text accessibilityRole="alert" style={[styles.errorText, { marginTop: 12 }]}>Pour ce moyen, choisissez un montant entre {formatLocalAmount(effectiveMinLocal, currency)} et {formatLocalAmount(currencyConfig.maxDepositLocal, currency)}.</Text> : null}
            <View style={styles.wizardButtons}><Pressable accessibilityRole="button" onPress={() => setStep(1)} style={styles.wizardBack}><Text style={styles.wizardBackText}>Retour</Text></Pressable><Pressable accessibilityRole="button" disabled={!canOpenCheckout} onPress={() => { setError(null); setStep(nextDepositStep(2, validAmount, canOpenCheckout)); }} style={[styles.submitBtn, styles.wizardNext, canOpenCheckout ? styles.submitBtnReady : styles.submitBtnDisabled]}><Text style={[styles.submitBtnText, !canOpenCheckout && { color: COLORS.dim }]}>Continuer</Text><ChevronRight size={16} color={canOpenCheckout ? "#ffffff" : COLORS.dim} /></Pressable></View>
          </View>
          </> : null}
          {step === 3 ? <View style={styles.card}>
            <Text style={styles.eyebrow}>RÉCAPITULATIF</Text><Text style={styles.sectionTitle}>Votre dépôt</Text>
            <View style={styles.summary}><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Moyen</Text><Text style={styles.summaryValue}>{selectedOption?.label ?? "—"}</Text></View><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Montant demandé</Text><Text style={styles.summaryValue}>{localFormatted || "—"}</Text></View><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Frais éventuels</Text><Text style={styles.summaryLabel}>À vérifier auprès du prestataire</Text></View></View>
            <View style={styles.summaryTotal}><Text style={styles.summaryTotalLabel}>Montant demandé au crédit</Text><Text style={styles.summaryTotalValue}>{localFormatted || "—"}</Text></View>
            <Text style={styles.disclaimer}>Le solde est crédité après confirmation et vérification du paiement. Les frais éventuels peuvent être facturés séparément.</Text>
            {error ? <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.errorText}>{error}</Text></View> : null}
            <Pressable accessibilityRole="button" disabled={!canOpenCheckout} onPress={() => void openCheckoutSheet()} style={[styles.submitBtn, canOpenCheckout ? styles.submitBtnReady : styles.submitBtnDisabled]}>{loading && !manualSheetOpen ? <ActivityIndicator size="small" color="#ffffff" /> : <><Text style={[styles.submitBtnText, !canOpenCheckout && { color: COLORS.dim }]}>Continuer</Text><ChevronRight size={16} color={canOpenCheckout ? "#ffffff" : COLORS.dim} /></>}</Pressable>
            <Pressable accessibilityRole="button" disabled={loading} onPress={() => { setError(null); setStep(2); }} style={[styles.wizardBack, { marginTop: 8 }]}><Text style={styles.wizardBackText}>Retour</Text></Pressable>
            <View style={styles.secureRow}><ShieldCheck size={14} color="#89919e" /><Text style={styles.secureText}>Crédit après confirmation du paiement</Text></View>
          </View> : null}

        </View>
      </ScrollView>
      </PullToRefresh>

      {/* BottomSheet intégré sur la page Déposer des fonds pour Mobile Money & Virement */}
      <Modal
        visible={manualSheetOpen}
        transparent
        statusBarTranslucent
        animationType="slide"
        onRequestClose={closeManualSheet}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.sheetBackdrop}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeManualSheet}
          />
          <View style={styles.sheetCard}>
            <View style={styles.sheetGrabber} />

            <View style={styles.sheetHeader}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.sheetTitle}>
                  {manualSheetMethod === "mobile_money"
                    ? "Dépôt Mobile Money"
                    : manualSheetMethod === "gift_card"
                    ? "Dépôt Carte Cadeau"
                    : "Dépôt par virement bancaire"}
                </Text>
                <Text numberOfLines={1} style={styles.sheetSub}>
                  Montant à créditer: {localFormatted}
                </Text>
              </View>
              <Pressable onPress={closeManualSheet} style={styles.sheetCloseBtn}>
                <X size={16} color={COLORS.ink} strokeWidth={2.3} />
              </Pressable>
            </View>

            {manualSheetDone ? (
              <View style={styles.doneWrap}>
                <View style={styles.doneCircle}>
                  <Check size={20} color={COLORS.win} strokeWidth={2.6} />
                </View>
                <Text style={styles.doneTitle}>Demande enregistrée</Text>
                <Text style={styles.doneSub}>
                  Votre dépôt de{" "}
                  <Text style={{ fontWeight: "500", color: COLORS.ink }}>
                    {localFormatted}
                  </Text>{" "}
                   sera crédité sur votre solde dès validation par l'administrateur.
                </Text>
                <View style={styles.doneBtns}>
                  <Pressable
                    onPress={() => {
                      closeManualSheet();
                      router.push("/parametres/transactions");
                    }}
                    style={styles.grayBtn}
                  >
                    <Text style={styles.grayBtnText}>Historique</Text>
                  </Pressable>
                  <Pressable
                    onPress={closeManualSheet}
                    style={styles.redBtn}
                  >
                    <Text style={styles.redBtnText}>Fermer</Text>
                  </Pressable>
                </View>
              </View>
            ) : manualSheetMethod === "gift_card" ? (
              <View style={{ marginTop: 12 }}>
                <View style={styles.sheetHintBox}>
                  <Text style={styles.sheetHintText}>
                    Cette liste indique des formats de code, pas une garantie d’acceptation ni un partenariat. Confirmez auprès du support que votre carte est acceptée avant achat ou envoi. Votre demande sera vérifiée avant crédit.
                  </Text>
                </View>

                <Text style={[styles.fieldCaps, { marginTop: 12, marginBottom: 6 }]}>
                  TYPE DE CARTE 
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 6, paddingBottom: 4 }}
                >
                  {GIFT_CARDS.map((c) => {
                    const isSel = selectedGiftCardId === c.id;
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => {
                          setSelectedGiftCardId(c.id);
                          if (sheetError) setSheetError(null);
                        }}
                        style={[
                          {
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            borderRadius: 10,
                            borderWidth: 1.5,
                            borderColor: isSel ? COLORS.betclicRed : COLORS.edge,
                            backgroundColor: isSel ? "rgba(230,0,20,0.08)" : COLORS.elev,
                          },
                        ]}
                      >
                        <GiftCardMark id={c.id} style={{ marginBottom: 3 }} />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: "700",
                            color: isSel ? COLORS.ink : COLORS.mist,
                          }}
                        >
                          {c.shortLabel}
                        </Text>
                        <Text style={{ fontSize: 9, color: COLORS.dim, marginTop: 1 }}>
                          {c.expectedDigits ? `${c.expectedDigits} ch.` : c.hint}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>

                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginTop: 10,
                  }}
                >
                  <Text style={styles.fieldCaps}>
                    CODE {giftCardDef.label.toUpperCase()}
                  </Text>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "700",
                      color:
                        giftCardCode.length === 0
                          ? COLORS.dim
                          : giftValidation.valid
                          ? COLORS.win
                          : COLORS.betclicRed,
                    }}
                  >
                    {giftValidation.currentLength}/
                    {giftCardDef.minDigits && giftCardDef.maxDigits
                      ? `${giftCardDef.minDigits}-${giftCardDef.maxDigits}`
                      : giftCardDef.expectedDigits}
                  </Text>
                </View>

                <TextInput
                  value={giftCardCode}
                  onChangeText={(v) => {
                    setGiftCardCode(v.toUpperCase());
                    if (sheetError) setSheetError(null);
                  }}
                  autoFocus
                  autoCapitalize="characters"
                  placeholder={`Ex : ${giftCardDef.placeholder}`}
                  placeholderTextColor={COLORS.dim}
                  style={[
                    styles.refInput,
                    {
                      letterSpacing: 1.2,
                      borderColor:
                        giftCardCode.length === 0
                          ? COLORS.edge
                          : giftValidation.valid
                          ? COLORS.win
                          : COLORS.betclicRed,
                      backgroundColor:
                        giftCardCode.length === 0
                          ? COLORS.white
                          : giftValidation.valid
                          ? "rgba(34,197,94,0.06)"
                          : "rgba(230,0,20,0.06)",
                    },
                  ]}
                />

                {giftCardCode.length > 0 && !giftValidation.valid ? (
                  <Text style={{ fontSize: 10, color: COLORS.betclicRed, marginTop: 4, fontWeight: "500" }}>
                    {giftValidation.error}
                  </Text>
                ) : null}

                {sheetError ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{sheetError}</Text>
                  </View>
                ) : null}

                <Pressable
                  disabled={loading || !giftValidation.valid}
                  onPress={() => void submitManualInSheet()}
                  style={[
                    styles.submitBtn,
                    !loading && giftValidation.valid
                      ? styles.submitBtnReady
                      : styles.submitBtnDisabled,
                  ]}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <>
                      <Lock
                        size={14}
                        color={giftValidation.valid ? "#ffffff" : COLORS.dim}
                        strokeWidth={2.3}
                      />
                      <Text
                        style={[
                          styles.submitBtnText,
                          !giftValidation.valid && { color: COLORS.dim },
                        ]}
                      >
                        Valider mon dépôt · {localFormatted}
                      </Text>
                    </>
                  )}
                </Pressable>
              </View>
            ) : (
              <View style={{ marginTop: 12 }}>
                <View style={styles.sheetHintBox}><Text style={styles.sheetHintText}>{manualSheetMethod === "mobile_money" ? "1. Envoyez le montant au numéro communiqué. 2. Indiquez la référence du transfert. Votre demande sera vérifiée avant crédit." : "Demandez les coordonnées bancaires au support, effectuez votre virement puis indiquez sa référence. Le crédit intervient après réception et vérification."}</Text></View>
                {manualSheetMethod === "mobile_money" && manualAccount?.number ? <View style={{ marginTop: 12, padding: 12, borderWidth: 1, borderColor: COLORS.edge, borderRadius: 12 }}><Text style={styles.sheetHintText}>Numéro à payer · {manualAccount.label}</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 }}><Text selectable style={{ flex: 1, fontWeight: "700", color: COLORS.ink }}>{manualAccount.number}</Text><Pressable accessibilityRole="button" onPress={() => { void Clipboard.setStringAsync(manualAccount.number).then(() => setNumberCopied(true)).catch(() => setSheetError("Copie impossible : sélectionnez le numéro.")); }} style={{ flexDirection: "row", gap: 4, padding: 8, borderRadius: 8, backgroundColor: COLORS.elev }}><Copy size={14} color={COLORS.ink} /><Text>{numberCopied ? "Copié" : "Copier"}</Text></Pressable></View></View> : manualSheetMethod === "mobile_money" ? <Text style={[styles.sheetHintText, { marginTop: 10 }]}>Coordonnées indisponibles ici : contactez le support avant d’effectuer un transfert.</Text> : null}

                <Text style={[styles.fieldCaps, { marginTop: 12 }]}>
                  {manualSheetMethod === "mobile_money"
                    ? "NUMÉRO OU RÉF. MOBILE MONEY"
                    : "RÉFÉRENCE VIREMENT BANCAIRE"}
                </Text>
                <TextInput
                  value={reference}
                  onChangeText={(v) => {
                    setReference(v);
                    if (sheetError) setSheetError(null);
                  }}
                  autoFocus
                  placeholder={
                    manualSheetMethod === "mobile_money"
                      ? `Ex. ${
                          countryConfig.mobileMoneyHint || "Mobile Money"
                        } / ID TXN`
                      : "Ex. Réf. virement bancaire"
                  }
                  placeholderTextColor={COLORS.dim}
                  style={styles.refInput}
                />

                {sheetError ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{sheetError}</Text>
                  </View>
                ) : null}

                <Pressable
                  disabled={loading || reference.trim().length < 4}
                  onPress={() => void submitManualInSheet()}
                  style={[
                    styles.submitBtn,
                    !loading && reference.trim().length >= 4
                      ? styles.submitBtnReady
                      : styles.submitBtnDisabled,
                  ]}
                >
                  {loading ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <>
                      <Lock
                        size={14}
                        color={
                          reference.trim().length >= 4 ? "#ffffff" : COLORS.dim
                        }
                        strokeWidth={2.3}
                      />
                      <Text
                        style={[
                          styles.submitBtnText,
                          reference.trim().length < 4 && { color: COLORS.dim },
                        ]}
                      >
                        Confirmer {localFormatted}
                      </Text>
                    </>
                  )}
                </Pressable>
              </View>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <CryptoPaymentSheet
        visible={cryptoSheetOpen}
        amountUsdt={cryptoSheetAmountUsdt}
        amountLabel={localFormatted}
        onClose={() => setCryptoSheetOpen(false)}
        onCredited={() => {
          bumpBets();
          void api
            .wallet({ forceRefresh: true })
            .then((w) => {
              if (typeof w.balance === "number") setBalance(w.balance);
            })
            .catch(() => undefined);
        }}
      />

      <SmsPaymentSheet
        visible={smsSheetOpen}
        amountLocal={localAmount}
        currency={currency}
        accounts={smsSheetAccounts}
        windowMinutes={smsConfig?.windowMinutes ?? 30}
        onClose={() => { setSmsSheetOpen(false); void loadSmsConfig(); }}
        onCredited={() => {
          bumpBets();
          void api
            .wallet({ forceRefresh: true })
            .then((w) => {
              if (typeof w.balance === "number") setBalance(w.balance);
            })
            .catch(() => undefined);
        }}
      />
    </>
  );
}

function validLocalLabel(
  localAmount: number,
  currency: Parameters<typeof formatLocalAmount>[1]
): string {
  return localAmount > 0 ? formatLocalAmount(localAmount, currency) : "";
}

const styles = StyleSheet.create({
  bonusNote: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(245,158,11,0.25)",
    backgroundColor: "rgba(245,158,11,0.08)",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  bonusNoteText: { fontSize: 10, lineHeight: 15, color: "#92400e" },
  page: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  content: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 32 },
  eyebrowRed: { color: "#b81d2b", fontWeight: "700", fontSize: 9, letterSpacing: 1.5 },
  pageTitle: { color: "#151b2b", fontWeight: "700", fontSize: 20, letterSpacing: -0.4 },
  eyebrow: { color: "#a0a6b1", fontWeight: "700", fontSize: 10, letterSpacing: 1.4 },
  sectionTitle: { color: "#151b2b", fontWeight: "700", fontSize: 15, marginTop: 5 },
  sectionSub: { color: "#88909d", fontSize: 11, lineHeight: 16, marginTop: 4 },
  sectionHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  currencyBadge: { overflow: "hidden", backgroundColor: "#f3f4f6", color: "#525b6a", borderRadius: 15, paddingHorizontal: 12, paddingVertical: 6, fontSize: 11, fontWeight: "700" },
  stepsRow: { flexDirection: "row", alignItems: "center", gap: 7, marginVertical: 18 },
  stepItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  stepCircle: { overflow: "hidden", textAlign: "center", textAlignVertical: "center", width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: "#dce0e6", backgroundColor: "#ffffff", color: "#6b7280", fontSize: 10, fontWeight: "700" },
  stepCircleActive: { borderColor: "#d7192d", backgroundColor: "#d7192d", color: "#ffffff" },
  stepCircleDone: { borderColor: "#343a46", backgroundColor: "#343a46", color: "#ffffff" },
  wizardButtons: { flexDirection: "row", gap: 8, marginTop: 18 },
  wizardBack: { height: 48, borderRadius: 12, borderWidth: 1, borderColor: "#e4e7ec", paddingHorizontal: 18, alignItems: "center", justifyContent: "center" },
  wizardBackText: { color: "#525b6a", fontSize: 13, fontWeight: "700" },
  wizardNext: { flex: 1, marginTop: 0 },
  stepActiveText: { color: "#d7192d", fontSize: 10, fontWeight: "700" },
  stepText: { color: "#7e8794", fontSize: 10, fontWeight: "600" },
  stepLine: { flex: 1, height: 1, backgroundColor: "#e3e6eb" },
  methodIcon: { minWidth: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 12, borderWidth: 1, borderColor: "#eff0f2", backgroundColor: "#ffffff", paddingHorizontal: 3 },
  summaryTotal: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderTopWidth: 1, borderTopColor: "#eef0f3", marginTop: 14, paddingTop: 14, gap: 8 },
  summaryTotalLabel: { color: "#485161", fontSize: 11, fontWeight: "600", flexShrink: 1 },
  summaryTotalValue: { color: "#151b2b", fontSize: 16, fontWeight: "700" },
  disclaimer: { marginTop: 8, color: "#89919e", fontSize: 10, lineHeight: 15 },
  secureRow: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6, marginTop: 12 },
  secureText: { color: "#89919e", fontSize: 10 },
  guestWrap: {
    paddingHorizontal: 8,
    paddingTop: 16,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  roundBackBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: COLORS.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
  },
  historyPill: {
    height: 30,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  historyPillText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.ink,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#e8eaf0",
    backgroundColor: "#ffffff",
    padding: 16,
  },
  fieldCaps: {
    fontSize: 9.5,
    fontWeight: "500",
    letterSpacing: 0.5,
    color: COLORS.mist,
  },
  amountInputWrap: {
    marginTop: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "rgba(241,243,245,0.65)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  amountHint: { marginTop: 8, fontSize: 10, color: COLORS.mist },
  radio: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: COLORS.dim, alignItems: "center", justifyContent: "center" },
  radioSelected: { borderColor: COLORS.betclicRed, backgroundColor: COLORS.betclicRed },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.betclicRed },
  summary: { marginTop: 12, gap: 5 },
  summaryLine: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  summaryLabel: { fontSize: 10.5, color: COLORS.mist },
  summaryValue: { fontSize: 10.5, color: COLORS.ink },
  amountInput: {
    flex: 1,
    textAlign: "left",
    fontSize: 26,
    fontWeight: "700",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
    paddingVertical: 0,
  },
  euroSymbol: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.dim,
  },
  quickGrid: {
    marginTop: 8,
    flexDirection: "row",
    gap: 6,
  },
  quickChip: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    backgroundColor: "#f6f7f9",
    alignItems: "center",
    justifyContent: "center",
  },
  quickChipActive: { backgroundColor: "#fff1f2", borderWidth: 1, borderColor: "#dc1f33" },
  quickChipText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  methodsGrid: {
    marginTop: 8,
    gap: 6,
  },
  methodCell: {
    width: "100%",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#ebedf1",
    backgroundColor: "#ffffff",
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  methodCellSelected: {
    borderColor: COLORS.betclicRed,
    backgroundColor: "rgba(225,0,20,0.08)",
  },
  methodLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
  },
  methodSub: {
    fontSize: 10,
    lineHeight: 15,
    marginTop: 3,
    color: COLORS.dim,
  },
  refInput: {
    marginTop: 6,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "rgba(241,243,245,0.65)",
    paddingHorizontal: 12,
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.ink,
  },
  errorBox: {
    marginTop: 8,
    borderRadius: 8,
    backgroundColor: "rgba(225,0,20,0.10)",
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  errorText: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.betclicRed,
  },
  submitBtn: {
    marginTop: 12,
    height: 48,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  submitBtnReady: {
    backgroundColor: COLORS.betclicRed,
  },
  submitBtnDisabled: {
    backgroundColor: COLORS.elev,
  },
  submitBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#ffffff",
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(9, 13, 22, 0.54)",
  },
  sheetCard: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 24,
  },
  sheetGrabber: {
    alignSelf: "center",
    width: 38,
    height: 4,
    borderRadius: 999,
    backgroundColor: "#d1d5db",
    marginBottom: 10,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  sheetTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.ink,
  },
  sheetSub: {
    marginTop: 2,
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.mist,
  },
  sheetCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetHintBox: {
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  sheetHintText: {
    fontSize: 10.5,
    lineHeight: 16,
    color: COLORS.mist,
  },
  doneWrap: {
    marginTop: 14,
    alignItems: "center",
  },
  doneCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(21,128,61,0.15)",
    alignItems: "center",
    justifyContent: "center",
  },
  doneTitle: {
    marginTop: 10,
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.ink,
  },
  doneSub: {
    marginTop: 4,
    fontSize: 10.5,
    lineHeight: 17,
    color: COLORS.mist,
    textAlign: "center",
  },
  doneBtns: {
    marginTop: 14,
    flexDirection: "row",
    gap: 8,
  },
  grayBtn: {
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  grayBtnText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  redBtn: {
    borderRadius: 10,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  redBtnText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: "#ffffff",
  },
  guestTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
    textAlign: "center",
    marginBottom: 12,
  },
});
