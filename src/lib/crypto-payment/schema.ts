import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Marqueur de migration « dépôt USDT (TRON) ». Posé dans `admin_settings` une
 * fois les tables créées : les démarrages suivants ne rejouent aucune DDL.
 * Incrémenter la valeur (`_v2`) si une colonne est ajoutée plus tard.
 */
const CRYPTO_SCHEMA_MARKER_KEY = "crypto_payment_v1";

let ensured = false;

/**
 * Création idempotente des quatre tables du dépôt USDT.
 *
 * Appelée par `ensureSeeded()` (juste avant le fast-path), donc :
 * - une base neuve est migrée automatiquement au premier démarrage ;
 * - une base déjà migrée ne paie qu'UNE requête `SELECT EXISTS` ;
 * - aucune dépendance à `drizzle-kit push` en production.
 *
 * Le SQL est strictement équivalent à `migrations/crypto-deposits.sql`,
 * version rejouable manuellement / en préproduction.
 */
export async function ensureCryptoPaymentSchema(): Promise<void> {
  if (ensured) return;
  try {
    const check = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM "admin_settings" WHERE "setting_key" = ${CRYPTO_SCHEMA_MARKER_KEY}
      ) AS done
    `);
    const done = (check.rows?.[0] as { done?: boolean } | undefined)?.done;
    if (done) {
      ensured = true;
      return;
    }
  } catch {
    // `admin_settings` absente (base vierge) : on passe par la création complète.
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "crypto_deposits" (
      "id" serial PRIMARY KEY NOT NULL,
      "ref" text NOT NULL,
      "user_id" integer NOT NULL REFERENCES "app_user"("id"),
      "network" text DEFAULT 'TRON' NOT NULL,
      "token" text DEFAULT 'USDT' NOT NULL,
      "contract_address" text NOT NULL,
      "receiving_address" text NOT NULL,
      "expected_amount_micro" bigint NOT NULL,
      "expected_amount_usdt" double precision NOT NULL,
      "rate_eur_per_usdt" double precision NOT NULL,
      "amount_eur" double precision NOT NULL,
      "received_amount_micro" bigint,
      "credited_amount_eur" double precision,
      "status" text DEFAULT 'awaiting_transfer' NOT NULL,
      "tx_hash" text,
      "from_address" text,
      "block_number" integer,
      "confirmations" integer,
      "attempts" integer DEFAULT 0 NOT NULL,
      "fail_code" text,
      "fail_reason" text,
      "deposit_id" integer,
      "idempotency_key" text,
      "expires_at" timestamp NOT NULL,
      "verified_at" timestamp,
      "credited_at" timestamp,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_ref_idx"
      ON "crypto_deposits" ("ref")
  `);
  // Un TXID ne peut être rattaché qu'à une seule demande, garanti par la base.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_tx_unique"
      ON "crypto_deposits" ("tx_hash")
      WHERE "tx_hash" IS NOT NULL
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_idem_unique"
      ON "crypto_deposits" ("user_id", "idempotency_key")
      WHERE "idempotency_key" IS NOT NULL
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "crypto_deposits_user_idx"
      ON "crypto_deposits" ("user_id", "created_at" DESC)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "crypto_deposits_status_idx"
      ON "crypto_deposits" ("status", "expires_at")
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "crypto_blockchain_events" (
      "id" serial PRIMARY KEY NOT NULL,
      "tx_hash" text NOT NULL,
      "network" text DEFAULT 'TRON' NOT NULL,
      "block_number" integer,
      "block_timestamp" timestamp,
      "from_address" text,
      "to_address" text,
      "contract_address" text,
      "amount_micro" bigint,
      "token_symbol" text DEFAULT 'USDT' NOT NULL,
      "confirmed" integer DEFAULT 0 NOT NULL,
      "raw" jsonb,
      "crypto_deposit_id" integer,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "crypto_blockchain_events_tx_idx"
      ON "crypto_blockchain_events" ("tx_hash")
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "crypto_blockchain_events_deposit_idx"
      ON "crypto_blockchain_events" ("crypto_deposit_id")
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "crypto_ledger_entries" (
      "id" serial PRIMARY KEY NOT NULL,
      "crypto_deposit_id" integer NOT NULL,
      "user_id" integer NOT NULL,
      "deposit_id" integer,
      "tx_hash" text NOT NULL,
      "amount_micro" bigint NOT NULL,
      "rate_eur_per_usdt" double precision NOT NULL,
      "amount_eur" double precision NOT NULL,
      "bonus_eur" double precision DEFAULT 0 NOT NULL,
      "balance_after" double precision,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  // Écriture comptable unique par dépôt : la base interdit le double crédit.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "crypto_ledger_entries_deposit_uniq"
      ON "crypto_ledger_entries" ("crypto_deposit_id")
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "crypto_ledger_entries_user_idx"
      ON "crypto_ledger_entries" ("user_id", "created_at" DESC)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "crypto_deposit_events" (
      "id" serial PRIMARY KEY NOT NULL,
      "crypto_deposit_id" integer NOT NULL,
      "user_id" integer NOT NULL,
      "event_type" text NOT NULL,
      "from_status" text,
      "to_status" text,
      "details" jsonb,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "crypto_deposit_events_deposit_idx"
      ON "crypto_deposit_events" ("crypto_deposit_id", "created_at")
  `);

  await db.execute(sql`
    INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
    VALUES (${CRYPTO_SCHEMA_MARKER_KEY}, jsonb_build_object('ready', true), now())
    ON CONFLICT ("setting_key") DO NOTHING
  `);

  ensured = true;
}
