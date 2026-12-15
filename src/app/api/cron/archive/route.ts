import { timingSafeEqual } from "crypto";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { appUser } from "@/db/schema";
import { getAuthUserId } from "@/lib/session";
import { runHistoryArchive } from "@/lib/archive-history";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function safeBearerEquals(headerValue: string | null, expectedSecret: string): boolean {
  if (!headerValue) return false;
  const expected = `Bearer ${expectedSecret}`;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * GET /api/cron/archive — archivage quotidien de l'historique vers R2.
 *
 * Appelé une fois par jour à 03h15 UTC : le cron du Worker Cloudflare
 * (`wrangler.jsonc` → `triggers.crons`) appelle ce handler via
 * `cloudflare-worker.ts`, avec `Authorization: Bearer $CRON_SECRET`.
 * Un administrateur connecté peut aussi le déclencher à la main
 * (`?dry=1` pour une estimation sans écriture).
 *
 * Les lignes ne sont supprimées qu'après vérification de l'objet R2 ; en cas d'échec,
 * rien n'est perdu et le passage suivant reprend le retard.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  enterDbEgressRoute("GET /api/cron/archive");
  if (params.size > 1 || (params.size === 1 && !params.has("dry"))) {
    return NextResponse.json(
      { error: "Seul le paramètre optionnel dry=1 est autorisé" },
      { status: 400 }
    );
  }
  const dryRun = params.get("dry") === "1";

  const cronSecret = process.env.CRON_SECRET?.trim();
  const isCron = cronSecret ? safeBearerEquals(req.headers.get("authorization"), cronSecret) : false;

  if (!isCron) {
    const uid = await getAuthUserId(req).catch(() => null);
    if (!uid) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    const [user] = await db
      .select({ role: appUser.role })
      .from(appUser)
      .where(eq(appUser.id, uid));
    if ((user?.role ?? "user") !== "admin") {
      return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
    }
  }

  const result = await runHistoryArchive({
    dryRun,
    trigger: isCron ? "cron" : "admin",
  });
  return NextResponse.json(result, { status: result.ok ? 200 : 503 });
}
