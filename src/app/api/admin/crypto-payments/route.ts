import { NextRequest, NextResponse } from "next/server";
import { count, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { cryptoDeposits } from "@/db/schema";
import { requireAdmin } from "@/lib/admin-auth";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { formatServerErrorResponse } from "@/lib/db-error";
import {
  ensureAdminSettingsWarm,
  saveAdminSetting,
  type CryptoPaymentSettings,
} from "@/lib/admin-settings-server";
import {
  MAX_CRYPTO_WINDOW_MINUTES,
  cryptoPaymentEnabled,
  cryptoPaymentSettings,
  cryptoReceivingAddress,
  cryptoSettingsEnabled,
  microToUsdtNumber,
} from "@/lib/crypto-payment/config";
import { runCryptoMonitoringTick } from "@/lib/crypto-payment/monitoring";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Vue complète du canal USDT pour l'onglet admin (réglages + état + demandes récentes). */
async function getCryptoOverview() {
  const config = cryptoPaymentSettings();
  const address = cryptoReceivingAddress();

  const [openRow, verifyingRow, detectedRow, creditedRow, recent] = await Promise.all([
    db
      .select({ n: count() })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.status, "awaiting_transfer")),
    db
      .select({ n: count() })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.status, "verifying")),
    db
      .select({ n: count() })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.status, "detected")),
    db
      .select({
        n: count(),
        totalEur: sql<number>`coalesce(sum(${cryptoDeposits.creditedAmountEur}), 0)`,
      })
      .from(cryptoDeposits)
      .where(eq(cryptoDeposits.status, "credited")),
    db
      .select()
      .from(cryptoDeposits)
      .orderBy(desc(cryptoDeposits.createdAt))
      .limit(15),
  ]);

  return {
    config,
    /** Réglage effectif (onglet dédié OU ancienne case des moyens de paiement). */
    settingsEnabled: cryptoSettingsEnabled(),
    /** Adresse env. présente et valide — le diagnostic clé quand l'option reste masquée. */
    addressConfigured: address !== null,
    receivingAddress: address,
    enabled: cryptoPaymentEnabled(),
    stats: {
      awaitingTransfer: Number(openRow[0]?.n ?? 0),
      verifying: Number(verifyingRow[0]?.n ?? 0),
      detected: Number(detectedRow[0]?.n ?? 0),
      creditedCount: Number(creditedRow[0]?.n ?? 0),
      creditedTotalEur: Number(creditedRow[0]?.totalEur ?? 0),
    },
    deposits: recent.map((d) => ({
      ref: d.ref,
      userId: d.userId,
      status: d.status,
      amountUsdt: microToUsdtNumber(d.expectedAmountMicro),
      amountEur: d.amountEur,
      creditedAmountEur: d.creditedAmountEur,
      txHash: d.txHash,
      failCode: d.failCode,
      attempts: d.attempts,
      createdAt: d.createdAt.toISOString(),
    })),
  };
}

/** GET /api/admin/crypto-payments — état complet du canal USDT (TRON). */
export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/admin/crypto-payments");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureAdminSettingsWarm({ keys: ["crypto_payment", "payments"] });
    return NextResponse.json({ ok: true, ...(await getCryptoOverview()) });
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/admin/crypto-payments");
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/**
 * POST /api/admin/crypto-payments — actions d'administration.
 * action: "saveConfig" | "tick" (relance manuelle de la surveillance blockchain)
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/admin/crypto-payments");
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;
    await ensureAdminSettingsWarm({ keys: ["crypto_payment", "payments"] });

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }
    const action = String(body.action ?? "");

    if (action === "saveConfig") {
      const raw = (body.config ?? {}) as Partial<CryptoPaymentSettings>;
      const current = cryptoPaymentSettings();
      const minUsdt = clampNum(raw.minUsdt, 0.000001, 1_000_000, current.minUsdt);
      const next: CryptoPaymentSettings = {
        enabled: raw.enabled === true,
        windowMinutes: clampInt(raw.windowMinutes, 5, MAX_CRYPTO_WINDOW_MINUTES, current.windowMinutes),
        maxOpenPerUser: clampInt(raw.maxOpenPerUser, 1, 10, current.maxOpenPerUser),
        maxSubmitsPerHour: clampInt(raw.maxSubmitsPerHour, 1, 60, current.maxSubmitsPerHour),
        maxAttemptsPerDeposit: clampInt(raw.maxAttemptsPerDeposit, 1, 20, current.maxAttemptsPerDeposit),
        minUsdt,
        maxUsdt: clampNum(raw.maxUsdt, minUsdt, 10_000_000, current.maxUsdt),
        usdtEurRate: clampNum(raw.usdtEurRate, 0.000001, 100, current.usdtEurRate),
        requiredConfirmations: clampInt(raw.requiredConfirmations, 1, 200, current.requiredConfirmations),
      };
      await saveAdminSetting("crypto_payment", next as unknown as Record<string, unknown>);
      // `saveAdminSetting` place déjà la valeur dans le cache : ne pas l'invalider.
      return NextResponse.json({ ok: true, ...(await getCryptoOverview()) });
    }

    if (action === "tick") {
      const result = await runCryptoMonitoringTick();
      return NextResponse.json({
        ok: true,
        tick: result,
        ...(await getCryptoOverview()),
      });
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/admin/crypto-payments");
  }
}
