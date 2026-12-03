import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { smsDevices } from "@/db/schema";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { ensureSeeded } from "@/db/seed";
import { verifySmsGatewayRequest } from "@/lib/sms-payment/signature";
import { ingestSmsBatch } from "@/lib/sms-payment/service";

export const dynamic = "force-dynamic";

/** Un lot ne peut pas dépasser 100 SMS (file d'attente du téléphone). */
const MAX_BATCH = 100;

/**
 * POST /api/sms-gateway/ingest — le téléphone administrateur envoie les SMS reçus.
 *
 * Authentification : HMAC-SHA256 du corps brut avec `SMS_GATEWAY_SECRET`
 * (en-têtes `x-pulse-device`, `x-pulse-timestamp`, `x-pulse-signature`).
 * Idempotence : chaque SMS porte une empreinte SHA-256 unique en base ; un renvoi
 * de la file locale ne crée donc jamais de doublon.
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/sms-gateway/ingest");
  try {
    // Le corps brut est indispensable : la signature porte sur ces octets exacts.
    const rawBody = await req.text();
    const auth = verifySmsGatewayRequest(req.headers, rawBody);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    let payload: {
      messages?: Array<{ sender?: string; body?: string; receivedAt?: string | number }>;
      appVersion?: string;
      batteryLevel?: number;
      pendingCount?: number;
    };
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Corps JSON invalide" }, { status: 400 });
    }

    const messages = Array.isArray(payload.messages) ? payload.messages.slice(0, MAX_BATCH) : [];
    if (messages.length === 0) {
      return NextResponse.json({ ok: true, results: [], accepted: 0 });
    }

    await ensureSeeded();

    const normalized = messages
      .map((m) => ({
        sender: String(m.sender ?? "").trim(),
        body: String(m.body ?? "").trim(),
        receivedAt: m.receivedAt
          ? new Date(
              typeof m.receivedAt === "number" ? m.receivedAt : Date.parse(m.receivedAt)
            ).toISOString()
          : new Date().toISOString(),
      }))
      .filter((m) => m.sender && m.body);

    const { results } = await ingestSmsBatch({
      deviceId: auth.deviceId,
      messages: normalized,
    });

    const matched = results.filter((r) => r.status === "matched").length;

    // Trace de vie de l'appareil (déjà mise à jour par le heartbeat, consolidée ici).
    await db
      .update(smsDevices)
      .set({
        lastSeenAt: new Date(),
        lastSmsAt: new Date(),
        pendingCount:
          payload.pendingCount != null && Number.isFinite(payload.pendingCount)
            ? Math.max(0, Math.round(payload.pendingCount))
            : 0,
        appVersion: payload.appVersion?.slice(0, 40) ?? sql`${smsDevices.appVersion}`,
        batteryLevel:
          payload.batteryLevel != null && Number.isFinite(payload.batteryLevel)
            ? Math.max(0, Math.min(100, Math.round(payload.batteryLevel)))
            : sql`${smsDevices.batteryLevel}`,
        smsCount: sql`${smsDevices.smsCount} + ${results.filter((r) => r.status !== "duplicate").length}`,
      })
      .where(eq(smsDevices.deviceId, auth.deviceId));

    return NextResponse.json({
      ok: true,
      accepted: results.filter((r) => r.status !== "duplicate").length,
      matched,
      duplicates: results.filter((r) => r.status === "duplicate").length,
      results,
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/sms-gateway/ingest");
  }
}
