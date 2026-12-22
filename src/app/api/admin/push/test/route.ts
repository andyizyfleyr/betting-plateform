import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { adminPushSummary, sendAdminTestPush } from "@/lib/admin-push";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST /api/admin/push/test — envoie une notification de test aux appareils admin. */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/push/test");
  try {
    const auth = await requireAdmin(req);
    if (auth instanceof NextResponse) return auth;
    const uid = auth;

    const summaryBefore = await adminPushSummary();
    if (summaryBefore.devices === 0) {
      return NextResponse.json(
        { error: "Aucun appareil admin enregistré : activez d'abord les alertes.", ...summaryBefore },
        { status: 409 }
      );
    }

    const result = await sendAdminTestPush(uid);
    const summary = await adminPushSummary();
    return NextResponse.json({
      ok: true,
      enqueued: result.enqueued,
      sent: result.sent,
      errors: result.errors,
      ...summary,
    });
  } catch (e) {
    return formatServerErrorResponse(e, "POST /api/admin/push/test");
  }
}
