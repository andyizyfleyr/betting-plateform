#!/usr/bin/env node
// Supprime le compte de démonstration historique (`demo@pulse.app`) et ses données :
// ce compte avait un mot de passe public et un solde fictif, il ne doit pas exister
// sur une base de production. Idempotent (marqueur `demo_purge_v1`), ne fait jamais
// échouer le build, n'affiche jamais l'URL ni le mot de passe.
const { Client } = require("pg");

const MANAGED = /supabase\.co|pooler\.supabase\.com|neon\.tech|prisma\.io|render\.com|railway\.app/i;
const MARKER = "demo_purge_v1";
const DEMO_EMAIL = "demo@pulse.app";
const TABLES = [
  "bet_disputes",
  "bets",
  "combo_bets",
  "prediction_bets",
  "deposits",
  "withdrawals",
  "wallet_adjustments",
  "password_reset_tokens",
];

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "inconnu";
  }
}

async function main() {
  const url = (process.env.DATABASE_URL || "").trim();
  if (!url) {
    console.log("[db-purge] DATABASE_URL absente dans cet environnement");
    return;
  }
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
    ...(MANAGED.test(url) ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  try {
    await client.connect();
    const marker = await client.query(
      `SELECT EXISTS (SELECT 1 FROM "admin_settings" WHERE "setting_key" = $1) AS done`,
      [MARKER]
    );
    if (marker.rows[0]?.done) {
      console.log("[db-purge] déjà fait · compte démo absent");
      return;
    }

    const demo = await client.query(`SELECT "id" FROM "app_user" WHERE lower("email") = $1`, [
      DEMO_EMAIL,
    ]);
    const ids = demo.rows.map((r) => r.id);
    if (!ids.length) {
      await client.query(
        `INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
         VALUES ($1, jsonb_build_object('ready', true), now())
         ON CONFLICT ("setting_key") DO NOTHING`,
        [MARKER]
      );
      console.log("[db-purge] rien à supprimer · compte démo inexistant");
      return;
    }

    let deleted = 0;
    for (const table of TABLES) {
      try {
        const res = await client.query(`DELETE FROM "${table}" WHERE "user_id" = ANY($1::int[])`, [ids]);
        deleted += res.rowCount || 0;
      } catch {
        // Table absente ou sans colonne user_id : on continue.
      }
    }
    const removed = await client.query(`DELETE FROM "app_user" WHERE "id" = ANY($1::int[])`, [ids]);
    deleted += removed.rowCount || 0;
    await client.query(
      `INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
       VALUES ($1, jsonb_build_object('ready', true), now())
       ON CONFLICT ("setting_key") DO NOTHING`,
      [MARKER]
    );
    console.log(`[db-purge] OK · ${hostOf(url)} · ${deleted} ligne(s) de démonstration supprimée(s)`);
  } catch (err) {
    console.log(`[db-purge] ignoré · ${hostOf(url)} · ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

main()
  .catch((err) => console.log(`[db-purge] ignoré · ${err instanceof Error ? err.message : String(err)}`))
  .finally(() => process.exit(0));
