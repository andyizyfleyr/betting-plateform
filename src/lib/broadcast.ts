/**
 * Diffusion d'un message de l'administrateur vers les téléphones des joueurs.
 *
 * Le message passe par la file existante (`push_outbox`) : chaque appareil reçoit
 * une ligne, l'envoi réel est fait par `flushPushNotifications`. Un joueur qui a
 * coupé les notifications (`app_user.notifications = false`) n'est jamais touché.
 *
 * Aucune donnée sensible : titre, texte et audience uniquement.
 */

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { flushPushNotifications } from "@/lib/push-notifications";

export type BroadcastAudience = "all" | "active7" | "inactive30" | "balance" | "no_deposit";

export const AUDIENCES: { id: BroadcastAudience; label: string; hint: string }[] = [
  { id: "all", label: "Tous les joueurs", hint: "Tout compte dont les notifications sont actives" },
  { id: "active7", label: "Actifs (7 derniers jours)", hint: "Ils ont parié cette semaine" },
  { id: "inactive30", label: "Endormis (30 jours sans pari)", hint: "Idéal pour une relance" },
  { id: "balance", label: "Avec de l'argent sur le compte", hint: "Solde supérieur à 0" },
  { id: "no_deposit", label: "Jamais déposé", hint: "Inscription sans dépôt validé" },
];

/** DDL idempotente : historique des diffusions. */
export async function ensureBroadcastSchema(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS admin_broadcasts (
      id serial PRIMARY KEY,
      title text NOT NULL,
      body text NOT NULL,
      audience text NOT NULL,
      targeted integer NOT NULL DEFAULT 0,
      actor_id integer,
      created_at timestamp DEFAULT now() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS admin_broadcasts_created_idx ON admin_broadcasts (created_at DESC)
  `);
}

/** Filtre SQL d'audience appliqué aux comptes joueurs. */
function audienceFilter(audience: BroadcastAudience) {
  switch (audience) {
    case "active7":
      return sql`AND EXISTS (
        SELECT 1 FROM bets b WHERE b.user_id = u.id AND b.created_at > now() - interval '7 days'
      )`;
    case "inactive30":
      return sql`AND NOT EXISTS (
        SELECT 1 FROM bets b WHERE b.user_id = u.id AND b.created_at > now() - interval '30 days'
      )`;
    case "balance":
      return sql`AND u.balance > 0`;
    case "no_deposit":
      return sql`AND NOT EXISTS (
        SELECT 1 FROM deposits d WHERE d.user_id = u.id AND d.status = 'credited'
      )`;
    case "all":
    default:
      return sql``;
  }
}

/** Nombre d'appareils réellement joignables pour une audience. */
export async function countAudience(audience: BroadcastAudience): Promise<number> {
  const filter = audienceFilter(audience);
  const res = await db.execute(sql`
    SELECT COUNT(DISTINCT d.token)::int AS n
    FROM push_devices d
    JOIN app_user u ON u.id = d.user_id
    WHERE u.notifications = true ${filter}
  `);
  return Number((res.rows?.[0] as { n?: number } | undefined)?.n ?? 0);
}

export async function audienceSizes(): Promise<Record<BroadcastAudience, number>> {
  const entries = await Promise.all(
    AUDIENCES.map(async (a) => [a.id, await countAudience(a.id)] as const)
  );
  return Object.fromEntries(entries) as Record<BroadcastAudience, number>;
}

export interface BroadcastResult {
  id: number;
  targeted: number;
  sentNow: number;
}

/**
 * Crée la diffusion et met les messages en file.
 * `rounds` : nombre de lots de 100 envoyés immédiatement (le reste part au tick).
 */
export async function createBroadcast(input: {
  actorId: number;
  title: string;
  body: string;
  audience: BroadcastAudience;
  rounds?: number;
}): Promise<BroadcastResult> {
  const title = input.title.trim().slice(0, 80);
  const body = input.body.trim().slice(0, 400);
  if (!title || !body) throw new Error("Titre et message obligatoires");

  const filter = audienceFilter(input.audience);
  const inserted = await db.execute(sql`
    WITH b AS (
      INSERT INTO admin_broadcasts (title, body, audience, actor_id)
      VALUES (${title}, ${body}, ${input.audience}, ${input.actorId})
      RETURNING id
    ),
    targets AS (
      SELECT DISTINCT d.token, b.id AS broadcast_id
      FROM b
      JOIN push_devices d ON true
      JOIN app_user u ON u.id = d.user_id
      WHERE u.notifications = true ${filter}
    ),
    queued AS (
      INSERT INTO push_outbox (token, event_key, title, body, data)
      SELECT t.token, 'broadcast:' || t.broadcast_id, ${title}, ${body},
             jsonb_build_object('path', '/')
      FROM targets t
      ON CONFLICT (token, event_key) DO NOTHING
      RETURNING 1
    )
    SELECT b.id AS id, (SELECT COUNT(*)::int FROM targets) AS targeted
    FROM b
  `);

  const row = (inserted.rows?.[0] ?? {}) as { id?: number; targeted?: number };
  const id = Number(row.id ?? 0);
  const targeted = Number(row.targeted ?? 0);

  await db.execute(
    sql`UPDATE admin_broadcasts SET targeted = ${targeted} WHERE id = ${id}`
  );

  const rounds = Math.min(Math.max(input.rounds ?? 6, 0), 10);
  let sentNow = 0;
  for (let i = 0; i < rounds; i += 1) {
    const before = await broadcastProgress(id);
    if (before.pending <= 0) break;
    await flushPushNotifications({ skipEnqueue: true }).catch(() => undefined);
    const after = await broadcastProgress(id);
    if (after.sent <= before.sent) break; // plus rien d'envoyable
    sentNow = after.sent;
  }

  return { id, targeted, sentNow };
}

export interface BroadcastProgress {
  targeted: number;
  sent: number;
  pending: number;
  failed: number;
}

export async function broadcastProgress(id: number): Promise<BroadcastProgress> {
  const res = await db.execute(sql`
    SELECT
      (SELECT targeted FROM admin_broadcasts WHERE id = ${id}) AS targeted,
      COUNT(*) FILTER (WHERE o.sent_at IS NOT NULL)::int AS sent,
      COUNT(*) FILTER (WHERE o.sent_at IS NULL AND o.attempts >= 5)::int AS failed,
      COUNT(*) FILTER (WHERE o.sent_at IS NULL AND o.attempts < 5)::int AS pending
    FROM push_outbox o
    WHERE o.event_key = 'broadcast:' || ${id}
  `);
  const row = (res.rows?.[0] ?? {}) as {
    targeted?: number | null;
    sent?: number;
    failed?: number;
    pending?: number;
  };
  return {
    targeted: Number(row.targeted ?? 0),
    sent: Number(row.sent ?? 0),
    failed: Number(row.failed ?? 0),
    pending: Number(row.pending ?? 0),
  };
}

export interface BroadcastRow extends BroadcastProgress {
  id: number;
  title: string;
  body: string;
  audience: BroadcastAudience;
  createdAt: string;
  actorId: number | null;
}

export async function listBroadcasts(limit = 20): Promise<BroadcastRow[]> {
  const res = await db.execute(sql`
    SELECT b.id, b.title, b.body, b.audience, b.targeted, b.actor_id, b.created_at,
      COUNT(o.*) FILTER (WHERE o.sent_at IS NOT NULL)::int AS sent,
      COUNT(o.*) FILTER (WHERE o.sent_at IS NULL AND o.attempts >= 5)::int AS failed,
      COUNT(o.*) FILTER (WHERE o.sent_at IS NULL AND o.attempts < 5)::int AS pending
    FROM admin_broadcasts b
    LEFT JOIN push_outbox o ON o.event_key = 'broadcast:' || b.id
    GROUP BY b.id
    ORDER BY b.created_at DESC
    LIMIT ${Math.min(Math.max(limit, 1), 100)}
  `);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    body: String(r.body),
    audience: String(r.audience) as BroadcastAudience,
    targeted: Number(r.targeted ?? 0),
    sent: Number(r.sent ?? 0),
    failed: Number(r.failed ?? 0),
    pending: Number(r.pending ?? 0),
    actorId: r.actor_id === null || r.actor_id === undefined ? null : Number(r.actor_id),
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

/** Relance l'envoi de ce qui reste en file (bouton « Poursuivre l'envoi »). */
export async function drainBroadcast(id: number, rounds = 6): Promise<BroadcastProgress> {
  const max = Math.min(Math.max(rounds, 1), 10);
  for (let i = 0; i < max; i += 1) {
    const before = await broadcastProgress(id);
    if (before.pending <= 0) return before;
    await flushPushNotifications({ skipEnqueue: true }).catch(() => undefined);
    const after = await broadcastProgress(id);
    if (after.sent <= before.sent) return after;
  }
  return broadcastProgress(id);
}
