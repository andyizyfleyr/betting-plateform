import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { cryptoBlockchainEvents, cryptoDeposits } from "@/db/schema";
import {
  cryptoPaymentSettings,
  cryptoReceivingAddress,
} from "./config";
import { reconcileCryptoDepositById, expireStaleCryptoDeposits } from "./deposit-service";
import { recordBlockchainEvent } from "./ledger";
import { TronNetworkError, tronGridClient, type TronClient } from "./tron";

/**
 * BlockchainMonitoringService : surveillance de l'adresse de réception.
 *
 * Équivalent on-chain du téléphone SMS qui reçoit les confirmations :
 * - `syncCryptoTransfers` rapatrie les transferts USDT récents reçus sur
 *   l'adresse (journal `crypto_blockchain_events`, un TXID = une ligne) ;
 * - tout transfert rattaché à une demande en vérification/détection relance
 *   sa vérification complète (qui seule peut déclencher le crédit) ;
 * - `runCryptoMonitoringTick` = expiration + sync + re-vérification des
 *   demandes en cours : le point d'entrée unique d'un futur cron.
 *
 * Le monitoring ne crédite JAMAIS directement : il délègue au
 * TransactionVerificationService puis au LedgerService.
 */

/** Fenêtre de rattrapage des transferts (7 jours) à chaque synchronisation. */
const SYNC_WINDOW_MS = 7 * 24 * 3_600_000;
/** Demandes re-vérifiées au maximum par tick. */
const MAX_RECONCILE_PER_TICK = 20;

export async function syncCryptoTransfers(
  client: TronClient = tronGridClient
): Promise<{ synced: number; reconciled: number }> {
  const address = cryptoReceivingAddress();
  if (!address) return { synced: 0, reconciled: 0 };
  const settings = cryptoPaymentSettings();

  let transfers;
  try {
    transfers = await client.getTrc20TransfersTo(address, {
      limit: 50,
      minTimestampMs: Date.now() - SYNC_WINDOW_MS,
    });
  } catch (err) {
    if (err instanceof TronNetworkError) return { synced: 0, reconciled: 0 };
    throw err;
  }

  let synced = 0;
  let reconciled = 0;
  for (const transfer of transfers) {
    // Rattachement éventuel à une demande qui a déjà soumis ce TXID.
    const [linked] = await db
      .select({ id: cryptoDeposits.id, status: cryptoDeposits.status })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.txHash, transfer.txHash))
      .limit(1);

    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
      // La liste TRC20 ne donne pas le numéro de bloc : les confirmations
      // fines sont calculées lors de la re-vérification par TXID.
      await recordBlockchainEvent(tx, transfer, linked?.id ?? null, 0, settings.requiredConfirmations);
    });
    synced += 1;

    if (linked && (linked.status === "verifying" || linked.status === "detected")) {
      await reconcileCryptoDepositById(linked.id, client).catch(() => null);
      reconciled += 1;
    }
  }
  return { synced, reconciled };
}

/** Tick complet de monitoring : expiration, sync des transferts, re-vérifications. */
export async function runCryptoMonitoringTick(
  client: TronClient = tronGridClient
): Promise<{ expired: number; synced: number; reconciled: number }> {
  const expired = await expireStaleCryptoDeposits().catch(() => 0);
  const { synced, reconciled } = await syncCryptoTransfers(client).catch(() => ({
    synced: 0,
    reconciled: 0,
  }));

  const pending = await db
    .select({ id: cryptoDeposits.id })
    .from(cryptoDeposits)
    .where(
      and(
        inArray(cryptoDeposits.status, ["verifying", "detected"]),
        sql`${cryptoDeposits.txHash} IS NOT NULL`
      )
    )
    .orderBy(asc(cryptoDeposits.updatedAt))
    .limit(MAX_RECONCILE_PER_TICK);

  let extra = reconciled;
  for (const { id } of pending) {
    const alreadyCounted = await db
      .select({ id: cryptoBlockchainEvents.id })
      .from(cryptoBlockchainEvents)
      .where(eq(cryptoBlockchainEvents.cryptoDepositId, id))
      .limit(1);
    void alreadyCounted;
    const before = await db
      .select({ status: cryptoDeposits.status })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.id, id))
      .limit(1);
    await reconcileCryptoDepositById(id, client).catch(() => null);
    if (before[0]?.status) extra += 1;
  }

  return { expired, synced, reconciled: extra };
}
