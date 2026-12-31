import { NextResponse } from "next/server";
import { ensureAdminSettingsWarm } from "@/lib/admin-settings-server";
import { publicPaymentClientConfig } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function GET() {
  // `publicPaymentClientConfig()` lit les réglages de façon SYNCHRONE : sans
  // cache chaud, il retombe sur les defaults (SMS masqué, comptes vides).
  await ensureAdminSettingsWarm({ keys: ["payments", "sms_payment", "crypto_payment"] });
  return NextResponse.json(publicPaymentClientConfig());
}
