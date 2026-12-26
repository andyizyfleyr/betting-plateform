import { NextRequest, NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { getDepositStatus } from "@/lib/payments";
import { requireUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureSeeded();
  const auth = await requireUserId(req);
  if (typeof auth !== "number") return auth;
  const ref = req.nextUrl.searchParams.get("ref")?.trim();
  if (!ref || ref.length > 160) {
    return NextResponse.json({ error: "Référence manquante ou invalide" }, { status: 400 });
  }
  const status = await getDepositStatus(ref, auth);
  return NextResponse.json(status);
}