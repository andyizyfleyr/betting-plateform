import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appUser } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { adminPushSummary, sendAdminTestPush } from "@/lib/admin-push";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST /api/admin/push/test — envoie une notification de test aux appareils admin. */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/push/test");
  try {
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
