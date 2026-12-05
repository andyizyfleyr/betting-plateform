import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { logAdminAction } from "@/lib/admin-audit";
import {
  createPromoCode,
  deletePromoCode,
  ensurePromoSchema,
  listPromoCodes,
  setPromoActive,
  validateCreatePromo,
  normalizePromoCode,
} from "@/lib/promo-codes";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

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

/** GET /api/admin/promo — liste des codes promo. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensurePromoSchema();
    return NextResponse.json({ codes: await listPromoCodes() }, { headers: NO_STORE });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/promo");
  }
}

/**
 * POST /api/admin/promo
 * { action: "create", code, amount, maxUses, note, expiresAt }
 * { action: "toggle", id, active }
 * { action: "delete", id }
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensurePromoSchema();

    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      code?: string;
      amount?: number;
      maxUses?: number;
      note?: string;
      expiresAt?: string | null;
      id?: number;
      active?: boolean;
    };

    if (body.action === "toggle" && body.id) {
      const ok = await setPromoActive(Number(body.id), Boolean(body.active));
      if (!ok) return NextResponse.json({ error: "Code introuvable" }, { status: 404 });
      await logAdminAction({
        actorId: auth,
        action: body.active ? "enablePromo" : "disablePromo",
        targetType: "platform",
        targetId: body.id,
        summary: `Code promo n°${body.id} ${body.active ? "réactivé" : "désactivé"}`,
        details: { id: body.id },
      }).catch(() => undefined);
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }

    if (body.action === "delete" && body.id) {
      const ok = await deletePromoCode(Number(body.id));
      if (!ok) return NextResponse.json({ error: "Code introuvable" }, { status: 404 });
      await logAdminAction({
        actorId: auth,
        action: "deletePromo",
        targetType: "platform",
        targetId: body.id,
        summary: `Code promo n°${body.id} supprimé`,
        details: { id: body.id },
      }).catch(() => undefined);
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }

    const input = {
      code: normalizePromoCode(String(body.code ?? "")),
      amount: Number(body.amount ?? 0),
      maxUses: Number(body.maxUses ?? 0),
      note: String(body.note ?? "").slice(0, 200),
      expiresAt: body.expiresAt ? new Date(body.expiresAt).toISOString() : null,
    };
    const problem = validateCreatePromo(input);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const created = await createPromoCode(input, auth);
    await logAdminAction({
      actorId: auth,
      action: "createPromo",
      targetType: "platform",
      targetId: created.code,
      summary: `Code promo ${created.code} créé (${created.amount} · ${
        created.maxUses > 0 ? `${created.maxUses} utilisations` : "illimité"
      })`,
      details: { code: created.code, amount: created.amount, maxUses: created.maxUses },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, promo: created }, { headers: NO_STORE });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Enregistrement impossible";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
