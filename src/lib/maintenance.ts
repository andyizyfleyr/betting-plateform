import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appUser } from "@/db/schema";
import { getAuthUserId } from "@/lib/session";
import { DEFAULT_MAINTENANCE, type MaintenanceSettings } from "@/lib/admin-settings";
import { getMaintenanceSettings } from "@/lib/admin-settings-server";

/**
 * Coupe-circuit « mode maintenance ».
 *
 * Objectif : pendant un incident, l'administrateur ferme les paris / dépôts /
 * retraits en un clic, avec un message clair côté joueur — sans déploiement.
 *
 * Règles :
 * - l'administrateur n'est **jamais** bloqué (il doit pouvoir réparer) ;
 * - un blocage ne touche jamais les règlements, les crédits déjà en cours ni
 *   les lectures : uniquement la création de nouvelles opérations ;
 * - le réglage est mis en cache 30 s côté serveur, donc l'effet est immédiat
 *   en pratique sans marteler la base.
 */

export type MaintenanceArea = "bets" | "deposits" | "withdrawals" | "signups";

export const AREA_LABELS: Record<MaintenanceArea, string> = {
  bets: "les paris",
  deposits: "les dépôts",
  withdrawals: "les retraits",
  signups: "les inscriptions",
};

function areaFlag(settings: MaintenanceSettings, area: MaintenanceArea): boolean {
  switch (area) {
    case "bets":
      return settings.blockBets !== false;
    case "deposits":
      return settings.blockDeposits !== false;
    case "withdrawals":
      return settings.blockWithdrawals !== false;
    case "signups":
      return settings.blockSignups === true;
  }
}

/** Message par défaut si l'administrateur n'en a pas saisi. */
export function defaultMaintenanceMessage(area: MaintenanceArea): string {
  return `La plateforme est momentanément en maintenance : ${AREA_LABELS[area]} sont suspendus. Réessaie dans quelques minutes.`;
}

/** État brut du réglage (avec les valeurs par défaut appliquées). */
export async function getMaintenanceState(): Promise<MaintenanceSettings> {
  const raw = await getMaintenanceSettings();
  return {
    ...DEFAULT_MAINTENANCE,
    ...raw,
    announceTone: raw.announceTone ?? "info",
  };
}

/**
 * Vrai si la zone est fermée.
 * `signups` n'est fermé que si explicitement demandé (un incident de paris ne
 * doit pas empêcher les inscriptions).
 */
export async function isAreaClosed(area: MaintenanceArea): Promise<boolean> {
  const settings = await getMaintenanceState();
  if (!settings.enabled) return false;
  return areaFlag(settings, area);
}

/** Le demandeur est-il administrateur ? (jamais bloqué, peut toujours réparer) */
async function isAdminRequest(req: NextRequest): Promise<boolean> {
  try {
    const uid = await getAuthUserId(req);
    if (!uid) return false;
    const [row] = await db
      .select({ role: appUser.role })
      .from(appUser)
      .where(eq(appUser.id, uid));
    return (row?.role ?? "user") === "admin";
  } catch {
    return false;
  }
}

/**
 * Renvoie une réponse 503 prête à l'emploi si la zone est fermée pour ce
 * demandeur, sinon `null`. À appeler en tête des routes de création.
 */
export async function maintenanceBlock(
  req: NextRequest,
  area: MaintenanceArea
): Promise<NextResponse | null> {
  let settings: MaintenanceSettings;
  try {
    settings = await getMaintenanceState();
  } catch {
    // Jamais bloquer la plateforme à cause d'une lecture de réglage en échec.
    return null;
  }
  if (!settings.enabled || !areaFlag(settings, area)) return null;
  if (await isAdminRequest(req)) return null;

  const message = settings.message?.trim() || defaultMaintenanceMessage(area);
  return NextResponse.json(
    {
      error: message,
      code: "MAINTENANCE",
      area,
      endsAt: settings.endsAt ?? null,
    },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}

export interface PublicMaintenancePayload {
  active: boolean;
  message: string;
  endsAt: string | null;
  areas: MaintenanceArea[];
  announce: {
    enabled: boolean;
    message: string;
    tone: "info" | "warning" | "critical";
    until: string | null;
  };
}

/** Charge utile publique (bandeau joueur) : aucune donnée sensible. */
export function publicMaintenancePayload(settings: MaintenanceSettings): PublicMaintenancePayload {
  const areas = (["bets", "deposits", "withdrawals", "signups"] as MaintenanceArea[]).filter(
    (a) => areaFlag(settings, a)
  );
  const announceExpired =
    settings.announceUntil != null && Date.parse(settings.announceUntil) < Date.now();
  const maintenanceEnded = settings.endsAt != null && Date.parse(settings.endsAt) < Date.now();
  return {
    active: Boolean(settings.enabled) && !maintenanceEnded,
    message: settings.message?.trim() || defaultMaintenanceMessage("bets"),
    endsAt: settings.endsAt ?? null,
    areas,
    announce: {
      enabled: Boolean(settings.announceEnabled) && !announceExpired && Boolean(settings.announceMessage?.trim()),
      message: settings.announceMessage?.trim() ?? "",
      tone: settings.announceTone ?? "info",
      until: settings.announceUntil ?? null,
    },
  };
}
