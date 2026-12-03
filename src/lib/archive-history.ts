import { sql } from "drizzle-orm";
import { db } from "@/db";
import { adminSettings } from "@/db/schema";
import { archiveConfig, encryptArchive, putArchiveObject } from "@/lib/r2-archive";

/**
 * Archivage quotidien des historiques vers R2 puis purge en base.
 *
 * Règle d'or : on **supprime en base uniquement après** vérification de l'objet R2.
 * Seules des lignes définitivement réglées et plus vieilles que la rétention sont touchées.
 */

export const ARCHIVE_STATUS_KEY = "history_archive_status_v1";
const BATCH_SIZE = 400;
const MAX_ROWS_PER_TABLE = 5_000;
const DEFAULT_BUDGET_MS = 200_000;

/** Tables archivées : nom SQL fixe (jamais d'entrée utilisateur) + condition de sélection. */
const PLANS = [
  {
    table: "bets",
    label: "paris simples",
    where: (days: number) =>
      `"status" <> 'pending' AND COALESCE("settled_at", "placed_at") < now() - interval '${days} days'`,
  },
  {
    table: "combo_bets",
    label: "paris combinés",
    where: (days: number) =>
      `"status" <> 'pending' AND COALESCE("settled_at", "placed_at") < now() - interval '${days} days'`,
  },
  {
    table: "prediction_bets",
    label: "pronostics",
    where: (days: number) =>
      `"status" <> 'pending' AND COALESCE("settled_at", "placed_at") < now() - interval '${days} days'`,
  },
] as const;

export interface ArchiveTableResult {
  table: string;
  label: string;
  rows: number;
  deleted: number;
  objects: string[];
  error?: string;
}

export interface ArchiveRunResult {
  ok: boolean;
  reason?: string;
  at: string;
  retentionDays: number;
  durationMs: number;
  tables: ArchiveTableResult[];
  remaining: Record<string, number>;
  totalRows: number;
  totalDeleted: number;
}

export interface ArchiveStatus extends ArchiveRunResult {
  /** Vrai si le dernier passage a été déclenché par le cron (false = manuel). */
  trigger?: string;
}

function retentionDays(): number {
  const raw = Number(process.env.ARCHIVE_RETENTION_DAYS ?? 365);
  if (!Number.isFinite(raw)) return 365;
  return Math.min(3_650, Math.max(30, Math.round(raw)));
}

function stamp(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function escapeIdent(name: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) throw new Error("Nom de table invalide");
  return `"${name}"`;
}

async function countRemaining(table: string, where: string): Promise<number> {
  const res = await db.execute(
    sql.raw(`SELECT count(*)::int AS n FROM ${escapeIdent(table)} WHERE ${where}`)
  );
  return Number((res.rows?.[0] as { n?: number } | undefined)?.n ?? 0);
}

async function readStatus(): Promise<ArchiveStatus | null> {
  try {
    const res = await db.execute(
      sql`SELECT "value" FROM "admin_settings" WHERE "setting_key" = ${ARCHIVE_STATUS_KEY}`
    );
    const value = (res.rows?.[0] as { value?: unknown } | undefined)?.value;
    return value && typeof value === "object" ? (value as ArchiveStatus) : null;
  } catch {
    return null;
  }
}

/** Dernier passage d'archivage (null si jamais exécuté). */
export async function getArchiveStatus(): Promise<ArchiveStatus | null> {
  return readStatus();
}

async function writeStatus(status: ArchiveStatus): Promise<void> {
  const value = JSON.parse(JSON.stringify(status)) as Record<string, unknown>;
  await db
    .insert(adminSettings)
    .values({ settingKey: ARCHIVE_STATUS_KEY, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: adminSettings.settingKey,
      set: { value, updatedAt: new Date() },
    })
    .catch(() => undefined);
}

/**
 * Exécute un passage d'archivage. `dryRun` compte les lignes éligibles sans rien écrire.
 */
export async function runHistoryArchive(options?: {
  budgetMs?: number;
  dryRun?: boolean;
  trigger?: string;
}): Promise<ArchiveRunResult> {
  const startedAt = Date.now();
  const budgetMs = options?.budgetMs ?? DEFAULT_BUDGET_MS;
  const days = retentionDays();
  const at = new Date().toISOString();
  const tables: ArchiveTableResult[] = [];
  const remaining: Record<string, number> = {};
  const config = archiveConfig();

  const finish = (ok: boolean, reason?: string): ArchiveRunResult => ({
    ok,
    ...(reason ? { reason } : {}),
    at,
    retentionDays: days,
    durationMs: Date.now() - startedAt,
    tables,
    remaining,
    totalRows: tables.reduce((sum, t) => sum + t.rows, 0),
    totalDeleted: tables.reduce((sum, t) => sum + t.deleted, 0),
  });

  if (!config) {
    return finish(false, "R2 non configuré (R2_ARCHIVE_ENCRYPTION_KEY / identifiants privés)");
  }

  for (const plan of PLANS) {
    const where = plan.where(days);
    const result: ArchiveTableResult = {
      table: plan.table,
      label: plan.label,
      rows: 0,
      deleted: 0,
      objects: [],
    };
    try {
      for (;;) {
        if (Date.now() - startedAt > budgetMs) break;
        if (result.rows >= MAX_ROWS_PER_TABLE) break;

        const batch = await db.execute(
          sql.raw(
            `SELECT * FROM ${escapeIdent(plan.table)} WHERE ${where} ORDER BY "id" LIMIT ${BATCH_SIZE}`
          )
        );
        const rows = (batch.rows ?? []) as Array<Record<string, unknown>>;
        if (!rows.length) break;

        const ids = rows
          .map((row) => Number(row.id))
          .filter((id) => Number.isInteger(id) && id > 0);
        if (!ids.length || ids.length !== rows.length) {
          throw new Error("Identifiants invalides dans le lot");
        }

        if (options?.dryRun) {
          result.rows += rows.length;
          break; // un seul lot suffit pour estimer
        }

        const objectKey = `archive/v1/${plan.table}/${stamp()}/${plan.table}-${ids[0]}-${ids[ids.length - 1]}.enc`;
        const body = encryptArchive(
          {
            version: 1,
            table: plan.table,
            retentionDays: days,
            archivedAt: at,
            fromId: ids[0],
            toId: ids[ids.length - 1],
            rows,
          },
          config.key,
          objectKey
        );
        await putArchiveObject(config, objectKey, body, {
          table: plan.table,
          rows: String(rows.length),
          from: String(ids[0]),
          to: String(ids[ids.length - 1]),
        });

        const deleted = await db.execute(
          sql.raw(`DELETE FROM ${escapeIdent(plan.table)} WHERE "id" IN (${ids.join(", ")})`)
        );

        result.rows += rows.length;
        result.deleted += Number(
          (deleted as unknown as { rowCount?: number }).rowCount ?? rows.length
        );
        result.objects.push(objectKey);
      }
    } catch (err) {
      result.error = err instanceof Error ? err.message : "Échec de l'archivage";
    }

    try {
      remaining[plan.table] = await countRemaining(plan.table, where);
    } catch {
      remaining[plan.table] = -1;
    }
    tables.push(result);
  }

  const run = finish(true);
  if (!options?.dryRun) {
    await writeStatus({ ...run, trigger: options?.trigger ?? "cron" });
  }
  return run;
}
