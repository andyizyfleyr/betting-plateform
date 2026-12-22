import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { formatServerErrorResponse } from "@/lib/db-error";
import { listAdminActions } from "@/lib/admin-audit";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  Vary: "Cookie",
} as const;

/**
 * GET /api/admin/audit?limit=100&action=setBalance&actorId=3&days=30
 * Journal d'audit : qui a fait quoi, quand, sur quoi.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    const sp = req.nextUrl.searchParams;
    const limit = Number(sp.get("limit") ?? 100);
    const days = Number(sp.get("days") ?? 30);
    const actionParam = sp.get("action") ?? "all";
    const actorParam = Number(sp.get("actorId") ?? 0);

    const page = await listAdminActions({
      limit: Number.isFinite(limit) ? limit : 100,
      days: Number.isFinite(days) ? days : 30,
      action: actionParam,
      actorId: Number.isFinite(actorParam) && actorParam > 0 ? actorParam : null,
    });
    return NextResponse.json(page, { headers: NO_STORE });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/audit");
  }
}
