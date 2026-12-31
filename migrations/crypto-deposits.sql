-- Dépôt USDT (TRON / TRC20) : demandes, événements blockchain, ledger, historique.
--
-- Version manuelle / préproduction du DDL appliqué automatiquement au premier
-- démarrage par `ensureCryptoPaymentSchema()` (src/lib/crypto-payment/schema.ts),
-- qui pose le marqueur `crypto_payment_v1` dans `admin_settings`.
-- Entièrement idempotent (IF NOT EXISTS) : rejouable sans risque.
-- Aucune table existante n'est modifiée ni supprimée.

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
);

CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_ref_idx"
  ON "crypto_deposits" ("ref");

-- Un TXID ne peut être rattaché qu'à une seule demande, garanti par la base.
CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_tx_unique"
  ON "crypto_deposits" ("tx_hash")
  WHERE "tx_hash" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "crypto_deposits_idem_unique"
  ON "crypto_deposits" ("user_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "crypto_deposits_user_idx"
  ON "crypto_deposits" ("user_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "crypto_deposits_status_idx"
  ON "crypto_deposits" ("status", "expires_at");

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
);

CREATE UNIQUE INDEX IF NOT EXISTS "crypto_blockchain_events_tx_idx"
  ON "crypto_blockchain_events" ("tx_hash");

CREATE INDEX IF NOT EXISTS "crypto_blockchain_events_deposit_idx"
  ON "crypto_blockchain_events" ("crypto_deposit_id");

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
);

-- Écriture comptable unique par dépôt : la base interdit le double crédit.
CREATE UNIQUE INDEX IF NOT EXISTS "crypto_ledger_entries_deposit_uniq"
  ON "crypto_ledger_entries" ("crypto_deposit_id");

CREATE INDEX IF NOT EXISTS "crypto_ledger_entries_user_idx"
  ON "crypto_ledger_entries" ("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "crypto_deposit_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "crypto_deposit_id" integer NOT NULL,
  "user_id" integer NOT NULL,
  "event_type" text NOT NULL,
  "from_status" text,
  "to_status" text,
  "details" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "crypto_deposit_events_deposit_idx"
  ON "crypto_deposit_events" ("crypto_deposit_id", "created_at");
