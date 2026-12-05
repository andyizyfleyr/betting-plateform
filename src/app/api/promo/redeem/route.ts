import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { requireUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { schedulePushNotifications } from "@/lib/push-notifications";
import { redeemPromoCode } from "@/lib/promo-codes";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST /api/promo/redeem — { code } : crédite le solde du joueur. */
export async function POST(req: NextRequest) {
  try {
    await ensureSeeded();
    const uid = await requireUserId(req);
    if (typeof uid !== "number") return uid;

    const body = (await req.json().catch(() => ({}))) as { code?: string };
    const code = typeof body.code === "string" ? body.code : "";
    if (!code.trim()) {
      return NextResponse.json({ error: "Saisis un code" }, { status: 400 });
    }

    const result = await redeemPromoCode(uid, code);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    schedulePushNotifications();
    return NextResponse.json({
      ok: true,
      code: result.code,
      amount: result.amount,
      balance: result.balance,
    });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/promo/redeem");
  }
}
