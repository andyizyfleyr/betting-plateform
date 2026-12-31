import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { extractIdempotencyKey } from "@/lib/odds-lock";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { publicCryptoPaymentConfig } from "@/lib/crypto-payment/config";
import {
  createCryptoDeposit,
} from "@/lib/crypto-payment/deposit-service";
import { listUserCryptoDeposits } from "@/lib/crypto-payment/history";
import { maintenanceBlock } from "@/lib/maintenance";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { requireUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/crypto — configuration publique du canal USDT/TRC20
 * (adresse de réception, bornes, taux) et dépôts en cours du joueur.
 */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/payments/crypto");
  try {
    await ensureSeeded();
    // `publicCryptoPaymentConfig()` lit le réglage de façon synchrone.
    await ensureAdminSettingsWarm({ keys: ["crypto_payment"] });
    const config = publicCryptoPaymentConfig();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") {
      return NextResponse.json({ ...config, payments: [] });
    }
    const payments = await listUserCryptoDeposits(auth, 10);
    return NextResponse.json({ ...config, payments });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/payments/crypto");
  }
}

/**
 * POST /api/payments/crypto — crée une demande de dépôt USDT (TRC20).
 * Corps : { amountUsdt, idempotencyKey }
 * Le montant saisi n'est qu'une intention : seul le transfert on-chain
 * du même montant, vérifié sur TRON, déclenchera le crédit.
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/payments/crypto");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;
    const closed = await maintenanceBlock(req, "deposits");
    if (closed) return closed;

    const limit = checkRateLimit(
      `crypto:create:${auth}:${getClientIp(req)}`,
      20,
      3_600_000
    );
    if (!limit.allowed) {
      return NextResponse.json(
        {
          error: "Trop de demandes en peu de temps. Réessayez dans une heure.",
          code: "RATE_LIMITED",
        },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    let body: { amountUsdt?: unknown; idempotencyKey?: string };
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

    const result = await createCryptoDeposit({
      userId: auth,
      amountUsdt: body.amountUsdt,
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
    return formatServerErrorResponse(err, "POST /api/payments/crypto");
  }
}
