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

/** Fenêtre maximale acceptée : 30 jours (une demande peut être payée tardivement). */
export const MAX_SMS_WINDOW_MINUTES = 30 * 24 * 60;

/** « 30 min » / « 2 h 30 min » / « 30 jours » — libellés partagés UI + notes. */
export function formatSmsWindow(minutes: number): string {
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
  // Compatibilité : l'ancien formulaire exprimait la fenêtre en minutes et son
  // défaut était 30 min — trop court, le SMS de l'opérateur arrive souvent
  // après. La valeur 30 ne peut plus être saisie (le champ est en jours, ≥ 1),
  // elle ne peut donc venir que d'un réglage hérité : on applique 30 jours.
  const LEGACY_WINDOW_MINUTES = 30;
  const storedWindow =
    Number.isFinite(merged.windowMinutes) && merged.windowMinutes === LEGACY_WINDOW_MINUTES
      ? DEFAULT_SMS_PAYMENT.windowMinutes
      : merged.windowMinutes;
  return {
    ...merged,
    windowMinutes:
      Number.isFinite(storedWindow) && storedWindow >= 5
        ? Math.min(MAX_SMS_WINDOW_MINUTES, Math.round(storedWindow))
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
