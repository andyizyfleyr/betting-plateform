/**
 * Diagnostic de la plate-forme en langage clair.
 *
 * Objectif : que l'administrateur voie d'un coup d'œil ce qui va bien et ce qui
 * cloche, sans SQL et sans développeur. Chaque contrôle est indépendant : si l'un
 * échoue, les autres sont quand même calculés.
 */

import { sql } from "drizzle-orm";
import { db, getDatabaseUrl } from "@/db";
import playerMeta from "@/lib/expo-sdk52-meta.json";
import adminMeta from "@/lib/admin-expo-meta.json";
import { getMaintenanceSettings } from "@/lib/admin-settings-server";

export type CheckStatus = "ok" | "warn" | "error" | "info";

export interface DiagnosticCheck {
  id: string;
  /** Titre court, compris sans technique. */
  label: string;
  status: CheckStatus;
  /** Ce qui se passe, en une phrase. */
  detail: string;
  /** Ce qu'il faut faire (vide si tout va bien). */
  hint?: string;
  /** Valeur chiffrée brute, pour l'affichage. */
  value?: string | number;
}

export interface DiagnosticReport {
  generatedAt: string;
  overall: CheckStatus;
  counts: Record<CheckStatus, number>;
  checks: DiagnosticCheck[];
}

function minutesSince(date: Date | string | null | undefined): number | null {
  if (!date) return null;
  const t = typeof date === "string" ? Date.parse(date) : date.getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60_000));
}

/** « il y a 3 h 12 min » */
export function humanAge(minutes: number | null): string {
  if (minutes === null) return "jamais";
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 24) return m ? `il y a ${h} h ${m} min` : `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return `il y a ${d} j`;
}

async function one<T extends Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T | null> {
  const res = await db.execute(query);
  return ((res.rows?.[0] ?? null) as T | null) ?? null;
}

/* ───────────────────────── Base de données ───────────────────────── */

async function checkDatabase(): Promise<DiagnosticCheck> {
  const started = Date.now();
  try {
    const row = await one<{ version: string; db: string }>(
      sql`SELECT version() AS version, current_database() AS db`
    );
    const ms = Date.now() - started;
    const pg = String(row?.version ?? "").split(" ").slice(0, 2).join(" ");
    return {
      id: "database",
      label: "Base de données",
      status: ms > 4_000 ? "warn" : "ok",
      detail:
        ms > 4_000
          ? `Répond en ${ms} ms — un peu lente.`
          : `Connectée (${pg}), réponse en ${ms} ms.`,
      hint: ms > 4_000 ? "Surveille : une base lente ralentit toute la boutique." : undefined,
      value: ms,
    };
  } catch (err) {
    return {
      id: "database",
      label: "Base de données",
      status: "error",
      detail: `Injoignable : ${err instanceof Error ? err.message : "erreur inconnue"}`,
      hint: "Vérifie DATABASE_URL ou le binding Hyperdrive Cloudflare. Sans base, rien ne fonctionne.",
    };
  }
}

const REQUIRED_TABLES = [
  "app_user",
  "matches",
  "bets",
  "deposits",
  "withdrawals",
  "admin_settings",
  "sms_payments",
  "sms_inbox",
  "admin_audit_log",
];

async function checkSchema(): Promise<DiagnosticCheck> {
  try {
    const res = await db.execute(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const present = new Set(
      (res.rows as Array<{ table_name: string }>).map((r) => String(r.table_name))
    );
    const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
    if (missing.length) {
      return {
        id: "schema",
        label: "Structure de la base",
        status: "error",
        detail: `Il manque ${missing.length} table(s) : ${missing.join(", ")}.`,
        hint: "Ouvre l'appli une fois : les tables manquantes sont créées au démarrage. Si ça persiste, préviens-moi.",
        value: `${present.size} tables`,
      };
    }
    return {
      id: "schema",
      label: "Structure de la base",
      status: "ok",
      detail: `Toutes les tables sont là (${present.size} au total).`,
      value: present.size,
    };
  } catch (err) {
    return {
      id: "schema",
      label: "Structure de la base",
      status: "error",
      detail: err instanceof Error ? err.message : "Lecture impossible",
      hint: "La base ne répond pas correctement.",
    };
  }
}

async function checkMarkers(): Promise<DiagnosticCheck> {
  try {
    const res = await db.execute(
      sql`SELECT setting_key FROM admin_settings WHERE setting_key IN ('schema_seed_v8', 'admin_audit_v1')`
    );
    const keys = new Set((res.rows as Array<{ setting_key: string }>).map((r) => String(r.setting_key)));
    const hasSeed = keys.has("schema_seed_v8");
    const hasAudit = keys.has("admin_audit_v1");
    if (hasSeed && hasAudit) {
      return {
        id: "markers",
        label: "Mises à jour de la base",
        status: "ok",
        detail: "Schéma à jour, journal d'audit installé.",
      };
    }
    return {
      id: "markers",
      label: "Mises à jour de la base",
      status: "warn",
      detail: hasSeed ? "Le journal d'audit n'est pas installé." : "La base n'a pas encore été initialisée.",
      hint: "Redémarre la boutique (une visite suffit) : l'installation se termine seule.",
    };
  } catch {
    return {
      id: "markers",
      label: "Mises à jour de la base",
      status: "warn",
      detail: "Marqueurs illisibles.",
      hint: "À vérifier si d'autres lignes sont aussi en alerte.",
    };
  }
}

/* ───────────────────── Téléphone marchand (SMS) ───────────────────── */

async function checkSmsDevice(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{
      device_id: string;
      label: string | null;
      last_seen_at: string;
      last_sms_at: string | null;
      battery_level: number | null;
      pending_count: number | null;
    }>(
      sql`SELECT device_id, label, last_seen_at, last_sms_at, battery_level, pending_count
          FROM sms_devices ORDER BY last_seen_at DESC LIMIT 1`
    );
    if (!row) {
      return {
        id: "sms_device",
        label: "Téléphone marchand",
        status: "warn",
        detail: "Aucun téléphone ne s'est encore signalé.",
        hint: "Ouvre Pulse Admin sur le téléphone marchand et active le relais SMS.",
      };
    }
    const age = minutesSince(row.last_seen_at);
    const status: CheckStatus = age !== null && age <= 15 ? "ok" : age !== null && age <= 180 ? "warn" : "error";
    return {
      id: "sms_device",
      label: "Téléphone marchand",
      status,
      detail:
        status === "ok"
          ? `Connecté (${humanAge(age)}), ${row.pending_count ?? 0} SMS en file.`
          : `Plus de nouvelles depuis ${humanAge(age)} — les SMS ne remontent plus.`,
      hint:
        status === "ok"
          ? undefined
          : "Ouvre Pulse Admin sur le téléphone : vérifie que le relais est activé et que la batterie n'est pas vide.",
      value: age ?? undefined,
    };
  } catch (err) {
    return {
      id: "sms_device",
      label: "Téléphone marchand",
      status: "warn",
      detail: err instanceof Error ? err.message : "Lecture impossible",
    };
  }
}

async function checkSmsInbox(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ total: number; last_at: string | null }>(
      sql`SELECT COUNT(*)::int AS total, MAX(received_at) AS last_at FROM sms_inbox`
    );
    const age = minutesSince(row?.last_at);
    const total = Number(row?.total ?? 0);
    if (!total) {
      return {
        id: "sms_inbox",
        label: "SMS reçus",
        status: "info",
        detail: "Aucun SMS reçu pour le moment.",
        hint: "Normal si personne n'a payé par SMS aujourd'hui.",
      };
    }
    return {
      id: "sms_inbox",
      label: "SMS reçus",
      status: "ok",
      detail: `${total} SMS enregistrés, le dernier ${humanAge(age)}.`,
      value: total,
    };
  } catch {
    return { id: "sms_inbox", label: "SMS reçus", status: "warn", detail: "Comptage impossible." };
  }
}

async function checkSmsPayments(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ waiting: number; oldest: string | null; failed24: number }>(
      sql`SELECT
            COUNT(*) FILTER (WHERE status = 'awaiting_transfer')::int AS waiting,
            MIN(created_at) FILTER (WHERE status = 'awaiting_transfer') AS oldest,
            COUNT(*) FILTER (WHERE status = 'failed' AND updated_at > NOW() - INTERVAL '24 hours')::int AS failed24
          FROM sms_payments`
    );
    const waiting = Number(row?.waiting ?? 0);
    const age = minutesSince(row?.oldest);
    const failed24 = Number(row?.failed24 ?? 0);
    if (failed24 > 0) {
      return {
        id: "sms_payments",
        label: "Paiements par SMS",
        status: "warn",
        detail: `${failed24} paiement(s) SMS en échec sur 24 h.`,
        hint: "Ouvre l'onglet Paiement SMS : vérifie les numéros et les expéditeurs autorisés.",
        value: failed24,
      };
    }
    if (waiting > 0 && age !== null && age > 90) {
      return {
        id: "sms_payments",
        label: "Paiements par SMS",
        status: "warn",
        detail: `${waiting} paiement(s) en attente, le plus ancien ${humanAge(age)}.`,
        hint: "Le joueur a peut-être envoyé l'argent sans que le SMS remonte : regarde le téléphone marchand.",
        value: waiting,
      };
    }
    return {
      id: "sms_payments",
      label: "Paiements par SMS",
      status: "ok",
      detail: waiting ? `${waiting} paiement(s) en attente, tout est récent.` : "Aucun paiement en attente.",
      value: waiting,
    };
  } catch {
    return {
      id: "sms_payments",
      label: "Paiements par SMS",
      status: "warn",
      detail: "Lecture impossible.",
    };
  }
}

/* ─────────────────── Dépôts, retraits, matchs ─────────────────── */

async function checkDeposits(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ pending: number; oldest: string | null }>(
      sql`SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
                 MIN(created_at) FILTER (WHERE status = 'pending') AS oldest
          FROM deposits`
    );
    const pending = Number(row?.pending ?? 0);
    const age = minutesSince(row?.oldest);
    return {
      id: "deposits",
      label: "Dépôts en attente",
      status: pending > 0 && age !== null && age > 1_440 ? "warn" : "ok",
      detail: pending
        ? `${pending} dépôt(s) à valider, le plus ancien ${humanAge(age)}.`
        : "Aucun dépôt en attente.",
      hint:
        pending > 0 && age !== null && age > 1_440
          ? "Un dépôt attend depuis plus de 24 h : va dans Finance pour le valider ou le refuser."
          : undefined,
      value: pending,
    };
  } catch {
    return { id: "deposits", label: "Dépôts en attente", status: "warn", detail: "Lecture impossible." };
  }
}

async function checkWithdrawals(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ pending: number; oldest: string | null }>(
      sql`SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
                 MIN(created_at) FILTER (WHERE status = 'pending') AS oldest
          FROM withdrawals`
    );
    const pending = Number(row?.pending ?? 0);
    const age = minutesSince(row?.oldest);
    return {
      id: "withdrawals",
      label: "Retraits en attente",
      status: pending > 0 && age !== null && age > 120 ? "warn" : "ok",
      detail: pending
        ? `${pending} retrait(s) à traiter, le plus ancien ${humanAge(age)}.`
        : "Aucun retrait en attente.",
      hint:
        pending > 0 && age !== null && age > 120
          ? "Un joueur attend son argent depuis plus de 2 h : traite-le dans Finance."
          : undefined,
      value: pending,
    };
  } catch {
    return { id: "withdrawals", label: "Retraits en attente", status: "warn", detail: "Lecture impossible." };
  }
}

async function checkMatches(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ live: number; stuck: number; upcoming: number }>(
      sql`SELECT
            COUNT(*) FILTER (WHERE status = 'live')::int AS live,
            COUNT(*) FILTER (WHERE status = 'live' AND starts_at < NOW() - INTERVAL '6 hours')::int AS stuck,
            COUNT(*) FILTER (WHERE status = 'scheduled' AND starts_at > NOW())::int AS upcoming
          FROM matches`
    );
    const live = Number(row?.live ?? 0);
    const stuck = Number(row?.stuck ?? 0);
    const upcoming = Number(row?.upcoming ?? 0);
    if (stuck > 0) {
      return {
        id: "matches",
        label: "Matchs",
        status: "warn",
        detail: `${stuck} match(s) encore « en direct » depuis plus de 6 h.`,
        hint: "Ouvre Matchs : un match terminé doit être clôturé, sinon les paris restent bloqués.",
        value: live,
      };
    }
    return {
      id: "matches",
      label: "Matchs",
      status: "ok",
      detail: `${live} en direct, ${upcoming} à venir.`,
      value: live,
    };
  } catch {
    return { id: "matches", label: "Matchs", status: "warn", detail: "Lecture impossible." };
  }
}

/* ───────────────────── Mises à jour, journal, réglages ───────────────────── */

async function checkOta(): Promise<DiagnosticCheck> {
  const playerAge = minutesSince(playerMeta.createdAt);
  const adminAge = minutesSince(adminMeta.createdAt);
  const oldest = Math.max(playerAge ?? 0, adminAge ?? 0);
  return {
    id: "ota",
    label: "Mises à jour des applis",
    status: "ok",
    detail: `Joueur v${playerMeta.appVersion} ${humanAge(playerAge)} · Admin v${adminMeta.appVersion} ${humanAge(adminAge)}.`,
    hint:
      oldest > 60 * 24 * 45
        ? "Ces versions ont plus de 45 jours : pense à publier une mise à jour."
        : undefined,
  };
}

async function checkAudit(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ total: number; last_at: string | null }>(
      sql`SELECT COUNT(*)::int AS total, MAX(created_at) AS last_at FROM admin_audit_log`
    );
    const total = Number(row?.total ?? 0);
    return {
      id: "audit",
      label: "Journal des actions",
      status: "ok",
      detail: total
        ? `${total} action(s) enregistrée(s), la dernière ${humanAge(minutesSince(row?.last_at))}.`
        : "Aucune action pour le moment.",
      value: total,
    };
  } catch {
    return { id: "audit", label: "Journal des actions", status: "warn", detail: "Lecture impossible." };
  }
}

async function checkBackup(): Promise<DiagnosticCheck> {
  try {
    const row = await one<{ last_at: string | null; total: number }>(
      sql`SELECT MAX(created_at) FILTER (WHERE action = 'exportBackup') AS last_at,
                 COUNT(*) FILTER (WHERE action = 'exportBackup')::int AS total
          FROM admin_audit_log`
    );
    const age = minutesSince(row?.last_at);
    const days = age === null ? null : Math.floor(age / 1_440);
    if (age === null) {
      return {
        id: "backup",
        label: "Sauvegarde de la base",
        status: "warn",
        detail: "Aucune sauvegarde téléchargée pour le moment.",
        hint: "Onglet Base de données → « Télécharger la sauvegarde ». À faire au moins une fois par semaine.",
      };
    }
    return {
      id: "backup",
      label: "Sauvegarde de la base",
      status: days !== null && days > 7 ? "warn" : "ok",
      detail: `Dernière sauvegarde ${humanAge(age)} (${Number(row?.total ?? 0)} au total).`,
      hint:
        days !== null && days > 7
          ? "Cela fait plus d'une semaine : retélécharge la sauvegarde depuis l'onglet Base de données."
          : undefined,
    };
  } catch {
    return { id: "backup", label: "Sauvegarde de la base", status: "info", detail: "Lecture impossible." };
  }
}

function checkEnv(): DiagnosticCheck {
  const missing: string[] = [];
  if (!getDatabaseUrl()) missing.push("DATABASE_URL / Hyperdrive");
  if (!process.env.CRON_SECRET) missing.push("CRON_SECRET");
  if (!process.env.SMS_INGEST_SECRET && !process.env.SMS_RELAY_SECRET) {
    // secret facultatif selon le déploiement : signalé sans bloquer
  }
  if (!missing.length) {
    return {
      id: "env",
      label: "Réglages serveur",
      status: "ok",
      detail: "Tous les secrets nécessaires sont présents.",
    };
  }
  return {
    id: "env",
    label: "Réglages serveur",
    status: "warn",
    detail: `Il manque : ${missing.join(", ")}.`,
    hint: "Ces variables se règlent dans Cloudflare Workers (Settings → Variables) ou dans .dev.vars pour le développement local.",
  };
}

async function checkMaintenance(): Promise<DiagnosticCheck> {
  try {
    const m = await getMaintenanceSettings();
    if (!m.enabled) {
      return {
        id: "maintenance",
        label: "Maintenance",
        status: "ok",
        detail: m.announceEnabled ? "Boutique ouverte, une annonce est affichée." : "Boutique ouverte.",
      };
    }
    const areas = [
      m.blockBets && "paris",
      m.blockDeposits && "dépôts",
      m.blockWithdrawals && "retraits",
      m.blockSignups && "inscriptions",
    ].filter(Boolean);
    return {
      id: "maintenance",
      label: "Maintenance",
      status: "warn",
      detail: areas.length ? `Fermé : ${areas.join(", ")}.` : "Mode maintenance actif.",
      hint: "Pense à rouvrir quand c'est réparé (carte Maintenance, onglet Synthèse).",
    };
  } catch {
    return { id: "maintenance", label: "Maintenance", status: "info", detail: "Réglage illisible." };
  }
}

/** Construit le rapport complet. Ne lève jamais : chaque contrôle est isolé. */
export async function buildDiagnostic(): Promise<DiagnosticReport> {
  const safe = async (fn: () => Promise<DiagnosticCheck>): Promise<DiagnosticCheck> => {
    try {
      return await fn();
    } catch (err) {
      return {
        id: "unknown",
        label: "Contrôle",
        status: "warn",
        detail: err instanceof Error ? err.message : "Erreur",
      };
    }
  };

  const checks = await Promise.all([
    safe(checkDatabase),
    safe(checkSchema),
    safe(checkMarkers),
    safe(async () => checkEnv()),
    safe(checkBackup),
    safe(checkSmsDevice),
    safe(checkSmsInbox),
    safe(checkSmsPayments),
    safe(checkDeposits),
    safe(checkWithdrawals),
    safe(checkMatches),
    safe(checkMaintenance),
    safe(checkAudit),
  ]);

  checks.push(await safe(async () => checkOta()));

  const counts: Record<CheckStatus, number> = { ok: 0, warn: 0, error: 0, info: 0 };
  for (const c of checks) counts[c.status] += 1;
  const overall: CheckStatus = counts.error > 0 ? "error" : counts.warn > 0 ? "warn" : "ok";

  return { generatedAt: new Date().toISOString(), overall, counts, checks };
}
