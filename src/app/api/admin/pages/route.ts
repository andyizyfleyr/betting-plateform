import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { formatServerErrorResponse } from "@/lib/db-error";
import { logAdminAction } from "@/lib/admin-audit";
import {
  ensureContentPages,
  listAllPages,
  upsertPage,
  deletePage,
  validatePageInput,
  type PageInput,
} from "@/lib/content-pages";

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

/** GET /api/admin/pages — toutes les pages, publiées ou non. */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureContentPages();
    return NextResponse.json({ pages: await listAllPages() }, { headers: NO_STORE });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/pages");
  }
}

/** POST /api/admin/pages — création ou mise à jour (clé : l'adresse slug). */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureContentPages();

    const body = (await req.json().catch(() => ({}))) as Partial<PageInput>;
    const input: PageInput = {
      slug: String(body.slug ?? "").trim().toLowerCase(),
      title: String(body.title ?? "").trim(),
      body: String(body.body ?? ""),
      published: body.published !== false,
      showInMenu: body.showInMenu !== false,
      position: Number.isFinite(Number(body.position)) ? Number(body.position) : 0,
    };
    const problem = validatePageInput(input);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const page = await upsertPage(input, auth);
    await logAdminAction({
      actorId: auth,
      action: "savePage",
      targetType: "platform",
      targetId: page.slug,
      summary: `Page « ${page.title} » ${input.published ? "publiée" : "enregistrée en brouillon"}`,
      details: { slug: page.slug, published: input.published, length: input.body.length },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, page }, { headers: NO_STORE });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Enregistrement impossible";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/** DELETE /api/admin/pages?id=12 */
export async function DELETE(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const id = Number(req.nextUrl.searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Page invalide" }, { status: 400 });
    }
    const ok = await deletePage(id);
    if (!ok) return NextResponse.json({ error: "Page introuvable" }, { status: 404 });

    await logAdminAction({
      actorId: auth,
      action: "deletePage",
      targetType: "platform",
      targetId: id,
      summary: `Page de contenu n°${id} supprimée`,
      details: { id },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (err) {
    return formatServerErrorResponse(err, "DELETE /api/admin/pages");
  }
}
