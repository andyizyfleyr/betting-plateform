import {
  AMOUNT_UNITS,
  creditResult,
  extractPhone,
  looksLikeCredit,
  normalizeText,
  parseAmountToken,
  readableText,
  type ParsedSms,
  type SmsOperatorParser,
} from "./shared";

/**
 * MTN Mobile Money (Bénin) — format type :
 *   « Vous avez recu 5 000 FCFA de KOFFI Jean 22997000000.
 *     Transaction ID: MP26112712345. Nouveau solde: 15 000 FCFA. »
 *
 * Le montant n'est **jamais** pris dans une ligne « solde » : il doit suivre
 * un verbe de réception. Pour adapter l'opérateur, il suffit de compléter
 * `CREDIT_HINTS` (shared.ts) ou les expressions ci-dessous.
 */
const SENDER = "(?:de la part de|de|from|depuis)\\s+";
const RECEIVED_AMOUNT = new RegExp(
  `(?:recu|received|recevoir|transfert de)\\s+(?:un (?:transfert|montant) de\\s+)?([0-9][0-9\\s.,]{0,14})\\s*${AMOUNT_UNITS}`,
  "i"
);
const TXN_REF =
  /(?:transaction\s*(?:id|no|n[o°]?)|id\s*(?:de\s*)?transaction|reference|ref|txn(?:\s*id)?|code\s*de\s*transaction)\s*[:#-]\s*([a-z0-9][a-z0-9\-./]{3,39})/i;
const NAME_THEN_PHONE = new RegExp(
  `${SENDER}([^.;]{2,60}?)\\s*(\\+?\\d[\\d\\s]{7,17})`,
  "i"
);
const NAME_ONLY = new RegExp(`${SENDER}([^.;]{2,60})`, "i");

export const mtnParser: SmsOperatorParser = {
  operator: "mtn",
  label: "MTN Mobile Money",
  defaultSenders: ["MTN MoMo", "MoMo", "MTN"],
  parse(body: string, sender = ""): ParsedSms | null {
    const normalized = normalizeText(body);
    const senderText = normalizeText(sender);
    if (!looksLikeCredit(normalized)) return null;
    if (!normalized.includes("mtn") && !normalized.includes("momo") && !senderText.includes("mtn")) return null;

    const amountMatch = normalized.match(RECEIVED_AMOUNT);
    const amount = amountMatch ? parseAmountToken(amountMatch[1]) : null;

    const readable = readableText(body);
    const refMatch = normalizeText(readable).match(TXN_REF);
    const withPhone = readable.match(NAME_THEN_PHONE);
    const nameOnly = readable.match(NAME_ONLY);

    return creditResult("mtn", {
      amount,
      txnRef: refMatch?.[1] ?? null,
      senderName: withPhone?.[1] ?? nameOnly?.[1] ?? null,
      senderPhone: withPhone?.[2]?.replace(/\s+/g, "") ?? extractPhone(readable),
      pattern: "mtn:credit",
    });
  },
};
