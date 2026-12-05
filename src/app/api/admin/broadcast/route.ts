import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { logAdminAction } from "@/lib/admin-audit";
import {
  AUDIENCES,
  audienceSizes,
  broadcastProgress,
  createBroadcast,
  drainBroadcast,
  ensureBroadcastSchema,
  listBroadcasts,
  type BroadcastAudience,
} from "@/lib/broadcast";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = {
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  Vary: "Cookie",
} as const;

async function requireAdmin(req: NextRequest): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db.select({ role: appUser.role }).from(appUser).where(eq(appUser.id, uid));
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
  }
  return uid;
}

/** GET /api/admin/broadcast — audiences joignables + historique des envois. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureBroadcastSchema();
    const [sizes, history] = await Promise.all([audienceSizes(), listBroadcasts(20)]);
    return NextResponse.json(
      { audiences: AUDIENCES, sizes, history },
      { headers: NO_STORE }
    );
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/broadcast");
  }
}

/**
 * POST /api/admin/broadcast
 * Corps : { title, body, audience, action?: "send" | "resume", id? }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureBroadcastSchema();

    const payload = (await req.json().catch(() => ({}))) as {
      title?: string;
      body?: string;
      audience?: string;
      action?: string;
      id?: number;
    };

    if (payload.action === "resume" && payload.id) {
      const progress = await drainBroadcast(Number(payload.id), 8);
      return NextResponse.json({ ok: true, progress }, { headers: NO_STORE });
    }

    const audience = String(payload.audience ?? "all") as BroadcastAudience;
    if (!AUDIENCES.some((a) => a.id === audience)) {
      return NextResponse.json({ error: "Audience inconnue" }, { status: 400 });
    }

    const result = await createBroadcast({
      actorId: auth,
      title: String(payload.title ?? ""),
      body: String(payload.body ?? ""),
      audience,
      rounds: 6,
    });
    const progress = await broadcastProgress(result.id);

    await logAdminAction({
      actorId: auth,
      action: "sendBroadcast",
      targetType: "broadcast",
      targetId: String(result.id),
      summary: `Message envoyé à ${progress.targeted} appareil(s) — « ${String(payload.title ?? "").slice(0, 40)} »`,
      details: { audience, targeted: progress.targeted, sent: progress.sent, pending: progress.pending },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, id: result.id, progress }, { headers: NO_STORE });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Envoi impossible";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
