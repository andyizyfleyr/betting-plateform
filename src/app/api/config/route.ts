import { NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { DEPOSIT_BONUS_PERCENTS } from "@/lib/admin-settings";
import { getMaintenanceState, publicMaintenancePayload } from "@/lib/maintenance";
import { getPlayerTexts } from "@/lib/admin-settings-server";
import {
  getCurrencyRatesSettings,
  getAdminSetting,
  getBrandingSettings,
  getWelcomeBonusSettings,
  type CurrencyPresetsSettings,
} from "@/lib/admin-settings-server";
import {
  getCurrencyOverrides,
  setCurrencyPresetOverrides,
  setCurrencyRateOverrides,
} from "@/lib/countries";

export const dynamic = "force-dynamic";

/** Codes de transfert activés côté serveur (même condition que l'API dédiée). */
function transferCodesFlag(): boolean {
  return (
    process.env.TRANSFER_CODES_ENABLED === "true" &&
    /^[a-fA-F0-9]{64}$/.test(process.env.TRANSFER_CODE_SECRET ?? "")
  );
}

/**
 * GET /api/config — Configuration publique côté client (taux de change + paliers devises).
 *
 * Le client l'appelle une fois au démarrage et applique les overrides dans le cache
 * en mémoire de `countries.ts` via `setCurrencyRateOverrides` / `setCurrencyPresetOverrides`.
 * Aucune donnée sensible : seules les valeurs admin configurées pour l'affichage joueur.
 * Cache Edge court (60 s) : les changements admin apparaissent sans redéploiement.
 */
export async function GET() {
  try {
    await ensureSeeded();
    const [rates, presetsRaw, branding, welcome, maintenance, texts] = await Promise.all([
      getCurrencyRatesSettings(),
      getAdminSetting("currency_presets"),
      getBrandingSettings(),
      getWelcomeBonusSettings(),
      getMaintenanceState(),
      getPlayerTexts(),
    ]);
    const presets =
      (presetsRaw as unknown as CurrencyPresetsSettings).presets ?? {};

    // Applique aussi côté serveur (hot path) pour que les calculs serveur utilisent les overrides.
    setCurrencyRateOverrides(rates.rates);
    setCurrencyPresetOverrides(presets);

    return NextResponse.json(
      {
        currencyRates: rates.rates,
        currencyPresets: presets,
        branding,
        depositBonus: {
          enabled: welcome.enabled,
          percents: [...DEPOSIT_BONUS_PERCENTS],
          maxBonusEur: welcome.maxBonus ?? 0,
        },
        transferCodesEnabled: transferCodesFlag(),
        maintenance: publicMaintenancePayload(maintenance),
        texts: {
          supportContact: texts.supportContact,
          depositHelp: texts.depositHelp,
          withdrawalHelp: texts.withdrawalHelp,
          shareFooter: texts.shareFooter,
        },
      },
      { headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } }
    );
  } catch (err) {
    // Repli sûr : le client garde les defaults statiques.
    const current = getCurrencyOverrides();
    return NextResponse.json(
      {
        currencyRates: current.rates,
        currencyPresets: current.presets,
        degraded: true,
      },
      { headers: { "Cache-Control": "public, max-age=30" } }
    );
  }
}
