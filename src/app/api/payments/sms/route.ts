import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { extractIdempotencyKey } from "@/lib/odds-lock";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { requireUserId } from "@/lib/session";
import { publicSmsPaymentConfig } from "@/lib/sms-payment/config";
import { createSmsPayment, listUserSmsPayments } from "@/lib/sms-payment/service";
import { maintenanceBlock } from "@/lib/maintenance";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/sms — configuration publique du canal (numéros, USSD)
 * et paiements en cours du joueur.
 */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/payments/sms");
  try {
    await ensureSeeded();
    // `publicSmsPaymentConfig()` lit le réglage de façon synchrone.
    await ensureAdminSettingsWarm({ keys: ["sms_payment"] });
    const config = publicSmsPaymentConfig();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") {
      return NextResponse.json({ ...config, payments: [] });
    }
    const payments = await listUserSmsPayments(auth, 10);
    return NextResponse.json({ ...config, payments });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/payments/sms");
  }
}

/**
 * POST /api/payments/sms — crée une demande de paiement par SMS.
 * Corps : { amountLocal, operator?, idempotencyKey }
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/payments/sms");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;
    const closed = await maintenanceBlock(req, "deposits");
    if (closed) return closed;

    let body: {
      amountLocal?: number;
      operator?: string;
      idempotencyKey?: string;
    };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const idempotencyKey = extractIdempotencyKey(
      body.idempotencyKey,
      req.headers.get("idempotency-key")
    );
    if (!idempotencyKey) {
      return NextResponse.json(
        { error: "Clé d'idempotence manquante ou invalide" },
        { status: 400 }
      );
    }

    const result = await createSmsPayment({
      userId: auth,
      amountLocal: Number(body.amountLocal),
      operator: body.operator ?? null,
      idempotencyKey,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, ...(result.code ? { code: result.code } : {}) },
        { status: result.status }
      );
    }
    return NextResponse.json({
      ok: true,
      payment: result.payment,
      ...(result.deduplicated ? { deduplicated: true } : {}),
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/payments/sms");
  }
}
