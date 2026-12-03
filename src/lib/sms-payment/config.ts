import {
  DEFAULT_SMS_PAYMENT,
  activeSmsPaymentAccounts,
  getAdminSettingSync,
  smsSenderWhitelist,
  type SmsPaymentAccount,
  type SmsPaymentOperator,
  type SmsPaymentSettings,
} from "@/lib/admin-settings";
import { isWhitelistedSender } from "./parsers";

/** Clé du réglage administrable (`admin_settings.setting_key`). */
export const SMS_PAYMENT_SETTING_KEY = "sms_payment" as const;

/**
 * Réglages effectifs, fusionnés avec les valeurs par défaut.
 * Lecture synchrone : ils sont servis par le cache admin (même mécanisme que
 * les autres moyens de paiement), aucun aller-retour SQL supplémentaire.
 */
export function smsPaymentSettings(): SmsPaymentSettings {
  const raw = (getAdminSettingSync(SMS_PAYMENT_SETTING_KEY) ??
    {}) as Partial<SmsPaymentSettings>;
  const merged: SmsPaymentSettings = {
    ...DEFAULT_SMS_PAYMENT,
    ...raw,
    accounts: (Array.isArray(raw.accounts) && raw.accounts.length > 0
      ? raw.accounts
      : DEFAULT_SMS_PAYMENT.accounts) as SmsPaymentAccount[],
    senderWhitelist: Array.isArray(raw.senderWhitelist) ? raw.senderWhitelist : [],
  };
  const byOperator = new Map(merged.accounts.map((a) => [a.operator, a]));
  return {
    ...merged,
    windowMinutes:
      Number.isFinite(merged.windowMinutes) && merged.windowMinutes >= 5
        ? Math.min(120, Math.round(merged.windowMinutes))
        : DEFAULT_SMS_PAYMENT.windowMinutes,
    maxOpenPerUser:
      Number.isFinite(merged.maxOpenPerUser) && merged.maxOpenPerUser > 0
        ? Math.min(10, Math.round(merged.maxOpenPerUser))
        : DEFAULT_SMS_PAYMENT.maxOpenPerUser,
    maxSubmitsPerHour:
      Number.isFinite(merged.maxSubmitsPerHour) && merged.maxSubmitsPerHour > 0
        ? Math.min(30, Math.round(merged.maxSubmitsPerHour))
        : DEFAULT_SMS_PAYMENT.maxSubmitsPerHour,
    accounts: DEFAULT_SMS_PAYMENT.accounts.map((base) => ({
      ...base,
      ...(byOperator.get(base.operator) ?? {}),
      senders: (byOperator.get(base.operator)?.senders ?? base.senders ?? []).filter(Boolean),
    })),
  };
}

/** Comptes utilisables (numéro renseigné). */
export function usableAccounts(): SmsPaymentAccount[] {
  return activeSmsPaymentAccounts(smsPaymentSettings());
}

/** Le moyen de paiement est-il proposable au joueur ? */
export function smsPaymentEnabled(): boolean {
  const s = smsPaymentSettings();
  return s.enabled && activeSmsPaymentAccounts(s).length > 0;
}

/** Le canal téléphone est-il configuré (secret présent) ? */
export function smsGatewayConfigured(): boolean {
  return (process.env.SMS_GATEWAY_SECRET ?? "").trim().length >= 16;
}

/** Compte de destination pour un opérateur (repli : premier compte actif). */
export function accountForOperator(
  operator: SmsPaymentOperator | string | null | undefined
): SmsPaymentAccount | null {
  const accounts = usableAccounts();
  if (accounts.length === 0) return null;
  const found = accounts.find((a) => a.operator === operator);
  return found ?? accounts[0];
}

/** Opérateur associé à un expéditeur SMS (via les listes blanches par compte). */
export function operatorForSender(sender: string): SmsPaymentOperator | null {
  const settings = smsPaymentSettings();
  const account = settings.accounts.find(
    (a) => (a.senders ?? []).length > 0 && isWhitelistedSender(sender, a.senders)
  );
  return account?.operator ?? null;
}

/** L'expéditeur a-t-il le droit d'être traité ? */
export function senderAllowed(sender: string): boolean {
  return isWhitelistedSender(sender, smsSenderWhitelist(smsPaymentSettings()));
}

export interface PublicSmsPaymentConfig {
  enabled: boolean;
  /** Comptes à payer (numéro + USSD) — aucune donnée sensible. */
  accounts: Array<{
    operator: SmsPaymentOperator;
    label: string;
    number: string;
    ussd: string;
  }>;
  windowMinutes: number;
  /** Le canal téléphone est-il armé (secret + appareil vu récemment) ? */
  gatewayConfigured: boolean;
}

/** Configuration publique exposée au joueur (écran de dépôt). */
export function publicSmsPaymentConfig(): PublicSmsPaymentConfig {
  const settings = smsPaymentSettings();
  return {
    enabled: smsPaymentEnabled(),
    accounts: usableAccounts().map((a) => ({
      operator: a.operator,
      label: a.label,
      number: a.number,
      ussd: a.ussd,
    })),
    windowMinutes: settings.windowMinutes,
    gatewayConfigured: smsGatewayConfigured(),
  };
}
