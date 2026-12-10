import { NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { getBettingLimits } from "@/lib/betting-limits";

export const dynamic = "force-dynamic";
export async function GET() {
  await ensureSeeded();
  // Configuration quasi statique (mises min/max) : servi90 s depuis le CDN Edge
  // plutôt que `no-store` — le client ne re-poll que toutes les30 s, et les autres
  // visiteurs n'ont plus besoin de réveiller Neon pour la même réponse.
  return NextResponse.json(await getBettingLimits(), {
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=90, stale-while-revalidate=120",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
