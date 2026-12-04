import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appUser } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import {
  ensureAdminSettingsWarm,
  saveAdminSetting,
  type SmsPaymentAccount,
  type SmsPaymentSettings,
} from "@/lib/admin-settings-server";
import { sweepAdminAlerts } from "@/lib/admin-push";
import { MAX_SMS_WINDOW_MINUTES, smsPaymentSettings } from "@/lib/sms-payment/config";
import {
  adminAttachSms,
  adminRejectSmsPayment,
  adminValidateSmsPayment,
  getAdminSmsOverview,
  ingestSmsBatch,
  resetSmsTestData,
} from "@/lib/sms-payment/service";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function requireAdmin(req: NextRequest): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db.select().from(appUser).where(eq(appUser.id, uid));
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
  }
  return uid;
}

/** GET /api/admin/sms-payments — état complet du canal SMS. */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/admin/sms-payments");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    // Les alertes push admin profitent de chaque ouverture de l'onglet SMS.
    void sweepAdminAlerts().catch((e) => console.error("[admin-push] sweep", e));
    // Lectures sync (smsPaymentSettings) : garantir un cache chaud et frais.
    await ensureAdminSettingsWarm({ keys: ["sms_payment"] });
    const overview = await getAdminSmsOverview();
    return NextResponse.json({ ok: true, ...overview });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/sms-payments");
  }
}

/**
 * POST /api/admin/sms-payments — actions d'administration.
 * action: "validate" | "reject" | "attachSms" | "saveConfig" | "simulateSms"
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/sms-payments");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    const adminId = auth;
    // Le formulaire fusionne avec l'état courant : le cache doit être chaud,
    // sinon `current` vaudrait les valeurs par défaut (numéros vides).
    await ensureAdminSettingsWarm({ keys: ["sms_payment"] });

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }
    const action = String(body.action ?? "");

    if (action === "validate") {
      const result = await adminValidateSmsPayment({
        paymentId: Number(body.paymentId),
        adminId,
        note: String(body.note ?? ""),
        smsId: body.smsId != null ? Number(body.smsId) : null,
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({
        ok: true,
        creditedLocal: result.creditedLocal,
        ...(await getAdminSmsOverview()),
      });
    }

    if (action === "reject") {
      const result = await adminRejectSmsPayment({
        paymentId: Number(body.paymentId),
        adminId,
        note: String(body.note ?? ""),
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ ok: true, ...(await getAdminSmsOverview()) });
    }

    if (action === "attachSms") {
      const result = await adminAttachSms({
        smsId: Number(body.smsId),
        paymentId: Number(body.paymentId),
        adminId,
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({
        ok: true,
        matched: result.matched,
        note: result.note ?? null,
        ...(result.matched ? await getAdminSmsOverview() : {}),
      });
    }

    if (action === "saveConfig") {
      const raw = (body.config ?? {}) as Partial<SmsPaymentSettings>;
      const current = smsPaymentSettings();
      const accounts: SmsPaymentAccount[] = Array.isArray(raw.accounts)
        ? raw.accounts.slice(0, 6).map((a) => ({
            operator: (["mtn", "moov", "celtiis"] as const).includes(a.operator)
              ? a.operator
              : "mtn",
            label: String(a.label ?? "").slice(0, 60) || "Mobile Money",
            number: String(a.number ?? "").replace(/[^\d+]/g, "").slice(0, 20),
            ussd: String(a.ussd ?? "").replace(/[^\d*#+]/g, "").slice(0, 20),
            senders: Array.isArray(a.senders)
              ? a.senders.map((s) => String(s).slice(0, 40)).filter(Boolean).slice(0, 12)
              : [],
          }))
        : current.accounts;

      const next: SmsPaymentSettings = {
        enabled: raw.enabled === true,
        windowMinutes: clampInt(raw.windowMinutes, 5, MAX_SMS_WINDOW_MINUTES, current.windowMinutes),
        maxOpenPerUser: clampInt(raw.maxOpenPerUser, 1, 10, current.maxOpenPerUser),
        maxSubmitsPerHour: clampInt(raw.maxSubmitsPerHour, 1, 30, current.maxSubmitsPerHour),
        senderWhitelist: Array.isArray(raw.senderWhitelist)
          ? raw.senderWhitelist.map((s) => String(s).slice(0, 40)).filter(Boolean).slice(0, 20)
          : current.senderWhitelist,
        accounts,
      };

      await saveAdminSetting("sms_payment", next as unknown as Record<string, unknown>);
      // PAS d'invalidation ici : `saveAdminSetting` a déjà placé la nouvelle
      // valeur dans le cache. Vider le cache juste après faisait relire
      // `DEFAULT_SMS_PAYMENT` par `smsPaymentSettings()` (numéros vides,
      // `enabled: false`) : l'aperçu renvoyé écrasait le formulaire à l'écran.
      return NextResponse.json({ ok: true, ...(await getAdminSmsOverview()) });
    }

    if (action === "resetSmsTest") {
      // Outil de test : libère les ID opérateur déjà utilisés (le verrou
      // TXN_ALREADY_USED interdit sinon de rejouer un même ID).
      const report = await resetSmsTestData();
      console.info("[sms-test] purge", report);
      return NextResponse.json({ ok: true, report, ...(await getAdminSmsOverview()) });
    }

    if (action === "simulateSms") {
      // Outil de test : injecte un SMS comme s'il venait du téléphone.
      const sender = String(body.sender ?? "").slice(0, 80);
      const text = String(body.body ?? "").slice(0, 2_000);
      if (!sender || !text) {
        return NextResponse.json({ error: "Expéditeur et message requis" }, { status: 400 });
      }
      const { results } = await ingestSmsBatch({
        deviceId: "admin-console",
        messages: [{ sender, body: text, receivedAt: new Date().toISOString() }],
      });
      return NextResponse.json({ ok: true, results, ...(await getAdminSmsOverview()) });
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/admin/sms-payments");
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
