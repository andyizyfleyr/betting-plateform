import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { appUser } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";

/**
 * Exige une session administrateur valide sur un Route Handler Node.
 * - Effectue une projection minimale (`id`, `role`) pour éviter de charger toute
 *   la ligne `app_user` (dont `passwordHash`) et limiter l'egress PostgreSQL.
 * - Efface le cookie obsolète en `401` pour éviter toute boucle avec `proxy.ts`.
 */
export async function requireAdmin(
  req: NextRequest
): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json(
      { error: "Non authentifié" },
      { status: 401 }
    );
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db
    .select({ id: appUser.id, role: appUser.role })
    .from(appUser)
    .where(eq(appUser.id, uid))
    .limit(1);
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json(
      { error: "Accès réservé à l'administrateur" },
      { status: 403 }
    );
  }
  return uid;
}
