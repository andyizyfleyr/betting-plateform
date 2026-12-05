import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Marqueur de migration « journal d'audit ». Posé dans `admin_settings` une fois
 * la table créée : les démarrages suivants ne rejouent aucune DDL.
 */
const AUDIT_SCHEMA_MARKER_KEY = "admin_audit_v1";

let ensured = false;

/**
 * Création idempotente de la table `admin_audit_log`.
 *
 * Appelée par `ensureSeeded()` juste avant le fast-path : une base déjà
 * migrée ne paie qu'UNE requête `SELECT EXISTS`, et une base neuve reçoit la
 * table sans passer par `drizzle-kit push`.
 */
export async function ensureAdminAuditSchema(): Promise<void> {
  if (ensured) return;
  try {
    const check = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM "admin_settings" WHERE "setting_key" = ${AUDIT_SCHEMA_MARKER_KEY}
      ) AS done
    `);
    const done = (check.rows?.[0] as { done?: boolean } | undefined)?.done;
    if (done) {
      ensured = true;
      return;
    }
  } catch {
    // `admin_settings` absente (base vierge) : la création complète s'en occupe.
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "admin_audit_log" (
      "id" serial PRIMARY KEY NOT NULL,
      "actor_id" integer NOT NULL,
      "actor_label" text NOT NULL DEFAULT '',
      "action" text NOT NULL,
      "target_type" text NOT NULL DEFAULT '',
      "target_id" text NOT NULL DEFAULT '',
      "summary" text NOT NULL DEFAULT '',
      "details" jsonb,
      "created_at" timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "admin_audit_log_created_idx"
      ON "admin_audit_log" ("created_at" DESC)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "admin_audit_log_actor_idx"
      ON "admin_audit_log" ("actor_id", "created_at" DESC)
  `);

  await db.execute(sql`
    INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
    VALUES (${AUDIT_SCHEMA_MARKER_KEY}, jsonb_build_object('ready', true), now())
    ON CONFLICT ("setting_key") DO NOTHING
  `);

  ensured = true;
}
