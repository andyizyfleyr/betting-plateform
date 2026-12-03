import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { db } from "@/db";
import { isPooledDatabaseUrl } from "@/db";

/** Nom de table autorisé (identifiant SQL simple, jamais d'entrée libre concaténée). */
const IDENT = /^[a-z][a-z0-9_]{0,62}$/;

export function assertTableName(name: string): string {
  if (!IDENT.test(name)) throw new Error("Nom de table invalide");
  return name;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
}

export interface TableInfo {
  name: string;
  /** Nombre de lignes exact. */
  rows: number;
  /** Taille disque (données + index) en octets. */
  sizeBytes: number;
  columns: ColumnInfo[];
  /** Colonne de date utilisable pour purger un historique (null si aucune). */
  timestampColumn: string | null;
}

export interface DatabaseInfo {
  host: string;
  database: string;
  serverVersion: string;
  usesPooler: boolean;
  sizeBytes: number;
  activeEnvKey: string | null;
  tables: TableInfo[];
}

function hostOf(connectionString: string): string {
  try {
    const u = new URL(connectionString);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return "inconnu";
  }
}

/** Inventaire complet : tables, lignes, taille, colonnes et colonne de date. */
export async function getDatabaseInfo(connectionString: string): Promise<DatabaseInfo> {
  const meta = await db.execute(sql`
    SELECT current_database() AS database, version() AS version,
           pg_database_size(current_database()) AS size
  `);
  const row = (meta.rows?.[0] ?? {}) as { database?: string; version?: string; size?: string };

  const tableRows = await db.execute(sql`
    SELECT c.relname AS name,
           c.reltuples::bigint AS estimate,
           pg_total_relation_size(c.oid) AS size
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `);

  const columnRows = await db.execute(sql`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `);

  const columnsByTable = new Map<string, ColumnInfo[]>();
  for (const raw of columnRows.rows as Array<Record<string, unknown>>) {
    const table = String(raw.table_name);
    const list = columnsByTable.get(table) ?? [];
    list.push({
      name: String(raw.column_name),
      dataType: String(raw.data_type),
      nullable: String(raw.is_nullable) === "YES",
    });
    columnsByTable.set(table, list);
  }

  const tables: TableInfo[] = [];
  for (const raw of tableRows.rows as Array<Record<string, unknown>>) {
    const name = String(raw.name);
    const columns = columnsByTable.get(name) ?? [];
    const timestampColumn =
      columns.find((c) => c.name === "placed_at" && c.dataType.startsWith("timestamp"))?.name ??
      columns.find((c) => c.name === "created_at" && c.dataType.startsWith("timestamp"))?.name ??
      columns.find((c) => c.name === "processed_at" && c.dataType.startsWith("timestamp"))?.name ??
      columns.find((c) => c.dataType.startsWith("timestamp"))?.name ??
      null;
    const counted = await db.execute(
      sql`SELECT COUNT(*)::bigint AS n FROM ${sql.identifier(name)}`
    );
    tables.push({
      name,
      rows: Number((counted.rows?.[0] as { n?: string } | undefined)?.n ?? 0),
      sizeBytes: Number(raw.size ?? 0),
      columns,
      timestampColumn,
    });
  }

  return {
    host: hostOf(connectionString),
    database: row.database ?? "?",
    serverVersion: String(row.version ?? "").split(" ").slice(0, 2).join(" "),
    usesPooler: isPooledDatabaseUrl(connectionString),
    sizeBytes: Number(row.size ?? 0),
    activeEnvKey: "DATABASE_URL",
    tables,
  };
}

/* ───────────────────────────── Sauvegarde ───────────────────────────── */

function sqlLiteral(value: unknown, dataType: string): string {
  if (value === null || value === undefined) return "NULL";
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value) || typeof value === "object") {
    return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
  }
  const text = String(value).replace(/'/g, "''");
  return dataType === "jsonb" || dataType === "json" ? `'${text}'::${dataType}` : `'${text}'`;
}

/**
 * Génère un dump SQL complet (structure des insertions + données) en flux,
 * table par table et par lots : la mémoire reste constante même sur une grosse base.
 */
export function streamSqlBackup(tables: TableInfo[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const batchSize = 500;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const push = (text: string) => controller.enqueue(encoder.encode(text));
      push(
        [
          "-- Sauvegarde Pulse Bet",
          `-- Générée le ${new Date().toISOString()}`,
          `-- Tables : ${tables.length}`,
          "-- Restauration : créer le schéma (application démarrée une fois sur la base cible),",
          "-- puis exécuter ce fichier ; les insertions ignorent les lignes déjà présentes.",
          "BEGIN;",
          "",
        ].join("\n")
      );

      for (const table of tables) {
        const name = assertTableName(table.name);
        const columns = table.columns.map((c) => c.name);
        if (!columns.length) continue;
        const columnList = columns.map((c) => `"${c}"`).join(", ");
        const orderBy =
          (columns.includes("id") ? `"id"` : columns.map((c) => `"${c}"`).join(", "));
        push(`-- ${name} (${table.rows} lignes)\n`);
        let offset = 0;
        for (;;) {
          const res = await db.execute(
            sql`SELECT * FROM ${sql.identifier(name)} ORDER BY ${sql.raw(orderBy)} LIMIT ${batchSize} OFFSET ${offset}`
          );
          const rows = res.rows as Array<Record<string, unknown>>;
          if (!rows.length) break;
          const values = rows
            .map(
              (r) =>
                `(${columns
                  .map((c) => sqlLiteral(r[c], table.columns.find((x) => x.name === c)?.dataType ?? "text"))
                  .join(", ")})`
            )
            .join(",\n  ");
          push(
            `INSERT INTO "${name}" (${columnList}) VALUES\n  ${values}\nON CONFLICT DO NOTHING;\n`
          );
          offset += rows.length;
          if (rows.length < batchSize) break;
        }
        push("\n");
      }

      push("COMMIT;\n");
      controller.close();
    },
  });
}

/* ───────────────────────────── Purge ───────────────────────────── */

/** Tables dont les données historiques peuvent être purgées sans casser la comptabilité. */
export const PURGEABLE_TABLES = new Set([
  "bets",
  "prediction_bets",
  "combo_bets",
  "deposits",
  "withdrawals",
  "wallet_adjustments",
  "idempotency_keys",
  "webhook_events",
  "saved_coupons",
  "password_reset_tokens",
  "bet_disputes",
]);

/** Purge une table entière (lignes supprimées = compteur renvoyé). */
export async function purgeTable(table: string): Promise<number> {
  const name = assertTableName(table);
  if (!PURGEABLE_TABLES.has(name)) throw new Error("Table protégée : suppression impossible");
  const res = await db.execute(sql`DELETE FROM ${sql.identifier(name)}`);
  return Number((res as unknown as { rowCount?: number }).rowCount ?? 0);
}

/** Purge l'historique antérieur à `days` jours sur la colonne de date de la table. */
export async function purgeTableBefore(
  table: string,
  column: string,
  days: number
): Promise<number> {
  const name = assertTableName(table);
  const col = assertTableName(column);
  if (!PURGEABLE_TABLES.has(name)) throw new Error("Table protégée : suppression impossible");
  if (!Number.isFinite(days) || days < 1) throw new Error("Ancienneté invalide");
  const res = await db.execute(
    sql`DELETE FROM ${sql.identifier(name)} WHERE ${sql.identifier(col)} < now() - make_interval(days => ${Math.floor(days)})`
  );
  return Number((res as unknown as { rowCount?: number }).rowCount ?? 0);
}

/**
 * Purge groupée de l'historique : réseaux de paris réglés, journaux techniques,
 * jetons et coupons expirés. Ne touche ni aux joueurs, ni aux soldes, ni aux réglages.
 */
export async function purgeAllHistory(days: number): Promise<Record<string, number>> {
  if (!Number.isFinite(days) || days < 1) throw new Error("Ancienneté invalide");
  const d = Math.floor(days);
  const results: Record<string, number> = {};
  const deletions: Array<{ table: string; query: ReturnType<typeof sql> }> = [
    {
      table: "bets",
      query: sql`DELETE FROM "bets" WHERE "status" <> 'pending' AND "placed_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "prediction_bets",
      query: sql`DELETE FROM "prediction_bets" WHERE "status" <> 'pending' AND "placed_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "combo_bets",
      query: sql`DELETE FROM "combo_bets" WHERE "status" <> 'pending' AND "placed_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "webhook_events",
      query: sql`DELETE FROM "webhook_events" WHERE "processed_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "idempotency_keys",
      query: sql`DELETE FROM "idempotency_keys" WHERE "created_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "saved_coupons",
      query: sql`DELETE FROM "saved_coupons" WHERE "created_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "password_reset_tokens",
      query: sql`DELETE FROM "password_reset_tokens" WHERE "created_at" < now() - make_interval(days => ${d})`,
    },
    {
      table: "bet_disputes",
      query: sql`DELETE FROM "bet_disputes" WHERE "created_at" < now() - make_interval(days => ${d})`,
    },
  ];
  for (const { table, query } of deletions) {
    const res = await db.execute(query);
    results[table] = Number((res as unknown as { rowCount?: number }).rowCount ?? 0);
  }
  return results;
}

/* ───────────────────────────── Transfert ───────────────────────────── */

export interface TransferResult {
  ok: boolean;
  error?: string;
  copied: Array<{ table: string; rows: number; error?: string }>;
  skipped: string[];
  targetHost: string;
}

function createTargetPool(url: string): Pool {
  return new Pool({
    connectionString: url,
    max: 2,
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
    ...(/supabase\.co|pooler\.supabase\.com/i.test(url) && !/uselibpqcompat=true/i.test(url)
      ? { ssl: { rejectUnauthorized: false } }
      : {}),
  });
}

/** Teste une URL sans rien écrire : renvoie la version, le nombre de tables de l'app. */
export async function testTargetDatabase(url: string): Promise<{
  ok: boolean;
  error?: string;
  host?: string;
  version?: string;
  tables?: number;
  hasSchema?: boolean;
}> {
  if (!/^postgres(?:ql)?:\/\//i.test(url.trim())) {
    return { ok: false, error: "L'URL doit commencer par postgres:// ou postgresql://" };
  }
  const pool = createTargetPool(url.trim());
  try {
    const version = await pool.query("SELECT version() AS v");
    const tables = await pool.query(
      `SELECT COUNT(*)::int AS n FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    const spot = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='app_user') AS ok`
    );
    return {
      ok: true,
      host: hostOf(url.trim()),
      version: String(version.rows[0]?.v ?? "").split(" ").slice(0, 2).join(" "),
      tables: Number(tables.rows[0]?.n ?? 0),
      hasSchema: Boolean(spot.rows[0]?.ok),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Connexion impossible" };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

/**
 * Copie les données de la base active vers une autre base PostgreSQL.
 * La base cible doit déjà posséder le schéma (application démarrée une fois dessus).
 */
export async function transferDatabase(
  targetUrl: string,
  options: { replace: boolean; tables?: string[]; budgetMs?: number }
): Promise<TransferResult> {
  const budgetMs = options.budgetMs ?? 45_000;
  const startedAt = Date.now();
  const url = targetUrl.trim();
  if (!/^postgres(?:ql)?:\/\//i.test(url)) {
    return { ok: false, error: "URL invalide", copied: [], skipped: [], targetHost: "?" };
  }

  const pool = createTargetPool(url);
  const copied: TransferResult["copied"] = [];
  const skipped: string[] = [];

  try {
    const existing = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
    );
    const targetTables = new Set(existing.rows.map((r) => r.table_name));

    const info = await getDatabaseInfo(process.env.DATABASE_URL ?? "");
    const requested = options.tables?.length
      ? info.tables.filter((t) => options.tables!.includes(t.name))
      : info.tables;
    const missing = requested.filter((t) => !targetTables.has(t.name)).map((t) => t.name);
    if (missing.length) {
      return {
        ok: false,
        error: `La base cible n'a pas encore le schéma (tables manquantes : ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? "…" : ""}). Démarre l'application une fois sur cette base pour créer les tables.`,
        copied,
        skipped: requested.map((t) => t.name),
        targetHost: hostOf(url),
      };
    }

    if (options.replace && requested.length) {
      const list = requested.map((t) => `"${assertTableName(t.name)}"`).join(", ");
      await pool.query(`TRUNCATE ${list} CASCADE`);
    }

    let pending = requested;
    let pass = 0;
    while (pending.length && pass < 3) {
      if (Date.now() - startedAt > budgetMs) {
        skipped.push(...pending.map((t) => t.name));
        break;
      }
      const failed: TableInfo[] = [];
      for (const table of pending) {
        if (Date.now() - startedAt > budgetMs) {
          skipped.push(...pending.slice(pending.indexOf(table)).map((t) => t.name));
          pending = [];
          break;
        }
        const name = assertTableName(table.name);
        const columns = table.columns.map((c) => c.name);
        if (!columns.length) continue;
        const orderBy = columns.includes("id") ? `"id"` : columns.map((c) => `"${c}"`).join(", ");
        const batchSize = 300;
        let offset = 0;
        let inserted = 0;
        try {
          for (;;) {
            const res = await db.execute(
              sql`SELECT * FROM ${sql.identifier(name)} ORDER BY ${sql.raw(orderBy)} LIMIT ${batchSize} OFFSET ${offset}`
            );
            const rows = res.rows as Array<Record<string, unknown>>;
            if (!rows.length) break;
            const columnList = columns.map((c) => `"${c}"`).join(", ");
            const placeholders = rows
              .map(
                (_, rowIndex) =>
                  `(${columns
                    .map((__, colIndex) => `$${rowIndex * columns.length + colIndex + 1}`)
                    .join(", ")})`
              )
              .join(", ");
            const values = rows.flatMap((r) =>
              columns.map((c) => {
                const v = r[c];
                if (v !== null && typeof v === "object" && !(v instanceof Date)) {
                  return dataTypeOf(table, c).startsWith("json") ? JSON.stringify(v) : v;
                }
                return v;
              })
            );
            await pool.query(
              `INSERT INTO "${name}" (${columnList}) VALUES ${placeholders} ON CONFLICT DO NOTHING`,
              values
            );
            inserted += rows.length;
            offset += rows.length;
            if (rows.length < batchSize) break;
          }
          if (columns.includes("id")) {
            // Réaligne la séquence sur le maximum copié (ignore les tables sans sérial).
            await pool
              .query(
                `SELECT setval(pg_get_serial_sequence('${name}', 'id'), GREATEST((SELECT COALESCE(MAX("id"), 1) FROM "${name}"), 1))`
              )
              .catch(() => undefined);
          }
          copied.push({ table: name, rows: inserted });
        } catch (err) {
          failed.push(table);
          if (pass === 2) {
            copied.push({
              table: name,
              rows: inserted,
              error: err instanceof Error ? err.message : "Échec du transfert",
            });
          }
        }
      }
      pending = failed;
      pass += 1;
    }

    return { ok: true, copied, skipped, targetHost: hostOf(url) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Transfert impossible",
      copied,
      skipped,
      targetHost: hostOf(url),
    };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

function dataTypeOf(table: TableInfo, column: string): string {
  return table.columns.find((c) => c.name === column)?.dataType ?? "text";
}
