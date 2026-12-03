import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Marqueur de migration « paiement par SMS ». Posé dans `admin_settings` une fois
 * les tables créées : les démarrages suivants ne rejouent aucune DDL.
 * Incrémenter la valeur (`_v2`) si une colonne est ajoutée plus tard.
 */
const SMS_SCHEMA_MARKER_KEY = "sms_payment_v1";

let ensured = false;

/**
 * Création idempotente des trois tables du paiement par SMS.
 *
 * Appelée par `ensureSeeded()` (juste avant le fast-path), donc :
 * - une base neuve est migrée automatiquement au premier démarrage ;
 * - une base déjà migrée ne paie qu'UNE requête `SELECT EXISTS` ;
 * - aucune dépendance à `drizzle-kit push` en production.
 */
export async function ensureSmsPaymentSchema(): Promise<void> {
  if (ensured) return;
  try {
    const check = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM "admin_settings" WHERE "setting_key" = ${SMS_SCHEMA_MARKER_KEY}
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
    CREATE TABLE IF NOT EXISTS "sms_payments" (
      "id" serial PRIMARY KEY NOT NULL,
      "ref" text NOT NULL,
      "user_id" integer NOT NULL,
      "operator" text NOT NULL,
      "pay_to_number" text NOT NULL,
      "ussd_code" text NOT NULL,
      "amount_local" integer NOT NULL,
      "currency" text DEFAULT 'XOF' NOT NULL,
      "amount_eur" double precision NOT NULL,
      "status" text DEFAULT 'awaiting_transfer' NOT NULL,
      "client_txn_ref" text,
      "client_declared_amount" integer,
      "sms_id" integer,
      "deposit_id" integer,
      "attempts" integer DEFAULT 0 NOT NULL,
      "fail_reason" text,
      "reviewed_by" integer,
      "review_note" text,
      "idempotency_key" text,
      "expires_at" timestamp NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_ref_idx" ON "sms_payments" ("ref")
  `);
  // Un ID de transaction ne peut servir qu'une seule fois, garanti par la base.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_txn_unique"
      ON "sms_payments" ("client_txn_ref")
      WHERE "client_txn_ref" IS NOT NULL
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_idem_unique"
      ON "sms_payments" ("idempotency_key")
      WHERE "idempotency_key" IS NOT NULL
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "sms_payments_user_idx"
      ON "sms_payments" ("user_id", "created_at" DESC)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "sms_payments_status_idx"
      ON "sms_payments" ("status", "created_at" DESC)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "sms_inbox" (
      "id" serial PRIMARY KEY NOT NULL,
      "sms_hash" text NOT NULL,
      "device_id" text NOT NULL,
      "sender" text NOT NULL,
      "body" text NOT NULL,
      "received_at" timestamp NOT NULL,
      "parsed_operator" text,
      "parsed_kind" text,
      "parsed_amount" integer,
      "parsed_txn_ref" text,
      "parsed_sender_name" text,
      "parsed_sender_phone" text,
      "parse_status" text DEFAULT 'unrecognized' NOT NULL,
      "matched_payment_id" integer,
      "match_result" text,
      "match_note" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS "sms_inbox_hash_idx" ON "sms_inbox" ("sms_hash")
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "sms_inbox_created_idx"
      ON "sms_inbox" ("created_at" DESC)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "sms_inbox_match_idx"
      ON "sms_inbox" ("match_result", "created_at" DESC)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "sms_devices" (
      "device_id" text PRIMARY KEY NOT NULL,
      "label" text,
      "app_version" text,
      "battery_level" integer,
      "pending_count" integer DEFAULT 0 NOT NULL,
      "last_seen_at" timestamp DEFAULT now() NOT NULL,
      "last_sms_at" timestamp,
      "sms_count" integer DEFAULT 0 NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);

  await db.execute(sql`
    INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
    VALUES (${SMS_SCHEMA_MARKER_KEY}, jsonb_build_object('ready', true), now())
    ON CONFLICT ("setting_key") DO NOTHING
  `);

  ensured = true;
}
