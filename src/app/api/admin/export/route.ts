import { sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { logAdminAction } from "@/lib/admin-audit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type ExportKind = "deposits" | "withdrawals" | "bets" | "players";

async function requireAdmin(req: NextRequest): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db.select({ role: appUser.role }).from(appUser).where(eq(appUser.id, uid));
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
  }
  return uid;
}

/** Échappement CSV : guillemets doublés, champ toujours entre guillemets. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  const s = value instanceof Date ? value.toISOString() : String(value);
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(header: string[], rows: unknown[][]): string {
  const lines = [header.map(cell).join(";")];
  for (const row of rows) lines.push(row.map(cell).join(";"));
  // BOM : Excel affiche correctement les accents.
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Accepte `2026-12-01` ou une date ISO complète ; renvoie null si invalide. */
function parseDay(value: string | null, endOfDay = false): string | null {
  if (!value) return null;
  const t = Date.parse(value.length <= 10 ? `${value}T00:00:00Z` : value);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  if (endOfDay && value.length <= 10) d.setUTCHours(23, 59, 59, 999);
  return d.toISOString();
}

/**
 * GET /api/admin/export?type=deposits|withdrawals|bets|players&from=2026-12-01&to=2026-12-31
 * Fichier CSV prêt pour Excel / comptabilité (séparateur « ; », accents corrects).
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    const params = req.nextUrl.searchParams;
    const type = (params.get("type") ?? "deposits") as ExportKind;
    if (!["deposits", "withdrawals", "bets", "players"].includes(type)) {
      return NextResponse.json({ error: "Type d'export inconnu" }, { status: 400 });
    }
    const from = parseDay(params.get("from"));
    const to = parseDay(params.get("to"), true);

    let header: string[] = [];
    let rows: unknown[][] = [];

    if (type === "deposits") {
      const res = await db.execute(sql`
        SELECT d.id, d.created_at, d.status, d.provider, d.amount, d.currency,
               d.provider_ref, u.id AS user_id, u.name, u.email, u.country_code
        FROM deposits d LEFT JOIN app_user u ON u.id = d.user_id
        WHERE (${from}::timestamptz IS NULL OR d.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR d.created_at <= ${to}::timestamptz)
        ORDER BY d.created_at DESC
        LIMIT 50000
      `);
      header = ["N°", "Date", "Statut", "Moyen", "Montant", "Devise", "Référence", "Joueur n°", "Nom", "E-mail", "Pays"];
      rows = (res.rows as Array<Record<string, unknown>>).map((r) => [
        r.id, r.created_at, r.status, r.provider, r.amount, r.currency,
        r.provider_ref, r.user_id, r.name, r.email, r.country_code,
      ]);
    } else if (type === "withdrawals") {
      const res = await db.execute(sql`
        SELECT w.id, w.created_at, w.processed_at, w.status, w.method, w.destination,
               w.amount, w.admin_note, u.id AS user_id, u.name, u.email
        FROM withdrawals w LEFT JOIN app_user u ON u.id = w.user_id
        WHERE (${from}::timestamptz IS NULL OR w.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR w.created_at <= ${to}::timestamptz)
        ORDER BY w.created_at DESC
        LIMIT 50000
      `);
      header = ["N°", "Demandé le", "Traité le", "Statut", "Moyen", "Destination", "Montant", "Note admin", "Joueur n°", "Nom", "E-mail"];
      rows = (res.rows as Array<Record<string, unknown>>).map((r) => [
        r.id, r.created_at, r.processed_at, r.status, r.method, r.destination,
        r.amount, r.admin_note, r.user_id, r.name, r.email,
      ]);
    } else if (type === "bets") {
      const res = await db.execute(sql`
        SELECT b.id, b.placed_at, b.status, b.stake, b.odds, b.potential_win,
               b.match_id, m.home_team, m.away_team, b.selection_label,
               u.id AS user_id, u.name, u.email
        FROM bets b
        LEFT JOIN app_user u ON u.id = b.user_id
        LEFT JOIN matches m ON m.id = b.match_id
        WHERE (${from}::timestamptz IS NULL OR b.placed_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR b.placed_at <= ${to}::timestamptz)
        ORDER BY b.placed_at DESC
        LIMIT 50000
      `);
      header = ["N°", "Placé le", "Statut", "Mise", "Cote", "Gain potentiel", "Match n°", "Domicile", "Extérieur", "Sélection", "Joueur n°", "Nom", "E-mail"];
      rows = (res.rows as Array<Record<string, unknown>>).map((r) => [
        r.id, r.placed_at, r.status, r.stake, r.odds, r.potential_win,
        r.match_id, r.home_team, r.away_team, r.selection_label, r.user_id, r.name, r.email,
      ]);
    } else {
      const res = await db.execute(sql`
        SELECT u.id, u.name, u.email, u.country_code, u.currency, u.balance,
               u.suspended, u.role, u.created_at
        FROM app_user u
        WHERE (${from}::timestamptz IS NULL OR u.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR u.created_at <= ${to}::timestamptz)
        ORDER BY u.id
        LIMIT 50000
      `);
      header = ["N°", "Nom", "E-mail", "Pays", "Devise", "Solde", "Suspendu", "Rôle", "Inscrit le"];
      rows = (res.rows as Array<Record<string, unknown>>).map((r) => [
        r.id, r.name, r.email, r.country_code, r.currency, r.balance,
        r.suspended ? "oui" : "non", r.role, r.created_at,
      ]);
    }

    const csv = toCsv(header, rows);
    const stamp = new Date().toISOString().slice(0, 10);

    await logAdminAction({
      actorId: auth,
      action: "exportCsv",
      targetType: "database",
      targetId: type,
      summary: `Export ${type} téléchargé (${rows.length} ligne(s))`,
      details: { type, from: params.get("from"), to: params.get("to"), rows: rows.length },
    }).catch(() => undefined);

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="pulse-${type}-${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/export");
  }
}
