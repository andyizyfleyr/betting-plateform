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
 * Celtiis Cash (Bénin) — format type :
 *   « Vous avez reçu 10 000 FCFA de DOSSOU Arnaud 01970000000
 *     le 27/11/2026. ID transaction : CL26112712345. Solde : 10 000 FCFA. »
 *
 * L'opérateur est récent : le format peut évoluer. Ce fichier est le seul à
 * modifier en cas de changement ; le SMS brut reste de toute façon enregistré
 * dans `sms_inbox` pour une validation manuelle.
 */
const RECEIVED_AMOUNT = new RegExp(
  `(?:recu|received|reception de)\\s+(?:un (?:transfert|montant) de\\s+)?([0-9][0-9\\s.,]{0,14})\\s*${AMOUNT_UNITS}`,
  "i"
);
const TXN_REF =
  /(?:id\s*(?:de\s*)?transaction|transaction\s*(?:id|no|n[o°]?)|reference|ref|code)\s*[:#-]\s*([a-z0-9][a-z0-9\-./]{3,39})/i;
const NAME_THEN_PHONE =
  /(?:de|depuis|from)\s+([a-z][^.;]{2,60}?)\s*(\+?\d[\d\s]{7,17})/i;
const NAME_ONLY = /(?:de|depuis|from)\s+([a-z][^.;]{2,60})/i;

export const celtiisParser: SmsOperatorParser = {
  operator: "celtiis",
  label: "Celtiis Cash",
  defaultSenders: ["Celtiis Cash", "Celtiis"],
  parse(body: string, sender = ""): ParsedSms | null {
    const normalized = normalizeText(body);
    const senderText = normalizeText(sender);
    if (!looksLikeCredit(normalized)) return null;
    if (!normalized.includes("celtiis") && !senderText.includes("celtiis")) {
      return null;
    }

    const amountMatch = normalized.match(RECEIVED_AMOUNT);
    const amount = amountMatch ? parseAmountToken(amountMatch[1]) : null;

    const readable = readableText(body);
    const refMatch = normalizeText(readable).match(TXN_REF);
    const withPhone = normalized.match(NAME_THEN_PHONE);
    const nameOnly = normalized.match(NAME_ONLY);

    return creditResult("celtiis", {
      amount,
      txnRef: refMatch?.[1] ?? null,
      senderName: titleCase(withPhone?.[1] ?? nameOnly?.[1]),
      senderPhone: withPhone?.[2]?.replace(/\s+/g, "") ?? extractPhone(readable),
      pattern: "celtiis:credit",
    });
  },
};
