import { previousDepositStep, type DepositStep } from "@/lib/deposit-wizard";
import { PaymentMethodMark } from "@/components/payment-method-mark";
import { MobileMoneyBrandStrip } from "@/components/mobile-money-brand-strip";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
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
  ArrowUpRight,
  ChevronRight,
  ShieldCheck,
  Building2,
  Check,
  CreditCard,
  History,
  Smartphone,
  Wallet,
} from "lucide-react-native";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { useApp } from "@/context/app-context";
import { api, ApiHttpError } from "@/lib/api";
import {
  formatLocalAmount,
  formatLocalInputString,
  formatPresetChip,
  localToEur,
  maxSpendableLocalFromEur,
} from "@/lib/countries";
import { getCachedWallet } from "@/lib/entity-cache";
import { eur } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { createIdempotencyKey } from "@/lib/http";
import { useActivePathname, useRouter } from "@/lib/router";
import { COLORS, triggerHaptic } from "@/theme/tokens";
import { PlayerNotice } from "@/components/player-notice";

const METHODS = [
  {
    id: "mobile_money" as const,
    label: "Mobile Money",
    placeholder: "Opérateur + numéro Mobile Money",
    hint: "Opérateur + numéro Mobile Money",
    Icon: Smartphone,
  },
  {
    id: "iban" as const,
    label: "Virement bancaire",
    placeholder: "FR76 3000 6000 0112 3456 7890 189",
    hint: "IBAN / compte bancaire",
    Icon: Building2,
  },
  {
    id: "paypal" as const,
    label: "PayPal",
    placeholder: "votre.email@exemple.fr",
    hint: "Email du compte PayPal",
    Icon: Wallet,
  },
  {
    id: "card" as const,
    label: "Carte",
    placeholder: "Visa / Mastercard •••• 4242",
    hint: "4 derniers chiffres ou réf. carte",
    Icon: CreditCard,
  },
];

export default function WithdrawScreen() {
  const router = useRouter();
  const activePathname = useActivePathname();
  const {
    authReady,
    sessionRestoring,
    balance,
    setBalance,
    toast,
    user,
    bumpBets,
    hapticsEnabled,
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

  const [confirmForfeit, setConfirmForfeit] = useState(false);
  const previousActivePath = useRef(activePathname);
  useEffect(() => {
    if (activePathname === "/parametres/retrait" && previousActivePath.current !== activePathname) {
      setStep(1);
      if (done) { setDone(false); setDestination(""); setError(null); }
    }
    previousActivePath.current = activePathname;
  }, [activePathname, done]);
  useEffect(() => {
    if (activePathname !== "/parametres/retrait" || confirmForfeit || (!loading && (step === 1 || done))) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { if (!loading) { setError(null); setStep(previousDepositStep(step)); } return true; });
    return () => subscription.remove();
  }, [activePathname, step, done, confirmForfeit, loading]);

  const inFlightRef = useRef(false);
  const idempotencySlotRef = useRef<{ key: string; sig: string } | null>(null);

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

  const syncEligibility = useCallback(
    async (force = false) => {
      if (!user && !sessionRestoring) return;
      try {
        const w = await api.wallet({ forceRefresh: force });
        if (typeof w.balance === "number") setBalance(w.balance);
        setEligibility({
          withdrawable: w.summary.withdrawable ?? w.balance,
          bonusLocked: w.summary.bonusLocked ?? 0,
          qualifiedWagered: w.summary.qualifiedWagered ?? 0,
          bonusRemaining: w.summary.bonusRemaining ?? 0,
          wagerRequired: w.summary.wagerRequired ?? 0,
          wagerRemaining: w.summary.wagerRemaining ?? 0,
        });
      } catch {
        /* silencieux */
      }
    },
    [sessionRestoring, setBalance, user],
  );

  useEffect(() => {
    void syncEligibility();
  }, [syncEligibility]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await syncEligibility(true);
    } finally {
      setRefreshing(false);
    }
  }, [syncEligibility]);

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
            Connectez-vous pour retirer vos gains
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
  const belowMin =
    localAmount > 0 && localAmount < currencyConfig.minWithdrawalLocal;

  const validAmount = localAmount >= currencyConfig.minWithdrawalLocal && !overWithdrawable;
  const validDestination = destination.trim().length >= 4 && destination.trim().length <= 120;
  const canSubmit = !loading && validAmount && validDestination;

  const submit = async () => {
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
        key: createIdempotencyKey("wd"),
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
      triggerHaptic("success", hapticsEnabled);
      setDone(true);
      toast({
        kind: "success",
        title: "Demande de retrait enregistrée",
        description: `${eur(amount)} réservés en attente de validation`,
      });
    } catch (err) {
      if (err instanceof ApiHttpError && err.status >= 400 && err.status < 500) {
        idempotencySlotRef.current = null;
      }
      if (
        err instanceof ApiHttpError &&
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

  return <>
    <PullToRefresh refreshing={refreshing} onRefresh={onRefresh}><ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View style={styles.headerRow}><View style={styles.headerLeft}><Pressable accessibilityRole="button" disabled={loading} accessibilityLabel={!done && step > 1 ? "Étape précédente" : "Retour au compte"} onPress={() => { if (!done && step > 1) { setStep(previousDepositStep(step)); setError(null); } else router.back("/parametres"); }} style={styles.roundBackBtn}><ArrowLeft size={17} color={COLORS.ink} /></Pressable><View style={{ flex: 1 }}><Text style={styles.eyebrowRed}>PORTEFEUILLE</Text><Text style={styles.pageTitle}>Retirer mes gains</Text></View></View><Pressable accessibilityRole="button" disabled={loading} onPress={() => router.push("/parametres/transactions")} style={styles.historyPill}><History size={14} color={COLORS.ink} /><Text style={styles.historyPillText}>Historique</Text></Pressable></View>
      <PlayerNotice kind="withdrawal" />
      {!done ? <View accessibilityLabel={`Étape ${step} sur 3`} style={styles.stepsRow}>{(["Montant", "Réception", "Récapitulatif"] as const).map((label, index) => { const number = index + 1; const active = step === number; const completed = step > number; return <React.Fragment key={label}><View style={styles.stepItem}><Text style={[styles.stepCircle, active && styles.stepCircleActive, completed && styles.stepCircleDone]}>{completed ? "✓" : number}</Text><Text style={active ? styles.stepActiveText : styles.stepText}>{label}</Text></View>{index < 2 ? <View style={styles.stepLine} /> : null}</React.Fragment>; })}</View> : null}
      {done ? <View style={[styles.card, { alignItems: "center", marginTop: 14 }]}><View style={styles.doneCircle}><Check size={20} color={COLORS.win} /></View><Text style={styles.doneTitle}>Demande transmise</Text><Text style={styles.doneSub}>Votre demande de {eur(amount)} vers {destination.trim()} est en attente de traitement.</Text><View style={styles.doneBtns}><Pressable onPress={() => router.push("/parametres/transactions")} style={styles.grayBtn}><Text style={styles.grayBtnText}>Historique</Text></Pressable><Pressable onPress={() => router.push("/parametres")} style={styles.redBtn}><Text style={styles.redBtnText}>Compte</Text></Pressable></View></View> : null}
      {!done && step === 1 ? <View style={styles.card}><View style={styles.sectionHeading}><View><Text style={styles.eyebrow}>ÉTAPE 01</Text><Text style={styles.sectionTitle}>Quel montant retirer ?</Text><Text style={styles.sectionSub}>Solde retirable : {balanceHidden ? BALANCE_MASK : eur(withdrawable)}</Text></View><Text style={styles.currencyBadge}>{currency}</Text></View><View style={styles.amountInputWrap}><TextInput accessibilityLabel="Montant du retrait" value={amountText} onChangeText={setAmountText} keyboardType={currencyConfig.decimals === 0 ? "number-pad" : "decimal-pad"} placeholder={String(currencyConfig.defaultWithdrawalLocal)} placeholderTextColor={COLORS.dim} style={styles.amountInput} /><Text style={styles.euroSymbol}>{currencyConfig.symbol}</Text></View><Text style={styles.amountHint}>Minimum {formatLocalAmount(currencyConfig.minWithdrawalLocal, currency)}</Text><View style={styles.quickGrid}>{currencyConfig.withdrawalPresetsLocal.map(q => <Pressable key={q} accessibilityRole="button" accessibilityState={{ selected: localAmount === q }} onPress={() => setAmountText(String(q))} style={[styles.quickChip, localAmount === q && styles.quickChipActive]}><Text numberOfLines={1} style={[styles.quickChipText, localAmount === q && { color: "#c7192c" }]}>{formatPresetChip(q, currency)}</Text></Pressable>)}<Pressable accessibilityRole="button" onPress={() => { const max = maxSpendableLocalFromEur(withdrawable, currency); setAmountText(max > 0 ? formatLocalInputString(max, currency, ".") : "0"); }} style={styles.quickChip}><Text style={[styles.quickChipText, { color: COLORS.betclicRed }]}>MAX</Text></Pressable></View>
      {belowMin ? <Text accessibilityRole="alert" style={styles.inlineWarn}>Minimum de retrait : {formatLocalAmount(currencyConfig.minWithdrawalLocal, currency)}.</Text> : null}{overWithdrawable ? <Text accessibilityRole="alert" style={styles.inlineWarn}>{overBalance ? "Dépasse votre solde disponible." : "Dépasse votre solde retirable."}</Text> : null}{forfeitNeeded ? <View style={styles.warningBox}><Text style={styles.inlineHint}>Un retrait annule le bonus restant{balanceHidden ? "" : ` (${eur(bonusRemaining)})`}. Pour le conserver, misez encore {balanceHidden ? BALANCE_MASK : eur(wagerRemaining)} à cote ≥ 1,30.</Text><View style={styles.bonusTrack}><View style={[styles.bonusFill, { width: `${progressPct}%` }]} /></View></View> : null}<Pressable accessibilityRole="button" disabled={!validAmount} onPress={() => { setError(null); setStep(2); }} style={[styles.submitBtn, validAmount ? styles.submitBtnReady : styles.submitBtnDisabled]}><Text style={[styles.submitBtnText, !validAmount && { color: COLORS.dim }]}>Continuer</Text><ChevronRight size={16} color={validAmount ? "#ffffff" : COLORS.dim} /></Pressable></View> : null}
      {!done && step === 2 ? <View style={styles.card}><Text style={styles.eyebrow}>ÉTAPE 02</Text><Text style={styles.sectionTitle}>Choisir la réception</Text><Text style={styles.sectionSub}>Indiquez vos coordonnées de réception</Text><View style={styles.methodsGrid} accessibilityRole="radiogroup">{METHODS.map(m => { const active = method === m.id; return <Pressable key={m.id} accessibilityRole="radio" accessibilityState={{ selected: active }} onPress={() => { if (m.id !== method) setDestination(""); setMethod(m.id); setError(null); }} style={[styles.methodCell, active && styles.methodCellSelected]}><PaymentMethodMark method={m.id} countryCode={countryConfig.code} fallback={<m.Icon size={18} color={COLORS.mist} />} /><Text style={styles.methodLabel}>{m.label}</Text>{active ? <Check size={15} color={COLORS.betclicRed} /> : null}</Pressable>; })}</View>{method === "mobile_money" ? <MobileMoneyBrandStrip countryCode={countryConfig.code} style={{ marginTop: 8 }} /> : null}<Text style={[styles.sectionSub, { marginTop: 16, fontWeight: "600" }]}>{currentMethod.hint}</Text><TextInput accessibilityLabel={currentMethod.hint} maxLength={120} value={destination} onChangeText={setDestination} placeholder={methodPlaceholder} placeholderTextColor={COLORS.dim} style={styles.destInput} /><View style={styles.wizardButtons}><Pressable accessibilityRole="button" onPress={() => setStep(1)} style={styles.wizardBack}><Text style={styles.wizardBackText}>Retour</Text></Pressable><Pressable accessibilityRole="button" disabled={!validDestination || !validAmount} onPress={() => setStep(3)} style={[styles.submitBtn, styles.wizardNext, validDestination && validAmount ? styles.submitBtnReady : styles.submitBtnDisabled]}><Text style={[styles.submitBtnText, !(validDestination && validAmount) && { color: COLORS.dim }]}>Continuer</Text><ChevronRight size={16} color={validDestination && validAmount ? "#fff" : COLORS.dim} /></Pressable></View></View> : null}
      {!done && step === 3 ? <View style={styles.card}><Text style={styles.eyebrow}>RÉCAPITULATIF</Text><Text style={styles.sectionTitle}>Votre retrait</Text><View style={styles.summary}><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Montant demandé</Text><Text style={styles.summaryValue}>{formatLocalAmount(localAmount, currency)}</Text></View><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Réception</Text><Text style={styles.summaryValue}>{currentMethod.label}</Text></View><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Coordonnées</Text><Text style={[styles.summaryValue, { flexShrink: 1, textAlign: "right" }]}>{destination.trim()}</Text></View><View style={styles.summaryLine}><Text style={styles.summaryLabel}>Frais et montant reçu</Text><Text style={styles.summaryLabel}>À confirmer</Text></View></View><Text style={styles.sectionSub}>Votre demande sera examinée avant son traitement.</Text>{forfeitNeeded ? <View style={styles.warningBox}><Text style={styles.inlineHint}>Ce retrait entraîne l’annulation du bonus restant. Une confirmation vous sera demandée.</Text></View> : null}{error ? <View style={styles.errorBox}><Text accessibilityRole="alert" style={styles.errorText}>{error}</Text></View> : null}<Pressable accessibilityRole="button" disabled={!canSubmit} onPress={() => void submit()} style={[styles.submitBtn, canSubmit ? styles.submitBtnReady : styles.submitBtnDisabled]}>{loading ? <ActivityIndicator size="small" color="#fff" /> : <><ArrowUpRight size={16} color={canSubmit ? "#fff" : COLORS.dim} /><Text style={[styles.submitBtnText, !canSubmit && { color: COLORS.dim }]}>Confirmer la demande</Text></>}</Pressable><Pressable accessibilityRole="button" disabled={loading} onPress={() => { setError(null); setStep(2); }} style={[styles.wizardBack, { marginTop: 8 }]}><Text style={styles.wizardBackText}>Retour</Text></Pressable><View style={styles.secureRow}><ShieldCheck size={14} color="#89919e" /><Text style={styles.secureText}>Traitement après vérification</Text></View></View> : null}
    </ScrollView></PullToRefresh>
    <ConfirmDialog visible={confirmForfeit} title="Retirer annule ton bonus" description={balanceHidden ? "Le bonus restant sera annulé et retiré de ton solde." : `Le bonus restant de ${eur(bonusRemaining)} sera annulé et retiré de ton solde.`} note={balanceHidden ? "Ton propre argent reste retirable. Pour garder le bonus, mise encore et annule ce retrait." : `Ton propre argent reste retirable (${eur(withdrawable)}). Pour garder le bonus, mise encore ${eur(wagerRemaining)} à cote ≥ 1,30 et annule ce retrait.`} confirmLabel="Annuler le bonus et retirer" cancelLabel="Garder le bonus" onCancel={() => setConfirmForfeit(false)} onConfirm={() => void send(true)} />
  </>;
}

const styles = StyleSheet.create({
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
  stepCircle: { overflow: "hidden", textAlign: "center", textAlignVertical: "center", width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: "#dce0e6", backgroundColor: "#fff", color: "#6b7280", fontSize: 10, fontWeight: "700" },
  stepCircleActive: { borderColor: "#d7192d", backgroundColor: "#d7192d", color: "#fff" },
  stepCircleDone: { borderColor: "#343a46", backgroundColor: "#343a46", color: "#fff" },
  stepActiveText: { color: "#d7192d", fontSize: 10, fontWeight: "700" }, stepText: { color: "#7e8794", fontSize: 10, fontWeight: "600" }, stepLine: { flex: 1, height: 1, backgroundColor: "#e3e6eb" },
  wizardButtons: { flexDirection: "row", gap: 8, marginTop: 18 }, wizardBack: { height: 48, borderRadius: 12, borderWidth: 1, borderColor: "#e4e7ec", paddingHorizontal: 18, alignItems: "center", justifyContent: "center" }, wizardBackText: { color: "#525b6a", fontSize: 13, fontWeight: "700" }, wizardNext: { flex: 1, marginTop: 0 },
  warningBox: { marginTop: 12, backgroundColor: "#fffbeb", borderRadius: 12, padding: 12 }, secureRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 12 }, secureText: { color: "#89919e", fontSize: 10 },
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
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.ink,
  },
  headerSub: {
    fontSize: 10,
    color: COLORS.dim,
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
  bonusRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  bonusLeft: {
    fontSize: 10,
    color: COLORS.mist,
  },
  bonusRight: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.ink,
    fontVariant: ["tabular-nums"],
  },
  bonusTrack: {
    marginTop: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    overflow: "hidden",
  },
  bonusFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: COLORS.betclicRed,
  },
  fieldCaps: {
    fontSize: 9.5,
    fontWeight: "500",
    letterSpacing: 0.5,
    color: COLORS.mist,
  },
  amountInputWrap: {
    marginTop: 4,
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
  subCard: { borderWidth: 1, borderColor: COLORS.edge, borderRadius: 12, padding: 12, backgroundColor: "#ffffff" },
  summary: { gap: 12, marginTop: 16, marginBottom: 12 },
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
  inlineHint: {
    marginTop: 4,
    fontSize: 10,
    lineHeight: 15,
    color: "#92400e",
  },
  inlineWarn: {
    marginTop: 4,
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.betclicRed,
  },
  methodsGrid: {
    marginTop: 14,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  methodCell: {
    width: "48.8%",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "rgba(241,243,245,0.45)",
    paddingHorizontal: 10,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  methodCellSelected: {
    borderColor: COLORS.betclicRed,
    backgroundColor: "rgba(225,0,20,0.08)",
  },
  methodLabel: {
    flex: 1,
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  destInput: {
    marginTop: 6,
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "rgba(241,243,245,0.65)",
    paddingHorizontal: 12,
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  errorBox: {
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
    marginTop: 16,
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
    borderRadius: 8,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  grayBtnText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  redBtn: {
    borderRadius: 8,
    backgroundColor: COLORS.betclicRed,
    paddingHorizontal: 16,
    paddingVertical: 8,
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
