import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import {
  getCryptoDepositByRef,
  publicCryptoDeposit,
} from "@/lib/crypto-payment/deposit-service";
import { requireUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/payments/crypto/[ref] — statut d'une demande du joueur.
 * Si un TXID est en vérification, la chaîne est re-consultée (throttée côté
 * service) : la réponse reflète toujours l'état on-chain le plus frais.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ ref: string }> }
) {
  enterDbEgressRoute("GET /api/payments/crypto/[ref]");
  try {
    await ensureSeeded();
    const auth = await requireUserId(req);
    if (typeof auth !== "number") return auth;

    const ref = decodeURIComponent((await params).ref ?? "").trim();
    if (!/^CRY-[A-F0-9]{6,20}$/i.test(ref)) {
      return NextResponse.json({ error: "Référence invalide" }, { status: 400 });
    }

    const row = await getCryptoDepositByRef({ userId: auth, ref });
    if (!row) {
      return NextResponse.json(
        { error: "Demande de dépôt introuvable" },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, payment: publicCryptoDeposit(row) });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/payments/crypto/[ref]");
  }
}
