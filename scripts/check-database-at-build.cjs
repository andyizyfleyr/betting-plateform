#!/usr/bin/env node
// Vérifie au build que la base active (DATABASE_URL) répond : host, base, nombre de tables.
// Lecture seule, n'affiche jamais l'URL ni le mot de passe, et ne fait jamais échouer le build.
const { Client } = require("pg");

const MANAGED = /supabase\.co|pooler\.supabase\.com|neon\.tech|prisma\.io|render\.com|railway\.app/i;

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
    console.log("[db-check] DATABASE_URL absente dans cet environnement");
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
    const info = await client.query(`
      SELECT current_database() AS database, current_setting('server_version') AS version,
             (SELECT count(*)::int FROM information_schema.tables
               WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS tables,
             (SELECT count(*)::int FROM information_schema.tables
               WHERE table_schema = 'public' AND table_name = 'app_user') AS has_app_user
    `);
    const row = info.rows[0] || {};
    console.log(
      `[db-check] OK · ${hostOf(url)} · ${row.database} · PostgreSQL ${row.version} · ${row.tables} table(s)` +
        (row.has_app_user ? " · schéma Pulse présent" : " · schéma Pulse absent (il sera créé au 1er appel)")
    );
  } catch (err) {
    console.log(`[db-check] ÉCHEC · ${hostOf(url)} · ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

main()
  .catch((err) => console.log(`[db-check] ÉCHEC · ${err instanceof Error ? err.message : String(err)}`))
  .finally(() => process.exit(0));
