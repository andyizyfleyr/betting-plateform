import { eq, inArray } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser, bets, comboBets, matches } from "@/db/schema";
import { getAuthUserId } from "@/lib/session";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

export async function GET(req: NextRequest) {
  try {
    await ensureSeeded();
    const uid = await getAuthUserId(req);
    if (!uid) return NextResponse.json({ error: "Non authentifié" }, { status: 401, headers });
    const [user] = await db.select({ role: appUser.role }).from(appUser).where(eq(appUser.id, uid));
    if (user?.role !== "admin") return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403, headers });
    const kind = req.nextUrl.searchParams.get("kind");
    const id = Number(req.nextUrl.searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0 || (kind !== "sport" && kind !== "combo"))
      return NextResponse.json({ error: "Pari invalide" }, { status: 400, headers });
    let ids: number[] = [];
    if (kind === "sport") {
      const [bet] = await db.select({ matchId: bets.matchId }).from(bets).where(eq(bets.id, id));
      if (!bet) return NextResponse.json({ error: "Pari introuvable" }, { status: 404, headers });
      if (bet.matchId) ids = [bet.matchId];
    } else {
      const [combo] = await db.select({ legs: comboBets.legs }).from(comboBets).where(eq(comboBets.id, id));
      if (!combo) return NextResponse.json({ error: "Combiné introuvable" }, { status: 404, headers });
      ids = [...new Set((combo.legs ?? []).filter(l => l.kind === "sport" && l.matchId).map(l => l.matchId!))];
    }
    const found = ids.length ? await db.select({ id: matches.id, source: matches.source, status: matches.status, homeTeam: matches.homeTeam, awayTeam: matches.awayTeam, homeScore: matches.homeScore, awayScore: matches.awayScore, events: matches.events }).from(matches).where(inArray(matches.id, ids)) : [];
    return NextResponse.json({ matches: found.filter(m => m.source === "virtual") }, { headers });
  } catch (err) {
    console.error("[admin virtual score]", err);
    return NextResponse.json({ error: "Impossible de charger les matchs." }, { status: 500, headers });
  }
}
