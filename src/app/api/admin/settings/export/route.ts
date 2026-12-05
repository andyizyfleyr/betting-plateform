import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { logAdminAction } from "@/lib/admin-audit";
import {
  getAllAdminSettings,
  saveAdminSetting,
  invalidateAdminSettingsCache,
  ADMIN_SETTINGS_CATALOG,
  type AdminSettingKey,
} from "@/lib/admin-settings-server";
import { refreshCurrencyAdminOverrides } from "@/lib/currency-admin";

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

/**
 * GET /api/admin/settings/export — fichier JSON de tous les réglages.
 * Sert de filet de sécurité léger : rejouable en un clic depuis l'admin.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const settings = await getAllAdminSettings();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    await logAdminAction({
      actorId: auth,
      action: "exportSettings",
      targetType: "setting",
      targetId: null,
      summary: "Réglages exportés",
      details: { keys: Object.keys(settings) },
    }).catch(() => undefined);

    return new NextResponse(
      JSON.stringify(
        { kind: "pulse-settings", version: 1, exportedAt: new Date().toISOString(), settings },
        null,
        2
      ),
      {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="reglages-pulse-${stamp}.json"`,
          "Cache-Control": "no-store",
        },
      }
    );
  } catch {
    return NextResponse.json({ error: "Export impossible" }, { status: 500 });
  }
}

/**
 * POST /api/admin/settings/export — restauration des réglages.
 * Corps : { settings: { cashout: {...}, maintenance: {...} } }
 * Chaque clé est revalidée par le catalogue : une valeur douteuse est ignorée,
 * jamais écrite. Tout est journalisé (restoreSettings).
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    const body = (await req.json().catch(() => ({}))) as {
      settings?: Record<string, unknown>;
    };
    const incoming = body.settings;
    if (!incoming || typeof incoming !== "object") {
      return NextResponse.json({ error: "Fichier invalide : clé « settings » attendue" }, { status: 400 });
    }

    const applied: string[] = [];
    const rejected: string[] = [];
    const unknown: string[] = [];

    for (const [key, value] of Object.entries(incoming)) {
      if (!(key in ADMIN_SETTINGS_CATALOG)) {
        unknown.push(key);
        continue;
      }
      const entry = ADMIN_SETTINGS_CATALOG[key as AdminSettingKey];
      let ok = false;
      try {
        ok = Boolean(entry.validate(value));
      } catch {
        ok = false;
      }
      if (!ok) {
        rejected.push(key);
        continue;
      }
      try {
        await saveAdminSetting(key as AdminSettingKey, value as Record<string, unknown>);
        applied.push(key);
      } catch {
        rejected.push(key);
      }
    }

    invalidateAdminSettingsCache();
    await refreshCurrencyAdminOverrides().catch(() => undefined);

    await logAdminAction({
      actorId: auth,
      action: "restoreSettings",
      targetType: "setting",
      targetId: null,
      summary: `Réglages restaurés (${applied.length} appliqué(s), ${rejected.length} refusé(s))`,
      details: { applied, rejected, unknown },
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, applied, rejected, unknown }, { headers: NO_STORE });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Restauration impossible";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
