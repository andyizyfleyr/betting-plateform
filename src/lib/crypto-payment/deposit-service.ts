import { randomBytes } from "crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appUser,
  cryptoDeposits,
  cryptoLedgerEntries,
  type CryptoDepositRow,
  type CryptoDepositStatus,
} from "@/db/schema";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { roundEurPivot } from "@/lib/countries";
import {
  appendCryptoDepositEvent,
  creditCryptoDepositInTx,
  recordBlockchainEvent,
  type CryptoTx,
} from "./ledger";
import {
  cryptoPaymentSettings,
  cryptoReceivingAddress,
  cryptoSettingsEnabled,
  microToUsdtNumber,
  normalizeTxHash,
  usdtToMicro,
  USDT_TRC20_CONTRACT_BASE58,
} from "./config";
import { TronNetworkError, tronGridClient, type TronClient } from "./tron";
import {
  verifyTransactionByTxid,
  type VerificationOutcome,
} from "./verification";

/**
 * DepositService : demandes de dépôt USDT, soumission de TXID et suivi.
 *
 * Miroir du flux SMS du projet (création idempotente, réutilisation d'une
 * demande ouverte du même montant, tentative comptées, expiration paresseuse)
 * avec deux différences fondamentales imposées par la chaîne :
 * - le montant de référence est un entier micro-USDT exact ;
 * - la preuve de paiement n'est JAMAIS le montant saisi par le joueur :
 *   seul le transfert on-chain vérifié déclenche le crédit (voir ledger).
 */

export type CryptoDepositError = { ok: false; status: number; error: string; code?: string };
export type CryptoDepositOk<T> = { ok: true } & T;

/** Statuts « ouverts » : la demande peut encore être payée/vérifiée. */
export const CRYPTO_OPEN_STATUSES: CryptoDepositStatus[] = [
  "awaiting_transfer",
  "verifying",
  "detected",
  "invalid",
  "already_used",
];

/** Délai minimal entre deux re-vérifications déclenchées par un statut. */
const REVERIFY_MIN_INTERVAL_MS = 8_000;

/* ------------------------------------------------------------------ */
/* Sérialisation publique                                             */
/* ------------------------------------------------------------------ */

export interface PublicCryptoDeposit {
  ref: string;
  status: CryptoDepositStatus;
  network: string;
  token: string;
  contractAddress: string;
  receivingAddress: string;
  /** Montant demandé, en USDT (décimal exact adossé aux micro-USDT). */
  amountUsdt: number;
  amountMicro: number;
  /** Contre-valeur EUR attendue au taux figé à la création. */
  amountEur: number;
  creditedAmountEur: number | null;
  rateEurPerUsdt: number;
  txHash: string | null;
  fromAddress: string | null;
  blockNumber: number | null;
  confirmations: number | null;
  attempts: number;
  failCode: string | null;
  failReason: string | null;
  credited: boolean;
  expiresAt: string;
  secondsLeft: number;
  createdAt: string;
}

export function publicCryptoDeposit(
  row: CryptoDepositRow,
  now = Date.now()
): PublicCryptoDeposit {
  return {
    ref: row.ref,
    status: row.status,
    network: row.network,
    token: row.token,
    contractAddress: row.contractAddress,
    receivingAddress: row.receivingAddress,
    amountUsdt: microToUsdtNumber(row.expectedAmountMicro),
    amountMicro: row.expectedAmountMicro,
    amountEur: row.amountEur,
    creditedAmountEur: row.creditedAmountEur,
    rateEurPerUsdt: row.rateEurPerUsdt,
    txHash: row.txHash,
    fromAddress: row.fromAddress,
    blockNumber: row.blockNumber,
    confirmations: row.confirmations,
    attempts: row.attempts,
    failCode: row.failCode,
    failReason: row.failReason,
    credited: row.status === "credited",
    expiresAt: row.expiresAt.toISOString(),
    secondsLeft: Math.max(0, Math.round((row.expiresAt.getTime() - now) / 1000)),
    createdAt: row.createdAt.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Création d'une demande                                             */
/* ------------------------------------------------------------------ */

export async function createCryptoDeposit(input: {
  userId: number;
  amountUsdt: unknown;
  idempotencyKey: string;
}): Promise<
  CryptoDepositOk<{ payment: PublicCryptoDeposit; deduplicated?: boolean }> | CryptoDepositError
> {
  // Lecture sync du réglage : sans cache chaud on retomberait sur « désactivé ».
  await ensureAdminSettingsWarm({ keys: ["crypto_payment"] });
  const settings = cryptoPaymentSettings();
  if (!cryptoSettingsEnabled()) {
    return { ok: false, status: 403, error: "Le dépôt USDT est désactivé", code: "CRYPTO_DISABLED" };
  }
  const receivingAddress = cryptoReceivingAddress();
  if (!receivingAddress) {
    return {
      ok: false,
      status: 503,
      error: "Adresse de réception USDT non configurée",
      code: "CRYPTO_NOT_CONFIGURED",
    };
  }

  const amountMicro = usdtToMicro(input.amountUsdt);
  if (amountMicro == null) {
    return {
      ok: false,
      status: 400,
      error: "Montant USDT invalide (6 décimales maximum)",
      code: "INVALID_AMOUNT",
    };
  }
  const amountUsdt = microToUsdtNumber(amountMicro);
  if (amountUsdt < settings.minUsdt || amountUsdt > settings.maxUsdt) {
    return {
      ok: false,
      status: 400,
      error: `Le montant doit être compris entre ${settings.minUsdt} et ${settings.maxUsdt} USDT`,
      code: "AMOUNT_OUT_OF_RANGE",
    };
  }

  // Idempotence : rejouer la même création renvoie la demande existante.
  const [existing] = await db
    .select()
    .from(cryptoDeposits)
    .where(
      and(
        eq(cryptoDeposits.userId, input.userId),
        eq(cryptoDeposits.idempotencyKey, input.idempotencyKey)
      )
    )
    .limit(1);
  if (existing) {
    return { ok: true, payment: publicCryptoDeposit(existing), deduplicated: true };
  }

  const [user] = await db
    .select({ id: appUser.id })
    .from(appUser)
    .where(eq(appUser.id, input.userId))
    .limit(1);
  if (!user) return { ok: false, status: 404, error: "Compte introuvable" };

  // Réutilisation : une demande encore valable du même montant est renvoyée
  // telle quelle (évite d'empiler des demandes quand le joueur rouvre l'écran).
  const [reusable] = await db
    .select()
    .from(cryptoDeposits)
    .where(
      and(
        eq(cryptoDeposits.userId, input.userId),
        eq(cryptoDeposits.expectedAmountMicro, amountMicro),
        inArray(cryptoDeposits.status, CRYPTO_OPEN_STATUSES),
        sql`${cryptoDeposits.expiresAt} > now()`
      )
    )
    .orderBy(desc(cryptoDeposits.createdAt))
    .limit(1);
  if (reusable) {
    return { ok: true, payment: publicCryptoDeposit(reusable), deduplicated: true };
  }

  const amountEur = roundEurPivot((amountMicro / 1_000_000) * settings.usdtEurRate);
  const expiresAt = new Date(Date.now() + settings.windowMinutes * 60_000);

  try {
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
      await tx
        .select({ id: appUser.id })
        .from(appUser)
        .where(eq(appUser.id, input.userId))
        .for("update");

      const [{ openCount }] = await tx
        .select({ openCount: count() })
        .from(cryptoDeposits)
        .where(
          and(
            eq(cryptoDeposits.userId, input.userId),
            inArray(cryptoDeposits.status, CRYPTO_OPEN_STATUSES)
          )
        );
      if (Number(openCount ?? 0) >= settings.maxOpenPerUser) {
        // Plutôt que de bloquer le joueur, on recycle la plus ancienne demande
        // jamais confirmée par un TXID (aucun encaissement possible).
        const [recyclable] = await tx
          .select({ id: cryptoDeposits.id, userId: cryptoDeposits.userId, status: cryptoDeposits.status })
          .from(cryptoDeposits)
          .where(
            and(
              eq(cryptoDeposits.userId, input.userId),
              eq(cryptoDeposits.status, "awaiting_transfer"),
              isNull(cryptoDeposits.txHash)
            )
          )
          .orderBy(asc(cryptoDeposits.createdAt))
          .limit(1);
        if (!recyclable) {
          return {
            kind: "limit" as const,
            error: `Vous avez déjà ${settings.maxOpenPerUser} dépôts USDT en cours. Terminez-les ou attendez leur expiration.`,
          };
        }
        await tx
          .update(cryptoDeposits)
          .set({ status: "expired", updatedAt: new Date() })
          .where(eq(cryptoDeposits.id, recyclable.id));
        await appendCryptoDepositEvent(tx, {
          cryptoDepositId: recyclable.id,
          userId: recyclable.userId,
          eventType: "expired",
          fromStatus: recyclable.status,
          toStatus: "expired",
          details: { reason: "recycled_max_open" },
        });
      }

      const [row] = await tx
        .insert(cryptoDeposits)
        .values({
          ref: `CRY-${randomBytes(5).toString("hex").toUpperCase()}`,
          userId: input.userId,
          network: "TRON",
          token: "USDT",
          contractAddress: USDT_TRC20_CONTRACT_BASE58,
          receivingAddress,
          expectedAmountMicro: amountMicro,
          expectedAmountUsdt: amountUsdt,
          rateEurPerUsdt: settings.usdtEurRate,
          amountEur,
          status: "awaiting_transfer",
          idempotencyKey: input.idempotencyKey,
          expiresAt,
        })
        .returning();
      await appendCryptoDepositEvent(tx, {
        cryptoDepositId: row.id,
        userId: row.userId,
        eventType: "created",
        fromStatus: null,
        toStatus: "awaiting_transfer",
        details: { amountMicro, amountEur, rateEurPerUsdt: settings.usdtEurRate },
      });
      return { kind: "created" as const, row };
    });

    if (created.kind === "limit") {
      return { ok: false, status: 429, error: created.error, code: "MAX_OPEN_EXCEEDED" };
    }
    return { ok: true, payment: publicCryptoDeposit(created.row) };
  } catch (err) {
    // Course sur la clé d'idempotence ou sur la référence : on renvoie l'existant.
    const [again] = await db
      .select()
      .from(cryptoDeposits)
      .where(
        and(
          eq(cryptoDeposits.userId, input.userId),
          eq(cryptoDeposits.idempotencyKey, input.idempotencyKey)
        )
      )
      .limit(1);
    if (again) return { ok: true, payment: publicCryptoDeposit(again), deduplicated: true };
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Application d'une décision de vérification                         */
/* ------------------------------------------------------------------ */

async function txAlreadyUsedByOther(
  executor: typeof db | CryptoTx,
  txHash: string,
  cryptoDepositId: number
): Promise<boolean> {
  const [byDeposit] = await executor
    .select({ id: cryptoDeposits.id })
    .from(cryptoDeposits)
    .where(
      and(eq(cryptoDeposits.txHash, txHash), ne(cryptoDeposits.id, cryptoDepositId))
    )
    .limit(1);
  if (byDeposit) return true;
  const [byLedger] = await executor
    .select({ id: cryptoLedgerEntries.id })
    .from(cryptoLedgerEntries)
    .where(
      and(
        eq(cryptoLedgerEntries.txHash, txHash),
        ne(cryptoLedgerEntries.cryptoDepositId, cryptoDepositId)
      )
    )
    .limit(1);
  return Boolean(byLedger);
}

/**
 * Applique le résultat d'une vérification dans une transaction verrouillée :
 * confirmation → crédit ledger atomique ; détection → statut suivi ;
 * rejet → motif conservé (et échec définitif si tentatives épuisées).
 */
async function applyVerificationOutcome(
  cryptoDepositId: number,
  outcome: VerificationOutcome
): Promise<CryptoDepositRow | null> {
  const settings = cryptoPaymentSettings();
  let fresh: CryptoDepositRow | null = null;

  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
    const [row] = await tx
      .select()
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.id, cryptoDepositId))
      .for("update");
    if (!row) return;
    if (row.status === "credited" || row.status === "expired") {
      fresh = row;
      return;
    }
    const now = new Date();

    if (outcome.kind === "confirmed") {
      await recordBlockchainEvent(tx, outcome.transfer, row.id, outcome.confirmations, settings.requiredConfirmations);
      const res = await creditCryptoDepositInTx(tx, {
        cryptoDepositId: row.id,
        transfer: outcome.transfer,
        confirmations: outcome.confirmations,
      });
      if (!res.creditedNow) {
        // Déjà crédité par un chemin concurrent : l'état fait foi.
        const [again] = await tx
          .select()
          .from(cryptoDeposits)
          .where(eq(cryptoDeposits.id, row.id))
          .limit(1);
        fresh = again ?? row;
        return;
      }
    } else if (outcome.kind === "detected") {
      // Re-vérification sans progression (mêmes confirmations) : aucun bruit.
      if (row.status === "detected" && row.confirmations === outcome.confirmations) {
        fresh = row;
        return;
      }
      await recordBlockchainEvent(tx, outcome.transfer, row.id, outcome.confirmations, settings.requiredConfirmations);
      await tx
        .update(cryptoDeposits)
        .set({
          status: "detected",
          fromAddress: outcome.transfer.fromAddress ?? row.fromAddress,
          blockNumber: outcome.transfer.blockNumber ?? row.blockNumber,
          confirmations: outcome.confirmations,
          receivedAmountMicro: outcome.transfer.amountMicro ?? row.receivedAmountMicro,
          failCode: null,
          failReason: null,
          updatedAt: now,
        })
        .where(eq(cryptoDeposits.id, row.id));
      await appendCryptoDepositEvent(tx, {
        cryptoDepositId: row.id,
        userId: row.userId,
        eventType: "detected",
        fromStatus: row.status,
        toStatus: "detected",
        details: {
          txHash: row.txHash,
          confirmations: outcome.confirmations,
          requiredConfirmations: settings.requiredConfirmations,
        },
      });
    } else {
      if (outcome.transfer) {
        await recordBlockchainEvent(tx, outcome.transfer, row.id, 0, settings.requiredConfirmations);
      }
      const exhausted = row.attempts >= settings.maxAttemptsPerDeposit;
      const toStatus: CryptoDepositStatus =
        outcome.code === "TX_ALREADY_USED"
          ? exhausted
            ? "failed"
            : "already_used"
          : exhausted
            ? "failed"
            : "invalid";
      await tx
        .update(cryptoDeposits)
        .set({
          status: toStatus,
          failCode: outcome.code,
          failReason: outcome.reason,
          fromAddress: outcome.transfer?.fromAddress ?? row.fromAddress,
          blockNumber: outcome.transfer?.blockNumber ?? row.blockNumber,
          updatedAt: now,
        })
        .where(eq(cryptoDeposits.id, row.id));
      await appendCryptoDepositEvent(tx, {
        cryptoDepositId: row.id,
        userId: row.userId,
        eventType: "verification_rejected",
        fromStatus: row.status,
        toStatus,
        details: { code: outcome.code, attempts: row.attempts },
      });
    }

    const [again] = await tx
      .select()
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.id, row.id))
      .limit(1);
    fresh = again ?? row;
  });

  return fresh;
}

/** Re-vérifie une demande déjà liée à un TXID (monitoring / statut). */
async function reverifyDeposit(
  row: CryptoDepositRow,
  client: TronClient
): Promise<CryptoDepositRow> {
  if (!row.txHash || (row.status !== "verifying" && row.status !== "detected")) {
    return row;
  }
  const settings = cryptoPaymentSettings();
  const alreadyUsed = await txAlreadyUsedByOther(db, row.txHash, row.id);
  const outcome = await verifyTransactionByTxid({
    txHash: row.txHash,
    expected: {
      receivingAddress: row.receivingAddress,
      contractAddress: row.contractAddress,
      amountMicro: row.expectedAmountMicro,
      createdAtMs: row.createdAt.getTime(),
    },
    settings,
    alreadyUsedByOtherDeposit: alreadyUsed,
    client,
  });
  const fresh = await applyVerificationOutcome(row.id, outcome);
  return fresh ?? row;
}

/* ------------------------------------------------------------------ */
/* Soumission du TXID par le joueur                                   */
/* ------------------------------------------------------------------ */

export async function submitCryptoTxid(input: {
  userId: number;
  ref: string;
  txHash: unknown;
  client?: TronClient;
}): Promise<
  CryptoDepositOk<{ payment: PublicCryptoDeposit; matched: boolean }> | CryptoDepositError
> {
  await ensureAdminSettingsWarm({ keys: ["crypto_payment"] });
  const txHash = normalizeTxHash(input.txHash);
  if (!txHash) {
    return {
      ok: false,
      status: 400,
      error: "TXID invalide : 64 caractères hexadécimaux attendus",
      code: "INVALID_TXID",
    };
  }

  const settings = cryptoPaymentSettings();
  type TxOutcome =
    | { kind: "error"; status: number; error: string; code?: string }
    | { kind: "ready"; depositId: number; sameTx: boolean };

  let prepared: TxOutcome;
  try {
    prepared = await db.transaction(async (tx): Promise<TxOutcome> => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);

      const [payment] = await tx
        .select()
        .from(cryptoDeposits)
        .where(
          and(eq(cryptoDeposits.ref, input.ref), eq(cryptoDeposits.userId, input.userId))
        )
        .for("update");
      if (!payment) {
        return { kind: "error", status: 404, error: "Demande de dépôt introuvable" };
      }
      if (payment.status === "credited") {
        return { kind: "ready", depositId: payment.id, sameTx: true };
      }
      if (payment.status === "expired" || payment.expiresAt.getTime() <= Date.now()) {
        if (payment.status !== "expired") {
          await tx
            .update(cryptoDeposits)
            .set({ status: "expired", updatedAt: new Date() })
            .where(eq(cryptoDeposits.id, payment.id));
          await appendCryptoDepositEvent(tx, {
            cryptoDepositId: payment.id,
            userId: payment.userId,
            eventType: "expired",
            fromStatus: payment.status,
            toStatus: "expired",
            details: { reason: "window_elapsed_on_submit" },
          });
        }
        return {
          kind: "error",
          status: 409,
          error: "Cette demande de dépôt a expiré. Créez-en une nouvelle.",
          code: "EXPIRED",
        };
      }
      if (payment.status === "failed") {
        return {
          kind: "error",
          status: 429,
          error: "Nombre maximal de vérifications atteint pour cette demande. Contactez le support.",
          code: "ATTEMPTS_EXCEEDED",
        };
      }

      // Renvoyer le MÊME TXID est un simple « revérifier » : pas de tentative consommée.
      const sameTx = payment.txHash === txHash;
      if (!sameTx && payment.attempts >= settings.maxAttemptsPerDeposit) {
        return {
          kind: "error",
          status: 429,
          error: "Nombre maximal de vérifications atteint pour cette demande. Contactez le support.",
          code: "ATTEMPTS_EXCEEDED",
        };
      }

      // Limite horaire de soumissions, tous dépôts confondus.
      const [{ recent }] = await tx
        .select({ recent: count() })
        .from(cryptoDeposits)
        .where(
          and(
            eq(cryptoDeposits.userId, input.userId),
            gte(cryptoDeposits.updatedAt, new Date(Date.now() - 3_600_000)),
            inArray(cryptoDeposits.status, ["verifying", "detected", "credited"]),
            sql`${cryptoDeposits.txHash} IS NOT NULL`
          )
        );
      if (!sameTx && Number(recent ?? 0) > settings.maxSubmitsPerHour) {
        return {
          kind: "error",
          status: 429,
          error: "Trop de soumissions en peu de temps. Réessayez dans une heure.",
          code: "RATE_LIMITED",
        };
      }

      if (!sameTx) {
        const usedElsewhere = await txAlreadyUsedByOther(tx, txHash, payment.id);
        if (usedElsewhere) {
          // NB : on ne copie pas le TXID dans `tx_hash` — l'index unique le
          // rattache déjà à son dépôt d'origine, la copie violerait l'index.
          await tx
            .update(cryptoDeposits)
            .set({
              status: "already_used",
              attempts: payment.attempts + 1,
              failCode: "TX_ALREADY_USED",
              failReason: "Cette transaction a déjà été utilisée pour un autre dépôt.",
              updatedAt: new Date(),
            })
            .where(eq(cryptoDeposits.id, payment.id));
          await appendCryptoDepositEvent(tx, {
            cryptoDepositId: payment.id,
            userId: payment.userId,
            eventType: "verification_rejected",
            fromStatus: payment.status,
            toStatus: "already_used",
            details: { code: "TX_ALREADY_USED" },
          });
          return {
            kind: "error",
            status: 409,
            error: "Cette transaction a déjà été utilisée pour un autre dépôt.",
            code: "TX_ALREADY_USED",
          };
        }
      }

      const [updated] = await tx
        .update(cryptoDeposits)
        .set({
          txHash,
          status: "verifying",
          attempts: sameTx ? payment.attempts : payment.attempts + 1,
          failCode: null,
          failReason: null,
          updatedAt: new Date(),
        })
        .where(eq(cryptoDeposits.id, payment.id))
        .returning();
      await appendCryptoDepositEvent(tx, {
        cryptoDepositId: updated.id,
        userId: updated.userId,
        eventType: sameTx ? "tx_resubmitted" : "tx_submitted",
        fromStatus: payment.status,
        toStatus: "verifying",
        details: { txHash, attempts: updated.attempts },
      });
      return { kind: "ready", depositId: updated.id, sameTx };
    });
  } catch (err) {
    // Course sur l'index unique `tx_hash` : le TXID appartient à une autre demande.
    const code = (err as { code?: string })?.code;
    // Postgres unique_violation = 23505 (aussi le code du pilote pg).
    if (code === "23505") {
      return {
        ok: false,
        status: 409,
        error: "Cette transaction a déjà été utilisée pour un autre dépôt.",
        code: "TX_ALREADY_USED",
      };
    }
    throw err;
  }

  if (prepared.kind === "error") {
    return { ok: false, status: prepared.status, error: prepared.error, code: prepared.code };
  }

  const [row] = await db
    .select()
    .from(cryptoDeposits)
    .where(eq(cryptoDeposits.id, prepared.depositId))
    .limit(1);
  if (!row) return { ok: false, status: 404, error: "Demande de dépôt introuvable" };
  if (row.status === "credited") {
    return { ok: true, payment: publicCryptoDeposit(row), matched: true };
  }

  // Vérification on-chain HORS transaction SQL (aucun verrou tenu pendant le réseau).
  let fresh: CryptoDepositRow;
  try {
    fresh = await reverifyDeposit(row, input.client ?? tronGridClient);
  } catch (err) {
    if (err instanceof TronNetworkError) {
      // Le réseau blockchain est injoignable : la demande reste « en vérification »,
      // le monitoring la reprendra. Jamais de rejet ni de crédit sur une panne.
      await db.transaction(async (tx) => {
        await appendCryptoDepositEvent(tx, {
          cryptoDepositId: row.id,
          userId: row.userId,
          eventType: "verification_unavailable",
          fromStatus: "verifying",
          toStatus: "verifying",
          details: { txHash },
        }).catch(() => undefined);
      }).catch(() => undefined);
      return {
        ok: false,
        status: 502,
        error:
          "Le réseau TRON est momentanément injoignable. Votre TXID est enregistré : la vérification reprendra automatiquement, réessayez dans quelques instants.",
        code: "BLOCKCHAIN_UNAVAILABLE",
      };
    }
    throw err;
  }

  return {
    ok: true,
    payment: publicCryptoDeposit(fresh),
    matched: fresh.status === "credited" || fresh.status === "detected",
  };
}

/* ------------------------------------------------------------------ */
/* Suivi / expiration                                                 */
/* ------------------------------------------------------------------ */

/** Expire les demandes ouvertes dont la fenêtre est dépassée. */
export async function expireStaleCryptoDeposits(): Promise<number> {
  const stale = await db
    .select({ id: cryptoDeposits.id })
    .from(cryptoDeposits)
    .where(
      and(
        inArray(cryptoDeposits.status, CRYPTO_OPEN_STATUSES),
        sql`${cryptoDeposits.expiresAt} <= now()`
      )
    )
    .limit(50);
  let expired = 0;
  for (const { id } of stale) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
      const [row] = await tx
        .select()
        .from(cryptoDeposits)
        .where(eq(cryptoDeposits.id, id))
        .for("update");
      if (!row || !CRYPTO_OPEN_STATUSES.includes(row.status)) return;
      if (row.expiresAt.getTime() > Date.now()) return;
      await tx
        .update(cryptoDeposits)
        .set({ status: "expired", updatedAt: new Date() })
        .where(eq(cryptoDeposits.id, row.id));
      await appendCryptoDepositEvent(tx, {
        cryptoDepositId: row.id,
        userId: row.userId,
        eventType: "expired",
        fromStatus: row.status,
        toStatus: "expired",
        details: { reason: "window_elapsed" },
      });
      expired += 1;
    });
  }
  return expired;
}

/**
 * Lit une demande du joueur et, si elle est en cours de vérification,
 * relance la vérification on-chain (throttlée) : le statut renvoyé est
 * donc toujours le plus frais possible, même si le joueur avait fermé l'écran.
 */
export async function getCryptoDepositByRef(input: {
  userId: number;
  ref: string;
  client?: TronClient;
}): Promise<CryptoDepositRow | null> {
  await expireStaleCryptoDeposits().catch(() => 0);
  const [row] = await db
    .select()
    .from(cryptoDeposits)
    .where(
      and(eq(cryptoDeposits.ref, input.ref), eq(cryptoDeposits.userId, input.userId))
    )
    .limit(1);
  if (!row) return null;
  const needsVerify =
    (row.status === "verifying" || row.status === "detected") &&
    row.txHash != null &&
    Date.now() - row.updatedAt.getTime() >= REVERIFY_MIN_INTERVAL_MS;
  if (needsVerify) {
    try {
      return await reverifyDeposit(row, input.client ?? tronGridClient);
    } catch {
      // Panne réseau transitoire : on renvoie l'état actuel, sans rejeter.
      return row;
    }
  }
  return row;
}

/** Point d'entrée du monitoring : re-vérifie une demande par son id. */
export async function reconcileCryptoDepositById(
  cryptoDepositId: number,
  client: TronClient = tronGridClient
): Promise<CryptoDepositRow | null> {
  const [row] = await db
    .select()
    .from(cryptoDeposits)
    .where(eq(cryptoDeposits.id, cryptoDepositId))
    .limit(1);
  if (!row) return null;
  try {
    return await reverifyDeposit(row, client);
  } catch (err) {
    if (err instanceof TronNetworkError) return row;
    throw err;
  }
}
