import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { verifySmsGatewayRequest } from "@/lib/sms-payment/signature";
import { recordDeviceHeartbeat } from "@/lib/sms-payment/service";

export const dynamic = "force-dynamic";

/**
 * POST /api/sms-gateway/heartbeat — signal de vie du téléphone administrateur.
 * Envoyé toutes les minutes par le service au premier plan ; l'admin affiche une
 * alerte si le dernier signal date de plus de 5 minutes.
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/sms-gateway/heartbeat");
  try {
    const rawBody = await req.text();
    const auth = verifySmsGatewayRequest(req.headers, rawBody);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    let payload: {
      label?: string;
      appVersion?: string;
      batteryLevel?: number;
      pendingCount?: number;
    } = {};
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return NextResponse.json({ error: "Corps JSON invalide" }, { status: 400 });
    }

    await ensureSeeded();
    await recordDeviceHeartbeat({
      deviceId: auth.deviceId,
      label: payload.label ?? null,
      appVersion: payload.appVersion ?? null,
      batteryLevel: payload.batteryLevel ?? null,
      pendingCount: payload.pendingCount ?? 0,
    });

    return NextResponse.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/sms-gateway/heartbeat");
  }
}
