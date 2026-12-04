import { sql } from "drizzle-orm";
import { db } from "@/db";
import { fcmConfigured, sendFcmNotification } from "@/lib/fcm";

/**
 * Notifications push de l'application **Pulse Admin**.
 *
 * Volontairement séparé du pipeline joueur (`push_devices` / `push_outbox`) :
 * - un token de l'app admin n'est jamais inscrit dans `push_devices`, donc
 *   l'app joueur ne reçoit jamais les alertes d'exploitation ;
 * - les réglages joueur (catégories, préfixe, opt-in par utilisateur) ne
 *   peuvent pas couper les alertes administrateur ;
 * - une panne de l'un des deux pipelines ne touche pas l'autre.
 *
 * Tables créées de façon idempotente, marqueur dans `admin_settings`.
 */

const SCHEMA_MARKER_KEY = "admin_push_v2";

export const ADMIN_PUSH_TOKEN_RE =
  /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$/;

let ensured = false;

export async function ensureAdminPushSchema(): Promise<void> {
  if (ensured) return;
  try {
    const check = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM "admin_settings" WHERE "setting_key" = ${SCHEMA_MARKER_KEY}
      ) AS done
    `);
    const done = (check.rows?.[0] as { done?: boolean } | undefined)?.done;
    if (done) {
      ensured = true;
      return;
    }
  } catch {
    // `admin_settings` absente : on passe par la création complète.
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "admin_push_devices" (
      "token" text PRIMARY KEY NOT NULL,
      "user_id" integer NOT NULL REFERENCES "app_user"("id"),
      "platform" text NOT NULL DEFAULT 'android',
      "kind" text NOT NULL DEFAULT 'expo',
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now()
    )
  `);
  // Bases créées avant l'arrivée du transport FCM : ajout de la colonne.
  await db.execute(sql`
    ALTER TABLE "admin_push_devices" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'expo'
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "admin_push_devices_user_idx"
      ON "admin_push_devices" ("user_id")
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "admin_push_outbox" (
      "id" serial PRIMARY KEY NOT NULL,
      "token" text NOT NULL REFERENCES "admin_push_devices"("token") ON DELETE CASCADE,
      "event_key" text NOT NULL,
      "title" text NOT NULL,
      "body" text NOT NULL,
      "data" jsonb NOT NULL DEFAULT '{}'::jsonb,
      "created_at" timestamp NOT NULL DEFAULT now(),
      "sent_at" timestamp,
      "claimed_until" timestamp,
      "attempts" integer NOT NULL DEFAULT 0,
      UNIQUE ("token", "event_key")
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "admin_push_outbox_pending_idx"
      ON "admin_push_outbox" ("id") WHERE "sent_at" IS NULL
  `);

  await db.execute(sql`
    INSERT INTO "admin_settings" ("setting_key", "value", "updated_at")
    VALUES (${SCHEMA_MARKER_KEY}, jsonb_build_object('ready', true), now())
    ON CONFLICT ("setting_key") DO NOTHING
  `);

  ensured = true;
}

/* ------------------------------------------------------------------ */
/* Appareils                                                          */
/* ------------------------------------------------------------------ */

/** `expo` = jeton Expo (exp.host), `fcm` = jeton brut Firebase (envoi direct). */
export type AdminPushKind = "expo" | "fcm";

export function detectPushKind(token: string): AdminPushKind {
  return ADMIN_PUSH_TOKEN_RE.test(token) ? "expo" : "fcm";
}

export async function registerAdminPushToken(input: {
  userId: number;
  token: string;
  platform?: string | null;
  kind?: AdminPushKind | null;
}): Promise<void> {
  await ensureAdminPushSchema();
  const token = input.token.trim();
  if (token.length < 20 || token.length > 4096) throw new Error("Jeton de notification invalide");
  const kind: AdminPushKind = input.kind ?? detectPushKind(token);
  if (kind === "expo" && !ADMIN_PUSH_TOKEN_RE.test(token)) {
    throw new Error("Jeton Expo invalide");
  }
  const platform = (input.platform ?? "android").slice(0, 20);
  await db.execute(sql`
    INSERT INTO "admin_push_devices" ("token", "user_id", "platform", "kind")
    VALUES (${token}, ${input.userId}, ${platform}, ${kind})
    ON CONFLICT ("token") DO UPDATE
      SET "user_id" = EXCLUDED."user_id",
          "platform" = EXCLUDED."platform",
          "kind" = EXCLUDED."kind",
          "updated_at" = now()
  `);
}

export async function unregisterAdminPushToken(input: {
  token: string;
  userId: number;
}): Promise<void> {
  await ensureAdminPushSchema();
  await db.execute(sql`
    DELETE FROM "admin_push_devices"
    WHERE "token" = ${input.token.trim()} AND "user_id" = ${input.userId}
  `);
}

export async function adminPushSummary(): Promise<{
  devices: number;
  pending: number;
  lastSentAt: string | null;
}> {
  await ensureAdminPushSchema();
  const res = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM "admin_push_devices") AS devices,
      (SELECT count(*)::int FROM "admin_push_outbox" WHERE "sent_at" IS NULL) AS pending,
      (SELECT max("sent_at") FROM "admin_push_outbox") AS last_sent_at
  `);
  const row = (res.rows?.[0] ?? {}) as {
    devices?: number;
    pending?: number;
    last_sent_at?: string | Date | null;
  };
  const last = row.last_sent_at ? new Date(row.last_sent_at) : null;
  return {
    devices: Number(row.devices ?? 0),
    pending: Number(row.pending ?? 0),
    lastSentAt: last && !Number.isNaN(last.getTime()) ? last.toISOString() : null,
  };
}

/* ------------------------------------------------------------------ */
/* File d'envoi                                                       */
/* ------------------------------------------------------------------ */

export async function enqueueAdminPush(input: {
  eventKey: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}): Promise<number> {
  await ensureAdminPushSchema();
  const res = await db.execute(sql`
    INSERT INTO "admin_push_outbox" ("token", "event_key", "title", "body", "data")
    SELECT d."token", ${input.eventKey}, ${input.title}, ${input.body},
           ${JSON.stringify(input.data ?? {})}::jsonb
    FROM "admin_push_devices" d
    ON CONFLICT ("token", "event_key") DO NOTHING
  `);
  return res.rowCount ?? 0;
}

type PushRow = {
  id: number;
  token: string;
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown> | null;
};

/** Erreurs du dernier envoi, remontées par /api/admin/push/test (pas de logs côté app). */
let lastFlushErrors: string[] = [];

export function getLastFlushErrors(): string[] {
  return lastFlushErrors;
}

type ExpoTicket = {
  status?: string;
  id?: string;
  message?: string;
  details?: { error?: string };
};

/**
 * Envoie la file admin vers l'API push d'Expo.
 * Les jetons morts (`DeviceNotRegistered`) sont supprimés immédiatement.
 */
export async function flushAdminPushNotifications(): Promise<number> {
  await ensureAdminPushSchema();
  lastFlushErrors = [];
  const claim = await db.execute(sql`
    WITH chosen AS (
      SELECT "id" FROM "admin_push_outbox"
      WHERE "sent_at" IS NULL AND "attempts" < 5
        AND ("claimed_until" IS NULL OR "claimed_until" < now())
      ORDER BY "id"
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "admin_push_outbox" o
    SET "claimed_until" = now() + interval '2 minutes',
        "attempts" = o."attempts" + 1
    FROM chosen
    WHERE o."id" = chosen."id"
    RETURNING o."id", o."token", o."title", o."body", o."data",
      (SELECT d."kind" FROM "admin_push_devices" d WHERE d."token" = o."token") AS "kind"
  `);
  const rows = (claim.rows ?? []) as unknown as PushRow[];
  if (!rows.length) return 0;

  const deadTokens = new Set<string>();
  const sentIds = new Set<number>();
  const retryIds = new Set<number>();

  const isExpoToken = (token: string) => ADMIN_PUSH_TOKEN_RE.test(token);
  const expoRows = rows.filter((r) => isExpoToken(r.token));
  const fcmRows = rows.filter((r) => !isExpoToken(r.token));

  // ---- Transport 1 : API push d'Expo (lot de 50) ----
  if (expoRows.length > 0) {
    const messages = expoRows.map((r) => ({
      to: r.token,
      title: r.title,
      body: r.body,
      sound: "default",
      priority: "high",
      channelId: "admin-alerts",
      data: r.data ?? {},
    }));
    try {
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(messages),
      });
      const payload = (await response.json().catch(() => null)) as
        | { data?: ExpoTicket[]; errors?: { message?: string }[] }
        | null;
      if (!response.ok) {
        throw new Error(payload?.errors?.[0]?.message ?? `HTTP ${response.status}`);
      }
      const tickets = payload?.data ?? [];
      expoRows.forEach((row, index) => {
        const ticket = tickets[index];
        sentIds.add(row.id);
        if (ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
          deadTokens.add(row.token);
        }
      });
    } catch (err) {
      // Échec réseau : on libère la réservation, les lignes seront retentées.
      const message = err instanceof Error ? err.message : String(err);
      console.error("[admin-push] envoi Expo impossible :", message);
      lastFlushErrors.push(`Expo : ${message}`);
      expoRows.forEach((r) => retryIds.add(r.id));
    }
  }

  // ---- Transport 2 : FCM HTTP v1 en direct (clé Firebase déjà fournie) ----
  if (fcmRows.length > 0) {
    if (!fcmConfigured()) {
      // Sans clé de service, les jetons Firebase ne peuvent pas être servis :
      // ils restent en file et partiront dès que la clé sera ajoutée.
      lastFlushErrors.push("FCM : clé de service absente côté serveur");
      console.error("[admin-push] jetons Firebase en attente : clé de service absente");
      fcmRows.forEach((r) => retryIds.add(r.id));
    } else {
      for (const row of fcmRows) {
        try {
          const result = await sendFcmNotification({
            token: row.token,
            title: row.title,
            body: row.body,
            data: row.data ?? undefined,
            channelId: "admin-alerts",
          });
          if (result.ok) {
            sentIds.add(row.id);
          } else if (result.deadToken) {
            deadTokens.add(row.token);
            sentIds.add(row.id);
          } else {
            console.error("[admin-push] FCM refusé :", result.error);
            lastFlushErrors.push(`FCM : ${result.error}`);
            retryIds.add(row.id);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[admin-push] FCM exception :", message);
          lastFlushErrors.push(`FCM : ${message}`);
          retryIds.add(row.id);
        }
      }
    }
  }

  if (sentIds.size > 0) {
    await db.execute(sql`
      UPDATE "admin_push_outbox"
      SET "sent_at" = now(), "claimed_until" = NULL
      WHERE "id" IN (${sql.join([...sentIds].map((id) => sql`${id}`), sql`, `)})
    `);
  }
  if (retryIds.size > 0) {
    await db.execute(sql`
      UPDATE "admin_push_outbox"
      SET "claimed_until" = NULL
      WHERE "id" IN (${sql.join([...retryIds].map((id) => sql`${id}`), sql`, `)})
    `);
  }

  if (deadTokens.size > 0) {
    await db.execute(sql`
      DELETE FROM "admin_push_devices"
      WHERE "token" IN (${sql.join([...deadTokens].map((t) => sql`${t}`), sql`, `)})
    `);
  }

  return sentIds.size;
}

/* ------------------------------------------------------------------ */
/* Alertes d'exploitation                                             */
/* ------------------------------------------------------------------ */

/**
 * Fabrique les alertes à partir de l'état réel du canal SMS, puis vide la file.
 * Idempotent : chaque événement porte une clé unique par appareil.
 */
export async function sweepAdminAlerts(): Promise<{ enqueued: number; sent: number }> {
  await ensureAdminPushSchema();

  // 1. Dépôts SMS en attente de validation manuelle.
  const review = await db.execute(sql`
    INSERT INTO "admin_push_outbox" ("token", "event_key", "title", "body", "data")
    SELECT d."token",
           'sms:review:' || p."id",
           'Dépôt SMS à valider',
           coalesce(p."operator", 'Opérateur') || ' · ' || p."amount_local"::text || ' ' ||
             coalesce(p."currency", 'XOF') || ' · réf. ' || p."ref",
           jsonb_build_object('path', '/admin/sms-payments', 'tab', 'sms', 'ref', p."ref")
    FROM "admin_push_devices" d
    CROSS JOIN "sms_payments" p
    WHERE p."status" = 'review'
      AND p."updated_at" >= now() - interval '24 hours'
    ON CONFLICT ("token", "event_key") DO NOTHING
  `);

  // 2. Passerelle SMS muette depuis plus de 5 minutes.
  //    La clé contient le créneau horaire : une nouvelle alerte par heure
  //    d'indisponibilité, sans jamais renotifier la même panne.
  const offline = await db.execute(sql`
    INSERT INTO "admin_push_outbox" ("token", "event_key", "title", "body", "data")
    SELECT d."token",
           'sms:gateway:' || s."device_id" || ':offline:' ||
             to_char(date_trunc('hour', now()), 'YYYYMMDDHH24'),
           'Passerelle SMS hors ligne',
           coalesce(s."label", s."device_id") || ' · dernier signal il y a ' ||
             floor(extract(epoch FROM (now() - s."last_seen_at")) / 60)::text || ' min',
           jsonb_build_object('path', '/admin/sms-payments', 'tab', 'sms', 'device', s."device_id")
    FROM "admin_push_devices" d
    CROSS JOIN "sms_devices" s
    WHERE s."last_seen_at" < now() - interval '5 minutes'
      AND s."last_seen_at" > now() - interval '6 hours'
    ON CONFLICT ("token", "event_key") DO NOTHING
  `);

  const enqueued = (review.rowCount ?? 0) + (offline.rowCount ?? 0);
  const sent = await flushAdminPushNotifications();
  return { enqueued, sent };
}

/**
 * Même balayage, mais au plus une fois toutes les 2 minutes par instance.
 * Branché sur des routes très fréquentées (heartbeat de la passerelle, flux des
 * matchs) pour que les alertes partent sans dépendre d'un cron externe : le
 * déclencheur planifié historique (workflow GitHub) n'est plus opérationnel.
 */
let lastThrottledSweepAt = 0;
export async function sweepAdminAlertsThrottled(minIntervalMs = 120_000): Promise<void> {
  const now = Date.now();
  if (now - lastThrottledSweepAt < minIntervalMs) return;
  lastThrottledSweepAt = now;
  await sweepAdminAlerts();
}

/** Envoi immédiat d'un test à tous les appareils admin enregistrés. */
export async function sendAdminTestPush(
  userId: number
): Promise<{ enqueued: number; sent: number; errors: string[] }> {
  await ensureAdminPushSchema();
  const enqueued = await enqueueAdminPush({
    eventKey: `admin:test:${Date.now()}`,
    title: "Pulse Admin · test",
    body: `Notification de test envoyée par l'administrateur n°${userId}.`,
    data: { path: "/admin/sms-payments", tab: "sms" },
  });
  const sent = await flushAdminPushNotifications();
  return { enqueued, sent, errors: getLastFlushErrors() };
}
