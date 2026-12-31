export type DepositMethod = "mobile_money" | "sms" | "sepa" | "gift_card" | "stripe" | "paypal" | "crypto";
export type SmsOperator = "mtn" | "moov" | "celtiis";
export type DepositAccount = { country: string; label: string; number: string };
export type DepositOption = {
  key: string;
  method: DepositMethod;
  label: string;
  description: string;
  brand?: string;
  smsOperator?: SmsOperator;
  account?: DepositAccount;
};

type OptionsInput = {
  countryCode?: string | null;
  manualMethods: { mobile_money: boolean; sepa: boolean; gift_card: boolean; sms?: boolean } | null;
  providers: Array<{ id: string; enabled: boolean }>;
  mobileMoneyAccounts: DepositAccount[];
  smsEnabled: boolean;
  cryptoEnabled?: boolean;
  smsAccounts: Array<{ operator: SmsOperator; label: string; number: string }>;
};

/** Ne présente que les méthodes activées et ne crée aucun moyen de paiement. */
export function buildDepositOptions(input: OptionsInput): DepositOption[] {
  const result: DepositOption[] = [];
  const country = (input.countryCode ?? "").toUpperCase();
  if (input.manualMethods?.sms && input.smsEnabled && country === "BJ") {
    for (const account of input.smsAccounts) {
      if (!account.number.trim()) continue;
      const brand = account.operator === "mtn" ? "mtn_momo" : account.operator === "moov" ? "moov_money" : "celtiis";
      result.push({ key: `sms:${account.operator}`, method: "sms", smsOperator: account.operator, brand,
        label: account.label || ({ mtn: "MTN MoMo", moov: "Moov Money", celtiis: "Celtiis" } as const)[account.operator],
        description: "Transfert Mobile Money · vérification par SMS" });
    }
  }
  if (input.manualMethods?.mobile_money) {
    const accounts = input.mobileMoneyAccounts.filter((a) =>
      a.country.toUpperCase() === country && Boolean(a.number.trim()),
    );
    if (accounts.length) {
      for (const [index, account] of accounts.entries()) {
        result.push({ key: `manual:${index}`, method: "mobile_money", label: account.label || "Mobile Money",
          description: "Transfert manuel · vérification par l’équipe", account });
      }
    } else {
      result.push({ key: "manual", method: "mobile_money", label: "Mobile Money",
        description: "Transfert manuel · coordonnées auprès du support" });
    }
  }
  if (input.providers.some((p) => p.id === "stripe" && p.enabled)) {
    result.push({ key: "stripe", method: "stripe", label: "Carte bancaire", description: "Paiement chez le prestataire" });
  }
  if (input.providers.some((p) => p.id === "paypal" && p.enabled)) {
    result.push({ key: "paypal", method: "paypal", label: "PayPal", description: "Continuer avec PayPal" });
  }
  if (input.manualMethods?.sepa) {
    result.push({ key: "sepa", method: "sepa", label: "Virement bancaire", description: "Vérification après réception" });
  }
  if (input.cryptoEnabled) {
    result.push({ key: "crypto", method: "crypto", label: "USDT (TRON)", brand: "usdt",
      description: "Transfert TRC20 · vérification on-chain du TXID" });
  }
  if (input.manualMethods?.gift_card) {
    result.push({ key: "gift_card", method: "gift_card", label: "Carte cadeau ou ticket", description: "Vérification manuelle · types à confirmer" });
  }
  return result;
}

/** Libellés des états réellement renvoyés par le service SMS. */
export function smsPaymentStatusLabel(status: string): string {
  switch (status) {
    case "awaiting_transfer": return "En attente de votre transfert";
    case "submitted": return "Vérification en cours";
    case "credited": return "Crédité";
    case "rejected": return "Refusé";
    case "expired": return "Expiré";
    default: return "Statut indisponible";
  }
}

/** Une demande créée ou reprise fait foi, jamais la configuration courante. */
export function smsDestination(
  selected: { operator: string } | null,
  accounts: Array<{ operator: string; label: string }>,
  payment: { operator: string; payToNumber: string } | null,
) {
  const operator = payment?.operator ?? selected?.operator ?? "";
  return {
    operator,
    label: accounts.find((account) => account.operator === operator)?.label || operator.toUpperCase(),
    number: payment?.payToNumber ?? "",
    reusedDifferentOperator: Boolean(payment && selected && payment.operator !== selected.operator),
  };
}

/** Libellés des états réellement renvoyés par le service de dépôt USDT. */
export function cryptoPaymentStatusLabel(status: string): string {
  switch (status) {
    case "awaiting_transfer": return "En attente de votre transfert";
    case "verifying": return "Vérification en cours";
    case "detected": return "Transaction détectée — confirmations en cours";
    case "credited": return "Crédité";
    case "invalid": return "Transaction invalide";
    case "already_used": return "Transaction déjà utilisée";
    case "expired": return "Expiré ou introuvable";
    case "failed": return "Échec définitif";
    default: return "Statut indisponible";
  }
}
