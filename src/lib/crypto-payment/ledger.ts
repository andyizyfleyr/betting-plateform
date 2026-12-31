import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appUser,
  cryptoBlockchainEvents,
  cryptoDepositEvents,
  cryptoDeposits,
  cryptoLedgerEntries,
  deposits,
  type CryptoDepositStatus,
} from "@/db/schema";
import { invalidateUserCaches } from "@/lib/active-state-cache";
import { roundEurPivot } from "@/lib/countries";
import { grantDepositBonusInTx } from "@/lib/deposit-bonus";
import { schedulePushNotifications } from "@/lib/push-notifications";
import { CRYPTO_DEPOSIT_PROVIDER } from "./config";
import type { ParsedTronTransfer } from "./tron";

/**
 * LedgerService : unique point de modification du solde pour les dépôts USDT.
 *
 * Garanties, toutes dans UNE transaction PostgreSQL :
 * - verrou `crypto_deposits FOR UPDATE` puis `app_user FOR UPDATE` (même DAG
 *   que les autres crédits du projet) : deux vérifications simultanées ne
 *   peuvent pas créditer deux fois ;
 * - insertion de la ligne `deposits` (provider `crypto`) protégée par
 *   l'index unique `(provider, provider_ref)` ;
 * - écriture comptable append-only dans `crypto_ledger_entries`, dont
 *   `crypto_deposit_id` est unique : un dépôt = au plus une écriture ;
 * - montant crédité = montant **reçu on-chain** × taux figé à la création
 *   (jamais le montant saisi par le joueur) ;
 * - bonus de dépôt accordé dans la même transaction (`grantDepositBonusInTx`).
 */

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type CryptoTx = DbTx;

/** Référence de dépôt publique portée par `deposits.provider_ref`. */
export function cryptoDepositProviderRef(ref: string): string {
  return `tron:${ref}`;
}

/** Journal append-only des transitions d'un dépôt (historique immuable). */
export async function appendCryptoDepositEvent(
  tx: CryptoTx,
  input: {
    cryptoDepositId: number;
    userId: number;
    eventType: string;
    fromStatus?: CryptoDepositStatus | string | null;
    toStatus?: CryptoDepositStatus | string | null;
    details?: Record<string, unknown> | null;
  }
): Promise<void> {
  await tx.insert(cryptoDepositEvents).values({
    cryptoDepositId: input.cryptoDepositId,
    userId: input.userId,
    eventType: input.eventType,
    fromStatus: input.fromStatus ?? null,
    toStatus: input.toStatus ?? null,
    details: input.details ?? null,
  });
}

/**
 * Enregistre (ou met à jour) l'événement blockchain d'un transfert observé.
 * L'index unique sur `tx_hash` garantit une seule ligne par transaction.
 */
export async function recordBlockchainEvent(
  tx: CryptoTx,
  transfer: ParsedTronTransfer,
  cryptoDepositId: number | null,
  confirmations: number,
  requiredConfirmations: number
): Promise<void> {
  const confirmed = confirmations >= requiredConfirmations ? 1 : 0;
  await tx
    .insert(cryptoBlockchainEvents)
    .values({
      txHash: transfer.txHash,
      network: "TRON",
      blockNumber: transfer.blockNumber,
      blockTimestamp: transfer.blockTimestampMs
        ? new Date(transfer.blockTimestampMs)
        : null,
      fromAddress: transfer.fromAddress,
      toAddress: transfer.toAddress,
      contractAddress: transfer.contractAddress,
      amountMicro: transfer.amountMicro,
      tokenSymbol: transfer.tokenSymbol ?? "USDT",
      confirmed,
      cryptoDepositId,
    })
    .onConflictDoUpdate({
      target: cryptoBlockchainEvents.txHash,
      set: {
        blockNumber: transfer.blockNumber ?? undefined,
        blockTimestamp: transfer.blockTimestampMs
          ? new Date(transfer.blockTimestampMs)
          : undefined,
        fromAddress: transfer.fromAddress ?? undefined,
        toAddress: transfer.toAddress ?? undefined,
        contractAddress: transfer.contractAddress ?? undefined,
        amountMicro: transfer.amountMicro ?? undefined,
        confirmed,
        cryptoDepositId: cryptoDepositId ?? undefined,
        updatedAt: new Date(),
      },
    });
}

/**
 * Crée une écriture de dépôt crypto dans la transaction courante.
 * Le row `cryptoDeposits` doit être verrouillé (`FOR UPDATE`) par l'appelant
 * ou par cette fonction — elle le (re)verrouille de façon idempotente.
 */
export async function creditCryptoDepositInTx(
  tx: CryptoTx,
  input: {
    cryptoDepositId: number;
    transfer: ParsedTronTransfer;
    confirmations: number;
  }
): Promise<{
  creditedNow: boolean;
  userId: number | null;
  amountEur: number;
  bonusEur: number;
}> {
  const [row] = await tx
    .select()
    .from(cryptoDeposits)
    .where(eq(cryptoDeposits.id, input.cryptoDepositId))
    .for("update");
  if (!row || row.status === "credited") {
    return { creditedNow: false, userId: row?.userId ?? null, amountEur: 0, bonusEur: 0 };
  }

  const receivedMicro = input.transfer.amountMicro ?? row.receivedAmountMicro;
  if (receivedMicro == null || receivedMicro <= 0 || !row.txHash) {
    return { creditedNow: false, userId: row.userId, amountEur: 0, bonusEur: 0 };
  }

  // Source de vérité du crédit : le montant REÇU on-chain, au taux figé.
  const creditEur = roundEurPivot((receivedMicro / 1_000_000) * row.rateEurPerUsdt);
  if (!(creditEur > 0)) {
    return { creditedNow: false, userId: row.userId, amountEur: 0, bonusEur: 0 };
  }

  await tx
    .select({ id: appUser.id })
    .from(appUser)
    .where(eq(appUser.id, row.userId))
    .for("update");

  const [deposit] = await tx
    .insert(deposits)
    .values({
      userId: row.userId,
      provider: CRYPTO_DEPOSIT_PROVIDER,
      providerRef: cryptoDepositProviderRef(row.ref),
      amount: creditEur,
      currency: "EUR",
      status: "credited",
    })
    .onConflictDoNothing()
    .returning({ id: deposits.id });
  if (!deposit) {
    // Un autre chemin a déjà créé le dépôt (course extrême) : on aligne le
    // statut sans jamais recréditer le solde.
    await tx
      .update(cryptoDeposits)
      .set({ status: "credited", updatedAt: new Date() })
      .where(eq(cryptoDeposits.id, row.id));
    return { creditedNow: false, userId: row.userId, amountEur: creditEur, bonusEur: 0 };
  }

  const [creditedUser] = await tx
    .update(appUser)
    .set({
      balance: sql`ROUND((${appUser.balance} + ${creditEur})::numeric, 6)::float8`,
    })
    .where(eq(appUser.id, row.userId))
    .returning({ balance: appUser.balance });
  const balanceAfterCredit = Number(creditedUser?.balance ?? 0);

  const bonus = await grantDepositBonusInTx(tx, row.userId, creditEur);
  const balanceAfter = roundEurPivot(balanceAfterCredit + bonus.granted);

  await tx.insert(cryptoLedgerEntries).values({
    cryptoDepositId: row.id,
    userId: row.userId,
    depositId: deposit.id,
    txHash: row.txHash,
    amountMicro: receivedMicro,
    rateEurPerUsdt: row.rateEurPerUsdt,
    amountEur: creditEur,
    bonusEur: bonus.granted,
    balanceAfter,
  });

  const now = new Date();
  await tx
    .update(cryptoDeposits)
    .set({
      status: "credited",
      receivedAmountMicro: receivedMicro,
      creditedAmountEur: creditEur,
      depositId: deposit.id,
      fromAddress: input.transfer.fromAddress ?? row.fromAddress,
      blockNumber: input.transfer.blockNumber ?? row.blockNumber,
      confirmations: input.confirmations,
      failCode: null,
      failReason: null,
      verifiedAt: now,
      creditedAt: now,
      updatedAt: now,
    })
    .where(eq(cryptoDeposits.id, row.id));

  await appendCryptoDepositEvent(tx, {
    cryptoDepositId: row.id,
    userId: row.userId,
    eventType: "credited",
    fromStatus: row.status,
    toStatus: "credited",
    details: {
      txHash: row.txHash,
      receivedMicro,
      amountEur: creditEur,
      bonusEur: bonus.granted,
      balanceAfter,
      depositId: deposit.id,
    },
  });

  return { creditedNow: true, userId: row.userId, amountEur: creditEur, bonusEur: bonus.granted };
}

/**
 * Crédit autonome : ouvre sa transaction, crédite via le ledger, puis
 * invalide les caches et notifie — exactement comme `creditDeposit`.
 * Idempotent : un second appel sur un dépôt déjà crédité ne fait rien.
 */
export async function creditCryptoDeposit(input: {
  cryptoDepositId: number;
  transfer: ParsedTronTransfer;
  confirmations: number;
}): Promise<{ creditedNow: boolean; userId: number | null }> {
  let creditedUserId: number | null = null;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
    const res = await creditCryptoDepositInTx(tx, input);
    if (res.creditedNow) creditedUserId = res.userId;
  });
  if (creditedUserId != null) {
    invalidateUserCaches([creditedUserId]);
    schedulePushNotifications();
  }
  return { creditedNow: creditedUserId != null, userId: creditedUserId };
}
