import {
  AMOUNT_UNITS,
  creditResult,
  extractPhone,
  looksLikeCredit,
  normalizeText,
  parseAmountToken,
  readableText,
  titleCase,
  type ParsedSms,
  type SmsOperatorParser,
} from "./shared";

/**
 * Moov Money (Bénin) — format type (celui des SMS réels) :
 *   « Vous avez reçu 19 750 FCFA le 2026-11-27 15:43:14 de FABRIZZIA
 *     MAHOUWENAN ATONDE +22892361329. Motif : "" Solde : 22,781 FCFA.
 *     Ref : 032549536824. Merci d'utiliser Moov Money. »
 *
 * Attention : le solde (« 22,781 FCFA ») ne doit jamais être confondu avec
 * le montant reçu — le montant est capturé juste après « reçu ».
 */
const RECEIVED_AMOUNT = new RegExp(
  // « reçu 19 750 FCFA », « reçu un dépôt de 2 000 FCFA », « reçu un versement de … »
  `(?:recu|received|reception de)\\s+(?:(?:un|une)\\s+(?:transfert|montant|depot|versement|rechargement|paiement)\\s+(?:de\\s+)?)?([0-9][0-9\\s.,]{0,14})\\s*${AMOUNT_UNITS}`,
  "i"
);

/**
 * Gabarit de secours : premier montant suivi d'une devise après le mot « reçu ».
 * Couvre les formulations que l'opérateur change sans prévenir ; une date
 * (« 2026-11-27 ») ne peut pas être prise pour un montant, la devise devant
 * suivre immédiatement le nombre.
 */
const RECEIVED_AMOUNT_LOOSE = new RegExp(
  `(?:recu|received)\\s+[^0-9]{0,40}?([0-9][0-9\\s.,]{0,14})\\s*${AMOUNT_UNITS}`,
  "i"
);
const TXN_REF =
  /(?:ref(?:erence)?|transaction(?:\s*(?:id|no|n[o°]?))?|id\s*transaction|code)\s*[:#-]\s*([a-z0-9][a-z0-9\-./]{3,39})/i;
const NAME_THEN_PHONE =
  /(?:de|depuis|from)\s+([a-z][^.;]{2,60}?)\s*(\+?\d[\d\s]{7,17})/i;
const NAME_ONLY = /(?:de|depuis|from)\s+([a-z][^.;]{2,60})/i;

export const moovParser: SmsOperatorParser = {
  operator: "moov",
  label: "Moov Money",
  defaultSenders: ["Moov Money", "MoovMoney", "Moov"],
  parse(body: string, sender = ""): ParsedSms | null {
    const normalized = normalizeText(body);
    const senderText = normalizeText(sender);
    if (!looksLikeCredit(normalized)) return null;
    if (!normalized.includes("moov") && !normalized.includes("flooz") && !senderText.includes("moov")) return null;

    const amountMatch = normalized.match(RECEIVED_AMOUNT) ?? normalized.match(RECEIVED_AMOUNT_LOOSE);
    const amount = amountMatch ? parseAmountToken(amountMatch[1]) : null;

    const readable = readableText(body);
    const refMatch = normalizeText(readable).match(TXN_REF);
    const withPhone = normalized.match(NAME_THEN_PHONE);
    const nameOnly = normalized.match(NAME_ONLY);

    return creditResult("moov", {
      amount,
      txnRef: refMatch?.[1] ?? null,
      // Nom capturé sur le texte normalisé (minuscules) : remis en casse lisible.
      senderName: titleCase(withPhone?.[1] ?? nameOnly?.[1]),
      senderPhone: withPhone?.[2]?.replace(/\s+/g, "") ?? extractPhone(readable),
      pattern: "moov:credit",
    });
  },
};
