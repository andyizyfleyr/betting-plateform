import type { SmsPaymentOperator } from "@/db/schema";
import { mtnParser } from "./mtn";
import { moovParser } from "./moov";
import { celtiisParser } from "./celtiis";
import { normalizeText, type ParsedSms, type SmsOperatorParser } from "./shared";

export type { ParsedSms, SmsOperatorParser };
export { normalizeTxnRef, normalizeText } from "./shared";

/**
 * Analyseurs disponibles, un fichier par opérateur.
 * **Ajouter un opérateur = ajouter un fichier ici.** Aucune autre modification
 * n'est nécessaire côté serveur : l'analyseur est choisi par l'expéditeur
 * configuré dans l'admin, puis par détection dans le corps du SMS.
 */
export const SMS_PARSERS: SmsOperatorParser[] = [moovParser, mtnParser, celtiisParser];

export function parserForOperator(
  operator: SmsPaymentOperator | string
): SmsOperatorParser | undefined {
  return SMS_PARSERS.find((p) => p.operator === operator);
}

/** Un expéditeur est-il dans la liste blanche (comparaison normalisée) ? */
export function isWhitelistedSender(sender: string, whitelist: string[]): boolean {
  const s = normalizeText(sender);
  if (!s) return false;
  return whitelist.some((entry) => {
    const e = normalizeText(entry);
    if (!e) return false;
    return s === e || s.includes(e) || e.includes(s);
  });
}

/**
 * Analyse un SMS entrant.
 *
 * 1. Si l'expéditeur est rattaché à un opérateur (réglage admin), cet analyseur
 *    est essayé en premier — c'est le cas normal et le plus fiable.
 * 2. Sinon, chaque analyseur est essayé dans l'ordre ; le premier qui reconnaît
 *    le format gagne.
 * 3. Si aucun ne reconnaît : `kind = "unknown"`, le SMS est **conservé quand
 *    même** pour la validation manuelle par l'administrateur.
 */
export function parseSms(input: {
  sender: string;
  body: string;
  operatorHint?: SmsPaymentOperator | string | null;
}): ParsedSms {
  const { sender, body } = input;
  const hint = input.operatorHint ?? null;

  const ordered = hint
    ? [...SMS_PARSERS].sort((a, b) =>
        a.operator === hint ? -1 : b.operator === hint ? 1 : 0
      )
    : SMS_PARSERS;

  for (const parser of ordered) {
    try {
      const parsed = parser.parse(body, sender);
      if (parsed && parsed.kind === "incoming_credit") return parsed;
    } catch {
      /* un analyseur fragile ne doit jamais bloquer la réception */
    }
  }

  return {
    kind: "unknown",
    operator: (hint as SmsPaymentOperator | null) ?? null,
    amount: null,
    txnRef: null,
    senderName: null,
    senderPhone: null,
    pattern: undefined,
  };
}
