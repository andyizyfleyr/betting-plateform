import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { requireUserId } from "@/lib/session";
import { getSmsPaymentByRef } from "@/lib/sms-payment/service";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/sms/[ref] — statut d'un paiement par SMS.
 * Interrogé toutes les 5 s par l'écran d'attente du joueur.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ ref: string }> }
) {
  enterDbEgressRoute("GET /api/payments/sms/[ref]");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;

    const ref = decodeURIComponent((await params).ref ?? "").trim();
    if (!/^SMS-[A-F0-9]{6,20}$/i.test(ref)) {
      return NextResponse.json({ error: "Référence invalide" }, { status: 400 });
    }

    const payment = await getSmsPaymentByRef({ userId: auth, ref });
    if (!payment) {
      return NextResponse.json({ error: "Paiement introuvable" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, payment });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/payments/sms/[ref]");
  }
}
