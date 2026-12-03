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
    if (row.has_app_user) {
      try {
        const data = await client.query(`
          SELECT
            (SELECT count(*)::int FROM "app_user") AS users,
            (SELECT count(*)::int FROM "app_user" WHERE "role" = 'admin') AS admins,
            (SELECT count(*)::int FROM "app_user" WHERE lower("email") = 'demo@pulse.app') AS demo,
            (SELECT count(*)::int FROM "matches") AS matches,
            (SELECT count(*)::int FROM "prediction_questions") AS questions,
            (SELECT count(*)::int FROM "bets") AS bets,
            (SELECT count(*)::int FROM "deposits") AS deposits
        `);
        const d = data.rows[0] || {};
        console.log(
          `[db-check] data · joueurs=${d.users} · admins=${d.admins} · compte démo=${d.demo} · ` +
            `matchs=${d.matches} · pronostics=${d.questions} · paris=${d.bets} · dépôts=${d.deposits}`
        );
        const archive = await client.query(
          `SELECT "value" FROM "admin_settings" WHERE "setting_key" = 'history_archive_status_v1'`
        );
        const a = archive.rows[0] && archive.rows[0].value;
        if (a && typeof a === "object") {
          const restant = Object.entries(a.remaining || {})
            .map(([t, n]) => `${t}=${n}`)
            .join(" ");
          console.log(
            `[db-check] archivage R2 · ${new Date(a.at).toISOString()} · ${a.totalRows} ligne(s) archivée(s)` +
              ` · rétention ${a.retentionDays} j${restant ? ` · restant ${restant}` : ""}`
          );
        } else {
          console.log("[db-check] archivage R2 · aucun passage encore exécuté");
        }
        const sizes = await client.query(`
          SELECT relname AS name,
                 n_live_tup::bigint AS rows,
                 pg_total_relation_size(relid)::bigint AS bytes,
                 CASE WHEN n_live_tup > 0
                      THEN round(pg_total_relation_size(relid)::numeric / n_live_tup)::bigint
                      ELSE 0 END AS per_row
            FROM pg_stat_user_tables
           ORDER BY pg_total_relation_size(relid) DESC
           LIMIT 5
        `);
        const kb = (n) => `${Math.max(1, Math.round(Number(n) / 1024))} Ko`;
        console.log(
          "[db-check] tailles · " +
            sizes.rows
              .map((r) => `${r.name} ${r.rows} ligne(s) ${kb(r.bytes)} (${kb(r.per_row)}/ligne)`)
              .join(" · ")
        );
        const wide = await client.query(`
          SELECT count(*)::int AS n,
                 coalesce(avg(pg_column_size("markets")), 0)::int AS markets,
                 coalesce(avg(pg_column_size("events")), 0)::int AS events,
                 coalesce(avg(pg_column_size("real_stats")), 0)::int AS stats
            FROM "matches"
        `);
        const w = wide.rows[0] || {};
        console.log(
          `[db-check] json match · markets≈${w.markets} o · events≈${w.events} o · stats≈${w.stats} o` +
            ` · soit ≈${Math.round(((Number(w.markets) + Number(w.events)) * Number(w.n || 0)) / 1024)} Ko` +
            ` pour ${w.n} match(s) relus en entier`
        );

      try {
        const proj = await client.query(`
          SELECT "status"::text AS status, "source"::text AS source, count(*)::int AS n,
                 coalesce(sum(pg_column_size("events")), 0)::bigint AS events,
                 coalesce(sum(pg_column_size("tick_history")), 0)::bigint AS ticks,
                 coalesce(sum(pg_column_size("real_stats")), 0)::bigint AS stats,
                 coalesce(sum(pg_column_size("markets")), 0)::bigint AS markets
            FROM "matches"
           GROUP BY 1, 2
        `);
        let full = 0;
        let displayed = 0;
        for (const r of proj.rows) {
          const dropEvents = r.status === "live" ? 0 : Number(r.events) + Number(r.ticks);
          const dropReal = r.source === "manual" ? 0 : Number(r.stats) + Number(r.markets);
          full += Number(r.events) + Number(r.ticks) + Number(r.stats) + Number(r.markets);
          displayed += dropEvents + dropReal;
        }
        console.log(
          `[db-check] projection · JSON lourds relus ${kb(full)} par réconciliation` +
            ` · évités ${kb(displayed)} (${full > 0 ? Math.round((displayed / full) * 100) : 0} %)` +
            ` · projection légère = ${kb(full - displayed)}`
        );
      } catch (err) {
        console.log(`[db-check] projection · illisible · ${err instanceof Error ? err.message : String(err)}`);
      }
      try {
        const days = Math.min(
          3650,
          Math.max(30, Math.round(Number(process.env.MATCH_EVENTS_RETENTION_DAYS) || 120))
        );
        const old = await client.query(
          `SELECT count(*)::int AS n,
                  coalesce(sum(pg_column_size("events") + pg_column_size("tick_history")
                             + pg_column_size("real_stats") + pg_column_size("scripted_events")), 0)::bigint AS bytes
             FROM "matches"
            WHERE "status" = 'finished'
              AND coalesce("finished_at", "starts_at") < now() - make_interval(days => $1::int)`,
          [days]
        );
        const r = old.rows[0] || {};
        console.log(
          `[db-check] matchs \u00b7 chronologie conserv\u00e9e ${days} j \u00b7 ${r.n || 0} match(s) plus ancien(s)` +
            ` \u00b7 ${kb(Number(r.bytes || 0))} de JSON \u00e0 lib\u00e9rer`
        );
      } catch (err) {
        console.log(`[db-check] matchs \u00b7 illisible \u00b7 ${err instanceof Error ? err.message : String(err)}`);
      }
      } catch (err) {
        console.log(`[db-check] data · illisible · ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    console.log(`[db-check] ÉCHEC · ${hostOf(url)} · ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

main()
  .catch((err) => console.log(`[db-check] ÉCHEC · ${err instanceof Error ? err.message : String(err)}`))
  .finally(() => process.exit(0));
