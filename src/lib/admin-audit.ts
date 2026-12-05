import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminAuditLog, appUser } from "@/db/schema";

/**
 * Journal d'audit de l'administration.
 *
 * Objectif : qu'aucune action sensible ne puisse être faite « dans l'ombre ».
 * Chaque action enregistre l'auteur, la cible, une phrase lisible et, quand
 * c'est utile, les valeurs avant/après (`details`).
 *
 * Règle absolue : l'écriture du journal ne doit JAMAIS empêcher l'action
 * métier de réussir. Toutes les erreurs sont donc avalées et seulement
 * tracées côté serveur.
 */

export type AuditTargetType =
  | "user"
  | "match"
  | "question"
  | "deposit"
  | "withdrawal"
  | "sms"
  | "setting"
  | "database"
  | "admin"
  | "bet"
  | "ml"
  | "broadcast"
  | "platform";

export interface AuditInput {
  actorId: number;
  /** Code technique stable : `setBalance`, `approveDeposit`, `purgeTable`… */
  action: string;
  targetType?: AuditTargetType;
  targetId?: string | number | null;
  /** Phrase lisible par un humain : « Solde de Jean fixé à 120,50 € ». */
  summary: string;
  /** Détails bruts (avant/après) pour l'enquête. Jamais de secret ni de mot de passe. */
  details?: Record<string, unknown> | null;
}

/** Étiquette lisible (nom + e-mail) mise en cache : le journal n'a pas à relire la table. */
const labelCache = new Map<number, { at: number; label: string }>();
const LABEL_TTL_MS = 5 * 60_000;

async function actorLabel(actorId: number): Promise<string> {
  const hit = labelCache.get(actorId);
  if (hit && Date.now() - hit.at < LABEL_TTL_MS) return hit.label;
  let label = `#${actorId}`;
  try {
    const [u] = await db
      .select({ name: appUser.name, email: appUser.email })
      .from(appUser)
      .where(eq(appUser.id, actorId));
    if (u) label = u.email ? `${u.name} (${u.email})` : u.name;
  } catch {
    /* base indisponible : on garde l'identifiant */
  }
  labelCache.set(actorId, { at: Date.now(), label });
  return label;
}

/** Enregistre une action d'administration. Ne lève jamais d'exception. */
export async function logAdminAction(input: AuditInput): Promise<void> {
  try {
    const label = await actorLabel(input.actorId);
    await db.insert(adminAuditLog).values({
      actorId: input.actorId,
      actorLabel: label,
      action: input.action.slice(0, 60),
      targetType: (input.targetType ?? "").slice(0, 20),
      targetId: input.targetId == null ? "" : String(input.targetId).slice(0, 40),
      summary: input.summary.slice(0, 400),
      details: input.details ?? null,
    });
  } catch (err) {
    console.error("[admin-audit] écriture impossible", err);
  }
}

/** Variante « fire and forget » pour les chemins qui ne doivent rien attendre. */
export function logAdminActionDeferred(input: AuditInput): void {
  void logAdminAction(input);
}

export interface AuditEntry {
  id: number;
  actorId: number;
  actorLabel: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditQuery {
  limit?: number;
  /** Code d'action exact (`setBalance`) ou `all`. */
  action?: string;
  actorId?: number | null;
  /** Ancienneté maximale en jours (défaut 30). */
  days?: number;
}

export interface AuditPage {
  entries: AuditEntry[];
  actions: { action: string; count: number }[];
  actors: { actorId: number; actorLabel: string; count: number }[];
  total: number;
  retentionDays: number;
}

/** Nombre de jours d'historique conservés (purge automatique à la lecture). */
export const AUDIT_RETENTION_DAYS = 180;

/**
 * Liste le journal, du plus récent au plus ancien.
 * La purge de rétention est faite ici : pas de tâche planifiée à maintenir.
 */
export async function listAdminActions(query: AuditQuery = {}): Promise<AuditPage> {
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 100), 1), 500);
  const days = Math.min(Math.max(Math.trunc(query.days ?? 30), 1), AUDIT_RETENTION_DAYS);
  const since = new Date(Date.now() - days * 86_400_000);

  // Purge opportuniste (1 fois sur 20 lectures environ, pour ne pas payer à chaque poll).
  if (Math.random() < 0.05) {
    void db
      .execute(
        sql`DELETE FROM "admin_audit_log" WHERE "created_at" < now() - ${`${AUDIT_RETENTION_DAYS} days`}::interval`
      )
      .catch(() => undefined);
  }

  const filters = [gte(adminAuditLog.createdAt, since)];
  if (query.action && query.action !== "all") filters.push(eq(adminAuditLog.action, query.action));
  if (query.actorId) filters.push(eq(adminAuditLog.actorId, query.actorId));
  const where = and(...filters);

  const [rows, actionRows, actorRows, totalRow] = await Promise.all([
    db
      .select()
      .from(adminAuditLog)
      .where(where)
      .orderBy(desc(adminAuditLog.id))
      .limit(limit),
    db
      .select({ action: adminAuditLog.action, count: sql<number>`count(*)::int` })
      .from(adminAuditLog)
      .where(gte(adminAuditLog.createdAt, since))
      .groupBy(adminAuditLog.action)
      .orderBy(desc(sql`count(*)`))
      .limit(40),
    db
      .select({
        actorId: adminAuditLog.actorId,
        actorLabel: adminAuditLog.actorLabel,
        count: sql<number>`count(*)::int`,
      })
      .from(adminAuditLog)
      .where(gte(adminAuditLog.createdAt, since))
      .groupBy(adminAuditLog.actorId, adminAuditLog.actorLabel)
      .orderBy(desc(sql`count(*)`))
      .limit(20),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(adminAuditLog)
      .where(where),
  ]);

  return {
    entries: rows.map((r) => ({
      id: r.id,
      actorId: r.actorId,
      actorLabel: r.actorLabel,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      summary: r.summary,
      details: (r.details as Record<string, unknown> | null) ?? null,
      createdAt: r.createdAt.toISOString(),
    })),
    actions: actionRows.map((r) => ({ action: r.action, count: Number(r.count) })),
    actors: actorRows.map((r) => ({
      actorId: r.actorId,
      actorLabel: r.actorLabel,
      count: Number(r.count),
    })),
    total: Number(totalRow[0]?.count ?? 0),
    retentionDays: AUDIT_RETENTION_DAYS,
  };
}
