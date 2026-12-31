/**
 * Module « Dépôt USDT (TRON/TRC20) » — façade des cinq services indépendants.
 *
 * - `DepositService`                : création des demandes, soumission de
 *                                     TXID, suivi et expiration paresseuse.
 * - `TransactionVerificationService`: vérification on-chain d'un TXID
 *                                     (décision pure + lecture TronGrid).
 * - `BlockchainMonitoringService`   : surveillance de l'adresse de réception,
 *                                     journal des transferts, re-vérifications.
 * - `LedgerService`                 : seul point de crédit du solde, atomique,
 *                                     avec écriture comptable immuable.
 * - `DepositHistoryService`         : historique joueur et chronologie.
 */
import {
  createCryptoDeposit,
  expireStaleCryptoDeposits,
  getCryptoDepositByRef,
  submitCryptoTxid,
} from "./deposit-service";
import { listUserCryptoDeposits, getCryptoDepositEvents } from "./history";
import {
  appendCryptoDepositEvent,
  creditCryptoDeposit,
  creditCryptoDepositInTx,
  recordBlockchainEvent,
} from "./ledger";
import { reconcileCryptoDepositById } from "./deposit-service";
import { runCryptoMonitoringTick, syncCryptoTransfers } from "./monitoring";
import { evaluateTransfer, verifyTransactionByTxid } from "./verification";

export const DepositService = {
  create: createCryptoDeposit,
  submitTxid: submitCryptoTxid,
  getByRef: getCryptoDepositByRef,
  expireStale: expireStaleCryptoDeposits,
  list: listUserCryptoDeposits,
} as const;

export const TransactionVerificationService = {
  verify: verifyTransactionByTxid,
  evaluate: evaluateTransfer,
} as const;

export const BlockchainMonitoringService = {
  sync: syncCryptoTransfers,
  tick: runCryptoMonitoringTick,
  reconcileById: reconcileCryptoDepositById,
} as const;

export const LedgerService = {
  credit: creditCryptoDeposit,
  creditInTx: creditCryptoDepositInTx,
  appendEvent: appendCryptoDepositEvent,
  recordBlockchainEvent,
} as const;

export const DepositHistoryService = {
  list: listUserCryptoDeposits,
  events: getCryptoDepositEvents,
} as const;

export * from "./config";
export * from "./tron";
export * from "./verification";
export * from "./deposit-service";
export * from "./monitoring";
export * from "./history";
export * from "./ledger";
