import { NextRequest, NextResponse } from "next/server";
import { getDbEgressSnapshot, resetDbEgressMeter, enterDbEgressRoute } from "@/lib/db-egress-meter";
import { eq } from "drizzle-orm";
import { db, getDatabaseUrl } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import {
  getDatabaseInfo,
  purgeAllHistory,
  purgeTable,
  purgeTableBefore,
  testTargetDatabase,
  transferDatabase,
  PURGEABLE_TABLES,
  assertTableName,
} from "@/lib/db-admin";
import { formatServerErrorResponse } from "@/lib/db-error";
import { getArchiveStatus, runHistoryArchive } from "@/lib/archive-history";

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

/** GET /api/admin/database — état de la base active + inventaire des tables. */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/admin/database");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const url = getDatabaseUrl();
    if (!url) return NextResponse.json({ error: "DATABASE_URL absente" }, { status: 500 });
    const [info, archive] = await Promise.all([getDatabaseInfo(url), getArchiveStatus()]);
    return NextResponse.json({
      ...info,
      purgeable: [...PURGEABLE_TABLES],
      envEditable: true,
      archive,
      // Compteur mémoire des octets lus en base par route (0 requête SQL).
      egress: getDbEgressSnapshot(),
    });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/database");
  }
}

/** POST /api/admin/database — test d'URL, purge, transfert entre deux bases. */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/database");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    let body: {
      action?: string;
      url?: string;
      table?: string;
      column?: string;
      days?: number;
      confirm?: string;
      replace?: boolean;
      tables?: string[];
      direction?: string;
    };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const action = String(body.action ?? "");

    if (action === "test-target") {
      const result = await testTargetDatabase(String(body.url ?? ""));
      return NextResponse.json(result);
    }

    if (action === "transfer") {
      const result = await transferDatabase(String(body.url ?? ""), {
        replace: body.replace === true,
        tables: Array.isArray(body.tables) ? body.tables.map(String) : undefined,
        direction: body.direction === "pull" ? "pull" : "push",
      });
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (action === "reset-egress") {
      resetDbEgressMeter();
      return NextResponse.json({ ok: true, egress: getDbEgressSnapshot() });
    }

    if (action === "archive-now") {
      // Budget volontairement sous la limite de 60 s de la route.
      const result = await runHistoryArchive({ trigger: "admin", budgetMs: 45_000 });
      return NextResponse.json(result, { status: result.ok ? 200 : 503 });
    }

    if (action === "purge-table") {
      const table = assertTableName(String(body.table ?? ""));
      if (String(body.confirm ?? "").trim() !== table) {
        return NextResponse.json(
          { error: `Pour confirmer, saisis exactement « ${table} »` },
          { status: 400 }
        );
      }
      const deleted = await purgeTable(table);
      return NextResponse.json({ ok: true, deleted });
    }

    if (action === "purge-history-all") {
      const deleted = await purgeAllHistory(Number(body.days));
      const total = Object.values(deleted).reduce((sum, n) => sum + n, 0);
      return NextResponse.json({ ok: true, deleted, total });
    }

    if (action === "purge-history") {
      const table = assertTableName(String(body.table ?? ""));
      const column = assertTableName(String(body.column ?? ""));
      const days = Number(body.days);
      const deleted = await purgeTableBefore(table, column, days);
      return NextResponse.json({ ok: true, deleted });
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/admin/database");
  }
}
