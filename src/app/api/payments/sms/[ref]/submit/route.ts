import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { requireUserId } from "@/lib/session";
import { submitSmsTxn } from "@/lib/sms-payment/service";

export const dynamic = "force-dynamic";

/**
 * POST /api/payments/sms/[ref]/submit
 * Corps : { txnRef, amountLocal } — l'ID de transaction et le montant envoyé.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ ref: string }> }
) {
  enterDbEgressRoute("POST /api/payments/sms/[ref]/submit");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;

    const ref = decodeURIComponent((await params).ref ?? "").trim();
    if (!/^SMS-[A-F0-9]{6,20}$/i.test(ref)) {
      return NextResponse.json({ error: "Référence invalide" }, { status: 400 });
    }

    let body: { txnRef?: string; amountLocal?: number };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const result = await submitSmsTxn({
      userId: auth,
      ref,
      txnRef: String(body.txnRef ?? ""),
      amountLocal: Number(body.amountLocal),
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, ...(result.code ? { code: result.code } : {}) },
        { status: result.status }
      );
    }
    return NextResponse.json({ ok: true, payment: result.payment, matched: result.matched });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/payments/sms/[ref]/submit");
  }
}
