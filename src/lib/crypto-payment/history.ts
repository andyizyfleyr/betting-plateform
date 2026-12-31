import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { cryptoDepositEvents, cryptoDeposits } from "@/db/schema";
import {
  expireStaleCryptoDeposits,
  publicCryptoDeposit,
  type PublicCryptoDeposit,
} from "./deposit-service";

/**
 * DepositHistoryService : lecture seule de l'historique des dépôts USDT
 * d'un joueur et de la chronologie immuable de chaque demande.
 * Ne modifie rien (hors expiration paresseuse des fenêtres dépassées).
 */

/** Demandes récentes du joueur, les plus récentes d'abord. */
export async function listUserCryptoDeposits(
  userId: number,
  limit = 20
): Promise<PublicCryptoDeposit[]> {
  await expireStaleCryptoDeposits().catch(() => 0);
  const rows = await db
    .select()
    .from(cryptoDeposits)
    .where(eq(cryptoDeposits.userId, userId))
    .orderBy(desc(cryptoDeposits.createdAt))
    .limit(Math.min(50, Math.max(1, limit)));
  return rows.map((r) => publicCryptoDeposit(r));
}

export interface CryptoDepositEventView {
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

/** Chronologie append-only d'une demande (propriétaire uniquement). */
export async function getCryptoDepositEvents(input: {
  userId: number;
  ref: string;
}): Promise<CryptoDepositEventView[] | null> {
  const [deposit] = await db
    .select({ id: cryptoDeposits.id })
    .from(cryptoDeposits)
    .where(
      and(eq(cryptoDeposits.ref, input.ref), eq(cryptoDeposits.userId, input.userId))
    )
    .limit(1);
  if (!deposit) return null;
  const rows = await db
    .select()
    .from(cryptoDepositEvents)
    .where(eq(cryptoDepositEvents.cryptoDepositId, deposit.id))
    .orderBy(asc(cryptoDepositEvents.createdAt), asc(cryptoDepositEvents.id));
  return rows.map((r) => ({
    eventType: r.eventType,
    fromStatus: r.fromStatus,
    toStatus: r.toStatus,
    details: (r.details as Record<string, unknown> | null) ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}
