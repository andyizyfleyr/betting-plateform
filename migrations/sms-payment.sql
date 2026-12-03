-- Paiement par SMS (Bénin) — migration de référence.
-- En production, cette migration est appliquée automatiquement et de façon
-- idempotente par `ensureSmsPaymentSchema()` (src/lib/sms-payment/schema.ts),
-- appelée depuis `ensureSeeded()`. Ce fichier ne sert qu'à la reprise manuelle
-- ou à l'inspection du schéma exact.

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
);

CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_ref_idx" ON "sms_payments" ("ref");
CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_txn_unique"
  ON "sms_payments" ("client_txn_ref") WHERE "client_txn_ref" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "sms_payments_idem_unique"
  ON "sms_payments" ("idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "sms_payments_user_idx"
  ON "sms_payments" ("user_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "sms_payments_status_idx"
  ON "sms_payments" ("status", "created_at" DESC);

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
);

CREATE UNIQUE INDEX IF NOT EXISTS "sms_inbox_hash_idx" ON "sms_inbox" ("sms_hash");
CREATE INDEX IF NOT EXISTS "sms_inbox_created_idx" ON "sms_inbox" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "sms_inbox_match_idx" ON "sms_inbox" ("match_result", "created_at" DESC);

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
);
