import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import { submitCryptoTxid } from "@/lib/crypto-payment/deposit-service";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { requireUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/payments/crypto/[ref]/submit
 * Corps : { txHash } — le TXID du transfert USDT (TRC20) envoyé par le joueur.
 * Le serveur revérifie intégralement la transaction sur TRON (existence,
 * token, destinataire, montant exact, confirmations) avant tout crédit.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ ref: string }> }
) {
  enterDbEgressRoute("POST /api/payments/crypto/[ref]/submit");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;

    const ref = decodeURIComponent((await params).ref ?? "").trim();
    if (!/^CRY-[A-F0-9]{6,20}$/i.test(ref)) {
      return NextResponse.json({ error: "Référence invalide" }, { status: 400 });
    }

    const limit = checkRateLimit(
      `crypto:submit:${auth}:${getClientIp(req)}`,
      30,
      3_600_000
    );
    if (!limit.allowed) {
      return NextResponse.json(
        {
          error: "Trop de vérifications en peu de temps. Réessayez dans une heure.",
          code: "RATE_LIMITED",
        },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
      );
    }

    let body: { txHash?: unknown; txid?: unknown };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const result = await submitCryptoTxid({
      userId: auth,
      ref,
      txHash: body.txHash ?? body.txid,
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
      matched: result.matched,
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/payments/crypto/[ref]/submit");
  }
}
