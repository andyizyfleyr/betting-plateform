import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import {
  adminPushSummary,
  detectPushKind,
  registerAdminPushToken,
  sweepAdminAlerts,
  unregisterAdminPushToken,
  type AdminPushKind,
} from "@/lib/admin-push";
import { fcmConfigured } from "@/lib/fcm";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** GET /api/admin/push — état des appareils admin + balayage des alertes. */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/admin/push");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    // Un passage de l'app admin suffit à vider les alertes en attente, même si
    // le cron n'a pas tourné (le déclencheur planifié peut être indisponible).
    await sweepAdminAlerts().catch((e) => console.error("[admin-push] sweep", e));
    const summary = await adminPushSummary();
    // `fcmConfigured` permet à l'app d'annoncer si le serveur peut déjà servir
    // les jetons Firebase (clé de service présente côté Vercel).
    return NextResponse.json({ ok: true, ...summary, fcmConfigured: fcmConfigured() });
  } catch (e) {
    return formatServerErrorResponse(e, "GET /api/admin/push");
  }
}

/** POST /api/admin/push — enregistre le jeton push de l'appareil admin. */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/push");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const body = await req.json().catch(() => null);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (token.length < 20) {
      return NextResponse.json({ error: "Jeton de notification invalide" }, { status: 400 });
    }
    const declared = typeof body?.kind === "string" ? body.kind : null;
    const kind: AdminPushKind =
      declared === "expo" || declared === "fcm" ? declared : detectPushKind(token);
    await registerAdminPushToken({
      userId: auth,
      token,
      platform: typeof body?.platform === "string" ? body.platform : null,
      kind,
    });
    const summary = await adminPushSummary();
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    return formatServerErrorResponse(e, "POST /api/admin/push");
  }
}

/** DELETE /api/admin/push — oublie cet appareil (désactivation des alertes). */
export async function DELETE(req: NextRequest) {
  enterDbEgressRoute("DELETE /api/admin/push");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const body = await req.json().catch(() => null);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token) return NextResponse.json({ error: "Jeton manquant" }, { status: 400 });
    await unregisterAdminPushToken({ token, userId: auth });
    const summary = await adminPushSummary();
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    return formatServerErrorResponse(e, "DELETE /api/admin/push");
  }
}
