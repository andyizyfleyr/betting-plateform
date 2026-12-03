/**
 * Migration de base à base : copie TOUTES les données d'une base PostgreSQL
 * (Prisma Postgres, Neon, Supabase, local…) vers une autre.
 *
 * Le schéma de la base cible n'a pas besoin d'exister : le script installe
 * d'abord les tables avec le bootstrap de l'application (`ensureSeeded`),
 * puis recopie les données table par table, dans l'ordre des clés étrangères.
 *
 * Usage :
 *   npx tsx scripts/db-migrate.ts <URL_SOURCE> <URL_CIBLE>
 *   npx tsx scripts/db-migrate.ts <URL_SOURCE> <URL_CIBLE> --no-truncate
 *
 * Ou via les variables SOURCE_DATABASE_URL / TARGET_DATABASE_URL.
 *
 * Options :
 *   --no-truncate   ne vide pas la cible (les lignes déjà présentes sont conservées,
 *                   les conflits sont ignorés). Par défaut la cible est vidée.
 *   --tables=a,b    ne copie que ces tables.
 *   --dry-run       affiche le plan sans écrire.
 */

import { Pool } from "pg";

type Column = { name: string; dataType: string };

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function isPostgresUrl(value: string | undefined): value is string {
  return !!value && /^postgres(?:ql)?:\/\//i.test(value.trim());
}

function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return "?";
  }
}

function poolFor(url: string): Pool {
  return new Pool({
    connectionString: url,
    max: 2,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
    ...(/(neon\.tech|supabase\.co|prisma\.io|render\.com)/i.test(url) &&
    !/sslmode=/i.test(url)
      ? { ssl: { rejectUnauthorized: false } }
      : {}),
  });
}

async function listTables(pool: Pool): Promise<string[]> {
  const res = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  );
  return res.rows.map((r) => r.table_name);
}

async function listColumns(pool: Pool, table: string): Promise<Column[]> {
  const res = await pool.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [table]
  );
  return res.rows.map((r) => ({ name: r.column_name, dataType: r.data_type }));
}

function quoteIdent(name: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Identifiant invalide: ${name}`);
  return `"${name}"`;
}

async function countRows(pool: Pool, table: string): Promise<number> {
  const res = await pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${quoteIdent(table)}`);
  return Number(res.rows[0]?.n ?? 0);
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const positional = args.filter((a) => !a.startsWith("--"));
  const tablesFlag = args.find((a) => a.startsWith("--tables="))?.slice("--tables=".length);

  const sourceUrl = positional[0] ?? process.env.SOURCE_DATABASE_URL;
  const targetUrl = positional[1] ?? process.env.TARGET_DATABASE_URL;

  if (!isPostgresUrl(sourceUrl)) fail("URL source manquante ou invalide (postgresql://…)");
  if (!isPostgresUrl(targetUrl)) fail("URL cible manquante ou invalide (postgresql://…)");
  if (sourceUrl.trim() === targetUrl.trim()) fail("Les deux URL sont identiques");

  const truncate = !flags.has("--no-truncate");
  const dryRun = flags.has("--dry-run");
  const only = tablesFlag ? tablesFlag.split(",").map((t) => t.trim()).filter(Boolean) : null;

  console.log(`\n→ Source : ${hostOf(sourceUrl)}`);
  console.log(`→ Cible  : ${hostOf(targetUrl)}`);
  console.log(`→ Mode   : ${truncate ? "remplacement (cible vidée)" : "ajout (cible conservée)"}${dryRun ? " · simulation" : ""}\n`);

  // 1. La source doit répondre : sinon on s'arrête tout de suite avec un message clair.
  const source = poolFor(sourceUrl.trim());
  try {
    await source.query("SELECT 1");
  } catch (err) {
    await source.end().catch(() => undefined);
    fail(
      `La base source est injoignable : ${err instanceof Error ? err.message : String(err)}\n` +
        `  → Vérifie le quota de l'hébergeur (Prisma Postgres) ou relance plus tard.`
    );
  }

  const sourceTables = await listTables(source);
  if (!sourceTables.length) {
    await source.end().catch(() => undefined);
    fail("La base source ne contient aucune table.");
  }
  console.log(`Source : ${sourceTables.length} table(s) détectée(s)`);

  const selected = only ? sourceTables.filter((t) => only.includes(t)) : sourceTables;
  const columnsByTable = new Map<string, Column[]>();
  for (const table of selected) columnsByTable.set(table, await listColumns(source, table));

  if (dryRun) {
    for (const table of selected) {
      console.log(`  · ${table} : ${await countRows(source, table)} ligne(s)`);
    }
    await source.end().catch(() => undefined);
    console.log("\nSimulation terminée, aucune écriture effectuée.\n");
    return;
  }

  // 2. Schéma sur la cible : on réutilise le bootstrap de l'application.
  process.env.DATABASE_URL = targetUrl.trim();
  console.log("Création du schéma sur la cible…");
  const { ensureSeeded } = await import("../src/db/seed");
  await ensureSeeded();
  console.log("Schéma prêt.");

  const target = poolFor(targetUrl.trim());
  await target.query("SELECT 1");
  const targetTables = new Set(await listTables(target));
  const missing = selected.filter((t) => !targetTables.has(t));
  if (missing.length) {
    await source.end().catch(() => undefined);
    await target.end().catch(() => undefined);
    fail(`Tables absentes de la cible après bootstrap : ${missing.join(", ")}`);
  }

  // 3. Vidage optionnel de la cible (une seule instruction : les clés étrangères suivent).
  if (truncate && selected.length) {
    const list = selected.map(quoteIdent).join(", ");
    await target.query(`TRUNCATE ${list} CASCADE`);
    console.log(`Cible vidée (${selected.length} tables).`);
  }

  // 4. Copie table par table, avec passes successives pour respecter les clés étrangères.
  const batchSize = 500;
  const copied = new Map<string, number>();
  const errors = new Map<string, string>();
  let pending = [...selected];
  let pass = 0;

  while (pending.length && pass < 4) {
    pass += 1;
    const failed: string[] = [];
    for (const table of pending) {
      const columns = columnsByTable.get(table) ?? [];
      if (!columns.length) continue;
      const columnList = columns.map((c) => quoteIdent(c.name)).join(", ");
      const orderBy = columns.some((c) => c.name === "id")
        ? quoteIdent("id")
        : columns.map((c) => quoteIdent(c.name)).join(", ");

      let offset = 0;
      let inserted = copied.get(table) ?? 0;
      try {
        for (;;) {
          const rows = (
            await source.query(`SELECT * FROM ${quoteIdent(table)} ORDER BY ${orderBy} LIMIT $1 OFFSET $2`, [
              batchSize,
              offset,
            ])
          ).rows as Array<Record<string, unknown>>;
          if (!rows.length) break;
          const placeholders = rows
            .map(
              (_, r) =>
                `(${columns.map((__, c) => `$${r * columns.length + c + 1}`).join(", ")})`
            )
            .join(", ");
          const values = rows.flatMap((row) =>
            columns.map((c) => {
              const value = row[c.name];
              if (value !== null && typeof value === "object" && !(value instanceof Date)) {
                return c.dataType.startsWith("json") || Array.isArray(value)
                  ? JSON.stringify(value)
                  : value;
              }
              return value;
            })
          );
          await target.query(
            `INSERT INTO ${quoteIdent(table)} (${columnList}) VALUES ${placeholders} ON CONFLICT DO NOTHING`,
            values
          );
          inserted += rows.length;
          offset += rows.length;
          if (rows.length < batchSize) break;
        }
        copied.set(table, inserted);
        errors.delete(table);
        process.stdout.write(`\r  ✓ ${table} (${inserted} lignes)`.padEnd(70));
      } catch (err) {
        failed.push(table);
        errors.set(table, err instanceof Error ? err.message : String(err));
      }
    }
    pending = failed;
  }

  // 5. Séquences : sans ça, la première insertion après migration entrerait en conflit.
  for (const table of selected) {
    if (!columnsByTable.get(table)?.some((c) => c.name === "id")) continue;
    await target
      .query(
        `SELECT setval(pg_get_serial_sequence($1, 'id'), GREATEST((SELECT COALESCE(MAX("id"), 1) FROM ${quoteIdent(
          table
        )}), 1))`,
        [`public.${table}`]
      )
      .catch(() => undefined);
  }

  console.log("\n\nVérification des compteurs :");
  let mismatch = 0;
  for (const table of selected) {
    const [sourceCount, targetCount] = await Promise.all([
      countRows(source, table),
      countRows(target, table),
    ]);
    const ok = targetCount >= sourceCount;
    if (!ok) mismatch += 1;
    console.log(
      `  ${ok ? "✓" : "✖"} ${table.padEnd(26)} source ${String(sourceCount).padStart(7)} · cible ${String(
        targetCount
      ).padStart(7)}`
    );
  }

  await source.end().catch(() => undefined);
  await target.end().catch(() => undefined);

  if (pending.length) {
    console.error(`\n✖ Tables incomplètes : ${pending.join(", ")}`);
    for (const table of pending) console.error(`   ${table} : ${errors.get(table) ?? "erreur inconnue"}`);
  }
  if (mismatch) {
    console.error(`\n✖ ${mismatch} table(s) avec moins de lignes sur la cible — relance le script.`);
    process.exit(1);
  }

  console.log("\n✅ Migration terminée. Étape suivante : mettre DATABASE_URL (Vercel) sur l'URL Neon, puis redéployer.\n");
}

main().catch((err) => {
  console.error("\n✖ Migration interrompue :", err instanceof Error ? err.message : err);
  process.exit(1);
});
