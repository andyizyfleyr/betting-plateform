import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { formatServerErrorResponse } from "@/lib/db-error";
import { buildDiagnostic } from "@/lib/diagnostic";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = {
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  Vary: "Cookie",
} as const;

/** GET /api/admin/diagnostic — état de santé de la plate-forme, en clair. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const report = await buildDiagnostic();
    return NextResponse.json(report, { headers: NO_STORE });
  } catch (err) {
    return formatServerErrorResponse(err, "Diagnostic indisponible");
  }
}
