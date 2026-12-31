import type { CryptoPaymentSettings } from "@/lib/admin-settings";
import { USDT_TRC20_CONTRACT_BASE58 } from "./config";
import { TronNetworkError, type ParsedTronTransfer, type TronClient } from "./tron";

/**
 * TransactionVerificationService : transforme un transfert TRON brut en
 * décision métier explicite, sans jamais faire confiance au joueur :
 *
 * - le TXID doit exister sur TRON (mainnet) et avoir réussi on-chain ;
 * - le contrat appelé doit être l'USDT TRC20 officiel (mauvais token rejeté) ;
 * - le destinataire doit être l'adresse de réception du dépôt figée à la
 *   création (mauvais réseau / mauvaise adresse rejetés) ;
 * - le montant reçu doit être **exactement** celui de la demande, en
 *   micro-USDT entiers (montant incohérent rejeté) ;
 * - le transfert doit être postérieur à la création de la demande ;
 * - le nombre de confirmations doit atteindre le seuil configuré, sinon la
 *   transaction est « détectée » mais pas encore créditable.
 *
 * `evaluateTransfer` est pure (testable sans réseau ni base) ; le service
 * se contente d'alimenter le client TRON injecté.
 */

export type CryptoRejectCode =
  | "TX_NOT_FOUND"
  | "TX_FAILED"
  | "WRONG_TOKEN"
  | "WRONG_RECIPIENT"
  | "AMOUNT_MISMATCH"
  | "TX_TOO_EARLY"
  | "TX_ALREADY_USED";

export type VerificationOutcome =
  | {
      kind: "confirmed";
      transfer: ParsedTronTransfer;
      confirmations: number;
    }
  | {
      kind: "detected";
      transfer: ParsedTronTransfer;
      confirmations: number;
    }
  | {
      kind: "invalid";
      code: CryptoRejectCode;
      reason: string;
      transfer: ParsedTronTransfer | null;
    };

export interface ExpectedTransfer {
  /** Adresse de réception figée à la création de la demande (Base58). */
  receivingAddress: string;
  /** Contrat USDT TRC20 attendu (Base58). */
  contractAddress: string;
  /** Montant attendu, en micro-USDT entiers. */
  amountMicro: number;
  /** Création de la demande (ms Unix) : le transfert ne peut la précéder. */
  createdAtMs: number;
}

/** Marge tolérée avant la création de la demande (horloges wallets/chaines). */
const TX_EARLY_GRACE_MS = 2 * 60_000;

/** Calcule les confirmations d'un bloc vu par la tête de chaîne courante. */
export function countConfirmations(
  blockNumber: number | null,
  headBlockNumber: number | null
): number {
  if (blockNumber == null || headBlockNumber == null) return 0;
  return Math.max(0, headBlockNumber - blockNumber + 1);
}

/**
 * Décision pure de vérification. L'ordre des contrôles est significatif :
 * existence → exécution → token → destinataire → montant → antériorité →
 * confirmations. Un TXID déjà rattaché à un autre dépôt est rejeté avant
 * tout autre contrôle (`alreadyUsedByOtherDeposit`).
 */
export function evaluateTransfer(input: {
  transfer: ParsedTronTransfer | null;
  expected: ExpectedTransfer;
  headBlockNumber: number | null;
  requiredConfirmations: number;
  alreadyUsedByOtherDeposit: boolean;
}): VerificationOutcome {
  const { transfer, expected, headBlockNumber, requiredConfirmations } = input;

  if (!transfer) {
    return {
      kind: "invalid",
      code: "TX_NOT_FOUND",
      reason:
        "Transaction introuvable sur le réseau TRON. Vérifiez le TXID et que le transfert a bien été envoyé en USDT (TRC20) sur TRON.",
      transfer: null,
    };
  }
  if (input.alreadyUsedByOtherDeposit) {
    return {
      kind: "invalid",
      code: "TX_ALREADY_USED",
      reason: "Cette transaction a déjà été utilisée pour un autre dépôt.",
      transfer,
    };
  }
  if (!transfer.success) {
    return {
      kind: "invalid",
      code: "TX_FAILED",
      reason: "La transaction existe sur TRON mais son exécution a échoué.",
      transfer,
    };
  }
  if (
    !transfer.contractAddress ||
    transfer.contractAddress !== expected.contractAddress ||
    transfer.contractAddress !== USDT_TRC20_CONTRACT_BASE58 ||
    transfer.functionSelector !== "a9059cbb"
  ) {
    return {
      kind: "invalid",
      code: "WRONG_TOKEN",
      reason:
        "La transaction ne correspond pas à un transfert USDT (TRC20) sur TRON : mauvais token ou mauvais réseau.",
      transfer,
    };
  }
  if (!transfer.toAddress || transfer.toAddress !== expected.receivingAddress) {
    return {
      kind: "invalid",
      code: "WRONG_RECIPIENT",
      reason: "La transaction n'a pas été envoyée vers l'adresse de réception de cette demande.",
      transfer,
    };
  }
  if (transfer.amountMicro == null || transfer.amountMicro !== expected.amountMicro) {
    return {
      kind: "invalid",
      code: "AMOUNT_MISMATCH",
      reason:
        "Le montant reçu sur la chaîne ne correspond pas exactement au montant de la demande.",
      transfer,
    };
  }
  if (transfer.blockTimestampMs != null && transfer.blockTimestampMs < expected.createdAtMs - TX_EARLY_GRACE_MS) {
    return {
      kind: "invalid",
      code: "TX_TOO_EARLY",
      reason: "La transaction est antérieure à la création de cette demande de dépôt.",
      transfer,
    };
  }

  const confirmations = countConfirmations(transfer.blockNumber, headBlockNumber);
  if (confirmations >= requiredConfirmations && transfer.blockNumber != null) {
    return { kind: "confirmed", transfer, confirmations };
  }
  return { kind: "detected", transfer, confirmations };
}

/**
 * Récupère la transaction et la tête de chaîne via le client injecté, puis
 * applique `evaluateTransfer`. Lève `TronNetworkError` si le réseau est
 * injoignable : l'appelant doit alors conserver le dépôt en vérification
 * (réessai par le monitoring), jamais le déclarer invalide.
 */
export async function verifyTransactionByTxid(input: {
  txHash: string;
  expected: ExpectedTransfer;
  settings: Pick<CryptoPaymentSettings, "requiredConfirmations">;
  alreadyUsedByOtherDeposit: boolean;
  client: TronClient;
}): Promise<VerificationOutcome> {
  let transfer: ParsedTronTransfer | null;
  let headBlockNumber: number | null;
  try {
    [transfer, headBlockNumber] = await Promise.all([
      input.client.getTransactionById(input.txHash),
      input.client.getNowBlockNumber().catch(() => null),
    ]);
  } catch (err) {
    if (err instanceof TronNetworkError) throw err;
    throw new TronNetworkError(err instanceof Error ? err.message : "TronGrid injoignable");
  }
  return evaluateTransfer({
    transfer,
    expected: input.expected,
    headBlockNumber,
    requiredConfirmations: input.settings.requiredConfirmations,
    alreadyUsedByOtherDeposit: input.alreadyUsedByOtherDeposit,
  });
}
