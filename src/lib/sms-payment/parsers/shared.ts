import type { SmsPaymentOperator } from "@/db/schema";

/**
 * Résultat d'analyse d'un SMS de confirmation Mobile Money.
 * Tous les champs sont facultatifs : un SMS inconnu est stocké quand même,
 * l'administrateur le validera à la main.
 */
export interface ParsedSms {
  /** `incoming_credit` = de l'argent a été reçu ; `unknown` = autre SMS. */
  kind: "incoming_credit" | "unknown";
  operator: SmsPaymentOperator | null;
  /** Montant reçu, en devise locale entière (FCFA). */
  amount: number | null;
  /** ID / référence de transaction annoncée par l'opérateur. */
  txnRef: string | null;
  senderName: string | null;
  senderPhone: string | null;
  /** Nom du motif de routage qui a reconnu le SMS (utile au diagnostic). */
  pattern?: string;
}

/** Contrat d'un analyseur d'opérateur : un fichier par opérateur. */
export interface SmsOperatorParser {
  operator: SmsPaymentOperator;
  label: string;
  /** Expéditeurs SMS habituels (pré-remplissage du réglage admin). */
  defaultSenders: string[];
  /** `sender` est fourni par le canal (expéditeur réel) pour lever toute ambiguïté. */
  parse(body: string, sender?: string): ParsedSms | null;
}

/** Minuscules, accents supprimés, espaces (dont insécables) compactés. */
export function normalizeText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u00a0\u202f\u2007]/g, " ")
    .replace(/[«»"“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Version lisible (accents conservés) pour extraire un nom d'expéditeur. */
export function readableText(raw: string): string {
  return raw
    .replace(/[\u00a0\u202f\u2007]/g, " ")
    .replace(/[«»"“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Convertit un montant écrit à la française en entier.
 * « 19 750 », « 19.750 », « 19,750 », « 19750 » → 19750.
 * Les devises XOF/XAF n'ayant pas de décimales, toute ponctuation de milliers
 * est retirée.
 */
export function parseAmountToken(token: string): number | null {
  const digits = token.replace(/[^\d]/g, "");
  // Un montant d'un seul chiffre est valide (« Vous avez reçu 1 FCFA… »).
  if (digits.length < 1 || digits.length > 9) return null;
  const value = Number(digits);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Normalise une référence de transaction : majuscules, sans espaces ni « # ». */
export function normalizeTxnRef(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\s+/g, "")
    .replace(/^#+/, "")
    .replace(/[.,;:]+$/, "")
    .toUpperCase();
  if (cleaned.length < 4 || cleaned.length > 40) return null;
  if (!/[0-9]/.test(cleaned)) return null;
  return cleaned;
}

/** Le mot-clé annonce un crédit (argent reçu). */
export const CREDIT_HINTS = [
  "vous avez recu",
  "vous venez de recevoir",
  "avez recu un transfert",
  "received",
  "a recu",
  "transfert recu",
  "reception de",
];

export function looksLikeCredit(normalized: string): boolean {
  return CREDIT_HINTS.some((hint) => normalized.includes(hint));
}

export const AMOUNT_UNITS = "(?:fcfa|cfa|xof|francs?|f)";

/** Extrait le premier numéro de téléphone plausible (hors date ISO). */
export function extractPhone(text: string): string | null {
  const withoutDates = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(/\d{2}:\d{2}(?::\d{2})?/g, " ");
  const match = withoutDates.match(/(?:\+?\d{8,15})/);
  if (!match) return null;
  const digits = match[0].replace(/[^\d+]/g, "");
  return digits.length >= 8 ? digits : null;
}

/** Nettoie un nom d'expéditeur capturé (retire les séparateurs de fin). */
export function cleanName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/^[\s\-:.]+/, "")
    .replace(/[\s\-:.,;]+$/, "")
    .trim();
  if (cleaned.length < 2) return null;
  return cleaned.slice(0, 80);
}

/** Remet une majuscule par mot (les noms capturés sur texte normalisé). */
export function titleCase(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw
    .split(" ")
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}

/** Construit un `ParsedSms` de type crédit à partir des champs trouvés. */
export function creditResult(
  operator: SmsPaymentOperator,
  fields: {
    amount: number | null;
    txnRef: string | null;
    senderName: string | null;
    senderPhone: string | null;
    pattern: string;
  }
): ParsedSms {
  return {
    kind: "incoming_credit",
    operator,
    amount: fields.amount,
    txnRef: normalizeTxnRef(fields.txnRef),
    senderName: cleanName(fields.senderName),
    senderPhone: fields.senderPhone,
    pattern: fields.pattern,
  };
}
