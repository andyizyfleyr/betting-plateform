/**
 * Codes promo créés par l'administrateur.
 *
 * Le joueur saisit un code dans l'application et reçoit un crédit de solde
 * (offre de bienvenue, geste commercial, campagne). Tout est tracé :
 * qui a créé le code, qui l'a utilisé et combien de fois.
 *
 * Règles de sécurité :
 * - un joueur ne peut utiliser un même code qu'une fois (contrainte unique) ;
 * - un code peut avoir une date d'expiration et un nombre d'utilisations maximum ;
 * - un code désactivé ou épuisé refuse tout crédit ;
 * - le crédit passe par un mouvement de solde (`wallet_adjustments`) : visible en compta.
 */

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { walletAdjustments } from "@/db/schema";
import { roundEurPivot } from "@/lib/countries";

export interface PromoCode {
  id: number;
  code: string;
  amount: number;
  maxUses: number;
  usedCount: number;
  active: boolean;
  note: string;
  expiresAt: string | null;
  createdAt: string;
}

const CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;

export function normalizePromoCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

export function isValidPromoCode(raw: string): boolean {
  return CODE_RE.test(normalizePromoCode(raw));
}

/** DDL idempotente (appelée au démarrage, comme les autres tables d'admin). */
export async function ensurePromoSchema(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS promo_codes (
      id serial PRIMARY KEY,
      code text NOT NULL UNIQUE,
      amount double precision NOT NULL DEFAULT 0,
      max_uses integer NOT NULL DEFAULT 0,
      used_count integer NOT NULL DEFAULT 0,
      active boolean NOT NULL DEFAULT true,
      note text NOT NULL DEFAULT '',
      expires_at timestamp,
      created_by integer,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS promo_redemptions (
      id serial PRIMARY KEY,
      code_id integer NOT NULL,
      user_id integer NOT NULL,
      amount double precision NOT NULL,
      created_at timestamp NOT NULL DEFAULT now(),
      UNIQUE (code_id, user_id)
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS promo_redemptions_user_idx ON promo_redemptions (user_id, created_at DESC)
  `);
}

function rowToCode(r: Record<string, unknown>): PromoCode {
  return {
    id: Number(r.id),
    code: String(r.code),
    amount: Number(r.amount ?? 0),
    maxUses: Number(r.max_uses ?? 0),
    usedCount: Number(r.used_count ?? 0),
    active: Boolean(r.active),
    note: String(r.note ?? ""),
    expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
  };
}

export async function listPromoCodes(): Promise<PromoCode[]> {
  const res = await db.execute(sql`
    SELECT id, code, amount, max_uses, used_count, active, note, expires_at, created_at
    FROM promo_codes ORDER BY created_at DESC LIMIT 300
  `);
  return (res.rows as Array<Record<string, unknown>>).map(rowToCode);
}

export interface CreatePromoInput {
  code: string;
  amount: number;
  maxUses: number;
  note: string;
  expiresAt: string | null;
}

export function validateCreatePromo(input: CreatePromoInput): string | null {
  if (!isValidPromoCode(input.code)) {
    return "Code invalide : 3 à 32 caractères, lettres majuscules, chiffres et tirets";
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 5_000) {
    return "Montant invalide (entre 0,01 et 5000)";
  }
  if (!Number.isInteger(input.maxUses) || input.maxUses < 0 || input.maxUses > 100_000) {
    return "Nombre d'utilisations invalide (0 = illimité)";
  }
  if (input.expiresAt) {
    const t = Date.parse(input.expiresAt);
    if (!Number.isFinite(t)) return "Date d'expiration invalide";
  }
  return null;
}

export async function createPromoCode(
  input: CreatePromoInput,
  actorId: number
): Promise<PromoCode> {
  const code = normalizePromoCode(input.code);
  const res = await db.execute(sql`
    INSERT INTO promo_codes (code, amount, max_uses, note, expires_at, created_by)
    VALUES (${code}, ${input.amount}, ${input.maxUses}, ${input.note}, ${input.expiresAt}::timestamptz, ${actorId})
    ON CONFLICT (code) DO UPDATE SET
      amount = EXCLUDED.amount,
      max_uses = EXCLUDED.max_uses,
      note = EXCLUDED.note,
      expires_at = EXCLUDED.expires_at,
      active = true
    RETURNING id, code, amount, max_uses, used_count, active, note, expires_at, created_at
  `);
  return rowToCode(res.rows[0] as Record<string, unknown>);
}

export async function setPromoActive(id: number, active: boolean): Promise<boolean> {
  const res = await db.execute(
    sql`UPDATE promo_codes SET active = ${active} WHERE id = ${id} RETURNING id`
  );
  return (res.rows?.length ?? 0) > 0;
}

export async function deletePromoCode(id: number): Promise<boolean> {
  const res = await db.execute(sql`DELETE FROM promo_codes WHERE id = ${id} RETURNING id`);
  return (res.rows?.length ?? 0) > 0;
}

export type RedeemResult =
  | { ok: true; amount: number; balance: number; code: string }
  | { ok: false; error: string };

/**
 * Utilisation d'un code par un joueur : crédit immédiat, atomique.
 * Le verrou `FOR UPDATE` empêche deux utilisations simultanées de dépasser la limite.
 */
export async function redeemPromoCode(userId: number, rawCode: string): Promise<RedeemResult> {
  const code = normalizePromoCode(rawCode);
  if (!isValidPromoCode(code)) return { ok: false, error: "Code invalide" };

  try {
    return await db.transaction(async (tx) => {
      const found = await tx.execute(
        sql`SELECT id, code, amount, max_uses, used_count, active, expires_at
            FROM promo_codes WHERE code = ${code} FOR UPDATE`
      );
      const row = found.rows?.[0] as
        | {
            id: number;
            code: string;
            amount: number;
            max_uses: number;
            used_count: number;
            active: boolean;
            expires_at: string | null;
          }
        | undefined;

      if (!row) return { ok: false as const, error: "Ce code n'existe pas" };
      if (!row.active) return { ok: false as const, error: "Ce code n'est plus actif" };
      if (row.expires_at && Date.parse(String(row.expires_at)) < Date.now()) {
        return { ok: false as const, error: "Ce code a expiré" };
      }
      if (Number(row.max_uses) > 0 && Number(row.used_count) >= Number(row.max_uses)) {
        return { ok: false as const, error: "Ce code a atteint sa limite d'utilisation" };
      }

      const already = await tx.execute(
        sql`SELECT 1 FROM promo_redemptions WHERE code_id = ${row.id} AND user_id = ${userId} LIMIT 1`
      );
      if ((already.rows?.length ?? 0) > 0) {
        return { ok: false as const, error: "Tu as déjà utilisé ce code" };
      }

      const amount = roundEurPivot(Number(row.amount));
      if (!(amount > 0)) {
        return { ok: false as const, error: "Ce code n'est plus valide" };
      }

      const userLock = await tx.execute(
        sql`SELECT id FROM app_user WHERE id = ${userId} FOR UPDATE`
      );
      if ((userLock.rows?.length ?? 0) === 0) {
        return { ok: false as const, error: "Compte introuvable" };
      }

      // Mouvement de solde (source de vérité comptable) + crédit du joueur.
      await tx.insert(walletAdjustments).values({
        userId,
        amount,
        reason: `Code promo ${row.code}`,
      });
      const credited = await tx.execute(
        sql`UPDATE app_user SET balance = ROUND((balance + ${amount})::numeric, 6)::float8 WHERE id = ${userId} RETURNING balance`
      );
      const balance = roundEurPivot(
        Number((credited.rows?.[0] as { balance?: number } | undefined)?.balance ?? 0)
      );

      await tx.execute(
        sql`INSERT INTO promo_redemptions (code_id, user_id, amount) VALUES (${row.id}, ${userId}, ${amount})`
      );
      await tx.execute(
        sql`UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ${row.id}`
      );

      return { ok: true as const, amount, balance, code: row.code };
    });
  } catch (err) {
    // Contrainte unique = double clic ou double requête : on refuse proprement.
    const message = err instanceof Error ? err.message : "";
    if (message.includes("promo_redemptions")) {
      return { ok: false, error: "Tu as déjà utilisé ce code" };
    }
    throw err;
  }
}
