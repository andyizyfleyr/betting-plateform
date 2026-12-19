import React, { useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  ArrowUpRight,
  CreditCard,
  Gift,
  Smartphone,
  Wallet,
  X,
} from "lucide-react-native";
import { useApp } from "@/context/app-context";
import { PaymentMethodMark } from "@/components/payment-method-mark";
import { MobileMoneyBrandStrip } from "@/components/mobile-money-brand-strip";
import { GiftCardMark } from "@/components/gift-card-mark";
import { api, ApiHttpError, generateIdempotencyKey } from "@/lib/api";
import {
  formatLocalAmount,
  formatPresetChip,
  localToEur,
} from "@/lib/countries";
import { eur, availableBalance } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";
import { openInAppUrl } from "@/lib/external-url";
import { useRouter } from "@/lib/router";
import {
  GIFT_CARDS,
  GiftCardId,
  getGiftCardDef,
  validateGiftCard,
} from "@/lib/gift-cards";
import { COLORS } from "@/theme/tokens";

export function RechargeModal() {
  const router = useRouter();
  const {
    rechargeOpen,
    closeRecharge,
    balance,
    paymentProviders,
    toast,
    countryConfig,
    currency,
    currencyConfig,
  } = useApp();
  const balanceHidden = useBalanceHidden();

  const [prevCur, setPrevCur] = useState(currency);
  const [amount, setAmount] = useState(() =>
    String(currencyConfig.defaultDepositLocal)
  );
  if (prevCur !== currency) {
    setPrevCur(currency);
    setAmount(String(currencyConfig.defaultDepositLocal));
  }
  const [method, setMethod] = useState<
    "stripe" | "paypal" | "mobile_money" | "sepa" | "gift_card"
  >("mobile_money");
  const [reference, setReference] = useState("");
  const [selectedGiftCardId, setSelectedGiftCardId] =
    useState<GiftCardId>("transcash");
  const [giftCardCode, setGiftCardCode] = useState("");
  const giftCardDef = getGiftCardDef(selectedGiftCardId);
  const giftValidation = validateGiftCard(selectedGiftCardId, giftCardCode);
  const [loading, setLoading] = useState(false);

  if (!rechargeOpen) return null;

  const rawLocal = Math.max(0, parseFloat(amount.replace(",", ".")) || 0);
  const localAmount =
    currencyConfig.decimals === 0
      ? Math.round(rawLocal)
      : Math.round(rawLocal * 100) / 100;
  const numAmount = localToEur(localAmount, currency);
  const isManual =
    method === "mobile_money" || method === "sepa" || method === "gift_card";
  const effectiveMinLocal = isManual
    ? currencyConfig.minDepositLocal
    : Math.max(
        currencyConfig.minDepositLocal,
        currencyConfig.decimals === 0
          ? Math.ceil(0.5 * currencyConfig.rateFromEur)
          : Math.ceil(0.5 * currencyConfig.rateFromEur * 100) / 100
      );

  const stripeEnabled = paymentProviders.some(
    (p) => p.id === "stripe" && p.enabled
  );
  const paypalEnabled = paymentProviders.some(
    (p) => p.id === "paypal" && p.enabled
  );

  const handleSubmit = async () => {
    if (localAmount < effectiveMinLocal) {
      toast({
        kind: "error",
        title: `Montant minimum : ${formatLocalAmount(effectiveMinLocal, currency)}`,
      });
      return;
    }
    if (localAmount > currencyConfig.maxDepositLocal) {
      toast({
        kind: "error",
        title: `Montant maximum : ${formatLocalAmount(currencyConfig.maxDepositLocal, currency)}`,
      });
      return;
    }

    setLoading(true);
    try {
      const idem = generateIdempotencyKey("dep");
      if (method === "gift_card") {
        if (!giftValidation.valid) {
          toast({
            kind: "error",
            title: "Code de carte invalide",
            description:
              giftValidation.error ?? "Vérifiez les chiffres de la carte.",
          });
          setLoading(false);
          return;
        }
        await api.payments.manual({
          method: "gift_card",
          cardType: selectedGiftCardId,
          code: giftValidation.cleaned,
          amount: numAmount,
          idempotencyKey: idem,
        });
        toast({
          kind: "success",
          title: "Demande de dépôt transmise",
          description: `Votre code ${giftCardDef.shortLabel} a été envoyé pour vérification.`,
        });
        setGiftCardCode("");
        closeRecharge();
        return;
      }
      if (method === "stripe" || method === "paypal") {
        const res = await api.payments.create(method, numAmount, idem, {
          returnPath: "/parametres/depot",
        });
        if (res.url) {
          closeRecharge();
          openInAppUrl(res.url, {
            title:
              method === "paypal" ? "Paiement PayPal" : "Paiement par carte",
            provider: method,
            providerRef: res.providerRef,
            amountLabel: formatLocalAmount(localAmount, currency),
          });
          return;
        }
      } else {
        if (reference.trim().length < 4) {
          toast({
            kind: "error",
            title: "Référence requise",
            description:
              "Saisissez la référence de votre transfert (4 caractères min.).",
          });
          setLoading(false);
          return;
        }
        await api.payments.manual({
          method,
          reference: reference.trim(),
          amount: numAmount,
          idempotencyKey: idem,
        });
        toast({
          kind: "success",
          title: "Demande de dépôt transmise",
          description: `Votre dépôt de ${eur(numAmount)} sera crédité dès validation.`,
        });
        setReference("");
        closeRecharge();
      }
    } catch (err) {
      toast({
        kind: "error",
        title: "Dépôt indisponible",
        description:
          err instanceof ApiHttpError ? err.message : "Veuillez réessayer.",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={closeRecharge}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={closeRecharge} />
        <View style={styles.sheet}>
          <View style={styles.grabber} />
          <View style={styles.topRow}>
            <View>
              <Text style={styles.title}>Recharger mon compte</Text>
              <Text style={styles.sub}>Solde actuel: {balanceHidden ? BALANCE_MASK : availableBalance(balance)}</Text>
            </View>
            <Pressable onPress={closeRecharge} style={styles.closeBtn}>
              <X size={17} color={COLORS.mist} strokeWidth={2.2} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.body}
          >
            <View style={styles.chipsRow}>
              {currencyConfig.depositPresetsLocal.map((a) => {
                const active = Math.abs(localAmount - a) < 0.01;
                return (
                  <Pressable
                    key={a}
                    onPress={() => setAmount(String(a))}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.chipText,
                        active && styles.chipTextActive,
                      ]}
                    >
                      {formatPresetChip(a, currency)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <TextInput
              value={amount}
              onChangeText={setAmount}
              keyboardType={
                currencyConfig.decimals === 0 ? "number-pad" : "decimal-pad"
              }
              placeholder={`Montant en ${currencyConfig.symbol}`}
              placeholderTextColor={COLORS.dim}
              style={styles.input}
            />

            <View style={styles.methodsGrid}>
              <Pressable
                onPress={() => setMethod("mobile_money")}
                style={[
                  styles.methodBtn,
                  method === "mobile_money" && styles.methodBtnActive,
                ]}
              >
                <PaymentMethodMark
                  method="mobile_money"
                  countryCode={countryConfig.code}
                  max={1}
                  fallback={
                    <Smartphone
                      size={16}
                      color={
                        method === "mobile_money" ? COLORS.betclicRed : COLORS.mist
                      }
                    />
                  }
                />
                <Text style={styles.methodLabel}>Mobile Money</Text>
              </Pressable>

              <Pressable
                onPress={() => setMethod("sepa")}
                style={[
                  styles.methodBtn,
                  method === "sepa" && styles.methodBtnActive,
                ]}
              >
                <PaymentMethodMark
                  method="sepa"
                  countryCode={countryConfig.code}
                  max={1}
                  fallback={
                    <Wallet
                      size={16}
                      color={method === "sepa" ? COLORS.betclicRed : COLORS.mist}
                    />
                  }
                />
                <Text style={styles.methodLabel}>Virement bancaire</Text>
              </Pressable>

              <Pressable
                onPress={() => setMethod("gift_card")}
                style={[
                  styles.methodBtn,
                  method === "gift_card" && styles.methodBtnActive,
                ]}
              >
                <PaymentMethodMark
                  method="gift_card"
                  countryCode={countryConfig.code}
                  max={1}
                  fallback={
                    <Gift
                      size={16}
                      color={
                        method === "gift_card" ? COLORS.betclicRed : COLORS.mist
                      }
                    />
                  }
                />
                <Text style={styles.methodLabel}>Carte cadeau</Text>
              </Pressable>

              {stripeEnabled ? (
                <Pressable
                  onPress={() => setMethod("stripe")}
                  style={[
                    styles.methodBtn,
                    method === "stripe" && styles.methodBtnActive,
                  ]}
                >
                  <PaymentMethodMark
                    method="stripe"
                    countryCode={countryConfig.code}
                    max={2}
                    fallback={
                      <CreditCard
                        size={16}
                        color={
                          method === "stripe" ? COLORS.betclicRed : COLORS.mist
                        }
                      />
                    }
                  />
                  <Text style={styles.methodLabel}>Carte bancaire</Text>
                </Pressable>
              ) : null}

              {paypalEnabled ? (
                <Pressable
                  onPress={() => setMethod("paypal")}
                  style={[
                    styles.methodBtn,
                    method === "paypal" && styles.methodBtnActive,
                  ]}
                >
                  <PaymentMethodMark
                    method="paypal"
                    countryCode={countryConfig.code}
                    max={1}
                    fallback={
                      <CreditCard
                        size={16}
                        color={
                          method === "paypal" ? COLORS.betclicRed : COLORS.mist
                        }
                      />
                    }
                  />
                  <Text style={styles.methodLabel}>PayPal</Text>
                </Pressable>
              ) : null}
            </View>

            {method === "mobile_money" ? (
              <MobileMoneyBrandStrip
                countryCode={countryConfig.code}
                style={{ marginTop: 8 }}
              />
            ) : null}

            {method === "gift_card" ? (
              <View style={{ gap: 8 }}>
                <Text
                  style={{
                    fontSize: 9.5,
                    fontWeight: "600",
                    color: COLORS.mist,
                    textTransform: "uppercase",
                  }}
                >
                  TYPE DE CARTE 
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={{ flexDirection: "row" }}
                >
                  {GIFT_CARDS.map((c) => {
                    const isSel = selectedGiftCardId === c.id;
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => setSelectedGiftCardId(c.id)}
                        style={{
                          marginRight: 6,
                          paddingHorizontal: 9,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: isSel ? COLORS.betclicRed : COLORS.edge,
                          backgroundColor: isSel
                            ? "rgba(230,0,20,0.08)"
                            : COLORS.elev,
                        }}
                      >
                        <GiftCardMark id={c.id} style={{ marginBottom: 3 }} />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: "600",
                            color: isSel ? COLORS.ink : COLORS.mist,
                          }}
                        >
                          {c.shortLabel}
                        </Text>
                        <Text style={{ fontSize: 9, color: COLORS.dim }}>
                          {c.hint}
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
                  }}
                >
                  <Text
                    style={{
                      fontSize: 9.5,
                      fontWeight: "600",
                      color: COLORS.mist,
                      textTransform: "uppercase",
                    }}
                  >
                    CODE {giftCardDef.label.toUpperCase()}
                  </Text>
                  <Text
                    style={{
                      fontSize: 10,
                      fontFamily:
                        Platform.OS === "ios" ? "Courier" : "monospace",
                      fontWeight: "600",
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
                  onChangeText={setGiftCardCode}
                  autoCapitalize="characters"
                  placeholder={`Ex: ${giftCardDef.placeholder}`}
                  placeholderTextColor={COLORS.dim}
                  style={[
                    styles.input,
                    {
                      fontFamily:
                        Platform.OS === "ios" ? "Courier" : "monospace",
                      letterSpacing: 1,
                      borderColor:
                        giftCardCode.length === 0
                          ? COLORS.edge
                          : giftValidation.valid
                            ? COLORS.win
                            : COLORS.betclicRed,
                      backgroundColor:
                        giftCardCode.length === 0
                          ? COLORS.elev
                          : giftValidation.valid
                            ? "rgba(34,197,94,0.06)"
                            : "rgba(230,0,20,0.06)",
                    },
                  ]}
                />

                {giftCardCode.length > 0 && !giftValidation.valid ? (
                  <Text
                    style={{
                      fontSize: 9.5,
                      color: COLORS.betclicRed,
                      fontWeight: "500",
                    }}
                  >
                    ⚠ {giftValidation.error}
                  </Text>
                ) : giftCardCode.length > 0 && giftValidation.valid ? (
                  <Text
                    style={{
                      fontSize: 9.5,
                      color: COLORS.win,
                      fontWeight: "500",
                    }}
                  >
                    ✓ Format valide pour {giftCardDef.shortLabel}
                  </Text>
                ) : null}
              </View>
            ) : method === "mobile_money" || method === "sepa" ? (
              <TextInput
                value={reference}
                onChangeText={setReference}
                placeholder={
                  method === "mobile_money"
                    ? `${countryConfig.mobileMoneyHint || "Mobile Money"} · Réf TXN`
                    : "Référence du virement bancaire"
                }
                placeholderTextColor={COLORS.dim}
                style={styles.input}
              />
            ) : null}

            <Pressable
              disabled={loading}
              onPress={handleSubmit}
              style={[styles.submitBtn, loading && { opacity: 0.65 }]}
            >
              {loading ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Text style={styles.submitText}>
                  Déposer {eur(numAmount)}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                closeRecharge();
                router.push("/parametres/depot");
              }}
              style={styles.fullPageLink}
            >
              <Text style={styles.fullPageText}>
                Ouvrir la page Dépôt complète
              </Text>
              <ArrowUpRight size={14} color={COLORS.mist} strokeWidth={2.2} />
            </Pressable>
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
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 24,
    maxHeight: "88%",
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
  title: {
    fontSize: 12.5,
    fontWeight: "700",
    color: COLORS.ink,
  },
  sub: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.dim,
    marginTop: 1,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    gap: 11,
  },
  chipsRow: {
    flexDirection: "row",
    gap: 6,
  },
  chip: {
    flex: 1,
    height: 36,
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  chipActive: {
    backgroundColor: COLORS.betclicRed,
  },
  chipText: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.ink,
  },
  chipTextActive: {
    color: "#ffffff",
  },
  input: {
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    borderWidth: 1,
    borderColor: COLORS.edge,
    paddingHorizontal: 13,
    fontSize: 11.5,
    fontWeight: "500",
    color: COLORS.ink,
  },
  methodsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  methodBtn: {
    width: "48.5%",
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    borderWidth: 1.5,
    borderColor: "transparent",
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  methodBtnActive: {
    borderColor: COLORS.betclicRed,
    backgroundColor: "rgba(225, 0, 20, 0.06)",
  },
  methodLabel: {
    fontSize: 11,
    fontWeight: "500",
    color: COLORS.ink,
  },
  submitBtn: {
    height: 48,
    borderRadius: 13,
    backgroundColor: COLORS.betclicRed,
    alignItems: "center",
    justifyContent: "center",
  },
  submitText: {
    fontSize: 12,
    fontWeight: "500",
    color: "#ffffff",
  },
  fullPageLink: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 6,
  },
  fullPageText: {
    fontSize: 10.5,
    fontWeight: "500",
    color: COLORS.mist,
  },
});
