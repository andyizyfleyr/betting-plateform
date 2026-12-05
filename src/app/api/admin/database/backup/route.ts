import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, getDatabaseUrl } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { getDatabaseInfo, streamSqlBackup } from "@/lib/db-admin";
import { formatServerErrorResponse } from "@/lib/db-error";
import { logAdminAction } from "@/lib/admin-audit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function requireAdmin(req: NextRequest): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db.select().from(appUser).where(eq(appUser.id, uid));
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
  }
  return uid;
}

/**
 * GET /api/admin/database/backup[?tables=a,b] — sauvegarde SQL en flux
 * (schéma déjà créé par l'application, insertions idempotentes).
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    const url = getDatabaseUrl();
    if (!url) return NextResponse.json({ error: "DATABASE_URL absente" }, { status: 500 });

    const info = await getDatabaseInfo(url);
    const selected = (req.nextUrl.searchParams.get("tables") ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const tables = selected.length
      ? info.tables.filter((t) => selected.includes(t.name))
      : info.tables;

    // Trace de la sauvegarde : le diagnostic s'en sert pour rappeler de la refaire.
    await logAdminAction({
      actorId: auth,
      action: "exportBackup",
      targetType: "database",
      targetId: null,
      summary: `Sauvegarde téléchargée (${tables.length} table(s))`,
      details: { tables: tables.map((t) => t.name), rows: tables.reduce((n, t) => n + t.rows, 0) },
    }).catch(() => undefined);

    const stream = streamSqlBackup(tables);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    return new NextResponse(stream, {
      headers: {
        "Content-Type": "application/sql; charset=utf-8",
        "Content-Disposition": `attachment; filename="sauvegarde-pulse-${stamp}.sql"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/database/backup");
  }
}
