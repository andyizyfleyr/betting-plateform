import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import { requestJson } from "@/lib/http";

/**
 * Alertes push de l'app **Pulse Admin** (pipeline dédié, distinct du joueur).
 *
 * L'appareil est enregistré sur `/api/admin/push`, jamais sur `/api/push-devices` :
 * les alertes d'exploitation ne partent que vers les téléphones admin et les
 * réglages de notifications joueur ne peuvent pas les couper.
 */

type NotificationsApi = typeof import("expo-notifications");

const TOKEN_KEY = "pulse_admin_push_token_v1";
const CHANNEL_ID = "admin-alerts";

let cachedToken: string | null = null;

export type AdminPushSummary = {
  devices: number;
  pending: number;
  lastSentAt: string | null;
  /** Le serveur possède-t-il déjà la clé de service Firebase (FCM HTTP v1) ? */
  fcmConfigured?: boolean;
};

export function loadAdminNotifications(): NotificationsApi | null {
  try {
    // Garde-fou : une APK plus ancienne que le module natif ne doit pas planter.
    if (
      !requireOptionalNativeModule("ExpoPushTokenManager") ||
      !requireOptionalNativeModule("ExpoNotificationPermissionsModule")
    ) {
      return null;
    }
    return require("expo-notifications") as NotificationsApi;
  } catch {
    return null;
  }
}

function pushProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as
    | { eas?: { projectId?: string } }
    | undefined;
  const id =
    extra?.eas?.projectId ??
    (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig?.projectId ??
    process.env.EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export async function storedAdminPushToken(): Promise<string | null> {
  if (cachedToken) return cachedToken;
  const stored = await SecureStore.getItemAsync(TOKEN_KEY).catch(() => null);
  cachedToken = stored;
  return stored;
}

/** Message d'erreur explicite quand Firebase/FCM n'est pas encore configuré. */
function explainTokenError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (/Firebase|google-services|FIS_AUTH|SERVICE_NOT_AVAILABLE|missing/i.test(message)) {
    return new Error(
      "Push Android non configuré : le fichier Firebase (google-services.json) et la clé FCM V1 doivent être ajoutés au projet Expo, puis l'APK reconstruit."
    );
  }
  return err instanceof Error ? err : new Error(message);
}

/**
 * Active les alertes sur cet appareil.
 * `askPermission` à false = enregistrement silencieux (au démarrage, si déjà accepté).
 */
export async function enableAdminPush(askPermission: boolean): Promise<boolean> {
  const n = loadAdminNotifications();
  if (!n) {
    if (askPermission) {
      throw new Error(
        "Module de notifications absent de cette APK : reconstruisez l'application admin."
      );
    }
    return false;
  }

  if (Platform.OS === "android") {
    await n
      .setNotificationChannelAsync(CHANNEL_ID, {
        name: "Alertes Pulse Admin",
        importance: n.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      })
      .catch(() => {});
  }

  let permission = await n.getPermissionsAsync();
  if (!permission.granted && askPermission) permission = await n.requestPermissionsAsync();
  if (!permission.granted) {
    if (askPermission) {
      throw new Error("Autorisez les notifications pour Pulse Admin dans les réglages Android.");
    }
    return false;
  }

  const projectId = pushProjectId();
  if (!projectId) {
    throw new Error("Projet EAS introuvable : impossible d'obtenir un jeton push.");
  }

  // Deux transports possibles :
  // 1. jeton FCM brut → notre serveur envoie directement via FCM HTTP v1
  //    (clé de service Firebase déjà présente côté Vercel) ;
  // 2. jeton Expo → exp.host, utile seulement si le projet Expo possède ses
  //    propres identifiants FCM.
  // Le serveur nous dit lequel il sait servir ; on ne choisit donc jamais à
  // l'aveugle.
  const server = await fetchAdminPushSummary().catch(() => null);
  const preferFcm = server?.fcmConfigured !== false;

  const deviceToken = async (): Promise<string | null> => {
    try {
      const device = await n.getDevicePushTokenAsync();
      const raw = typeof device?.data === "string" ? device.data : "";
      return raw || null;
    } catch {
      return null;
    }
  };

  let token: string | null = null;
  let kind: "fcm" | "expo" = "fcm";

  if (preferFcm) {
    token = await deviceToken();
  }
  if (!token) {
    try {
      token = (await n.getExpoPushTokenAsync({ projectId })).data;
      kind = "expo";
    } catch (err) {
      // Dernier recours : le jeton Firebase brut, même si le serveur ne l'a pas
      // encore annoncé (il partira dès que la clé sera ajoutée).
      token = await deviceToken();
      kind = "fcm";
      if (!token) throw explainTokenError(err);
    }
  }

  await requestJson<{ ok: boolean; devices?: number }>("/api/admin/push", {
    method: "POST",
    body: { token, platform: Platform.OS, kind },
    forceRefresh: true,
  });
  cachedToken = token;
  await SecureStore.setItemAsync(TOKEN_KEY, token).catch(() => {});
  return true;
}

/** Désactive les alertes : l'appareil est oublié côté serveur. */
export async function disableAdminPush(): Promise<void> {
  const token = await storedAdminPushToken();
  if (!token) return;
  await requestJson("/api/admin/push", {
    method: "DELETE",
    body: { token },
    forceRefresh: true,
  }).catch(() => {});
  cachedToken = null;
  await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
}

/** État courant vu depuis le téléphone (autorisation système + jeton enregistré). */
export async function adminPushDeviceState(): Promise<{
  moduleAvailable: boolean;
  permission: "granted" | "denied" | "undetermined" | "unavailable";
  token: string | null;
  projectId: string | null;
}> {
  const n = loadAdminNotifications();
  if (!n) {
    return { moduleAvailable: false, permission: "unavailable", token: null, projectId: pushProjectId() };
  }
  const permission = await n.getPermissionsAsync().catch(() => null);
  const token = await storedAdminPushToken();
  return {
    moduleAvailable: true,
    permission: permission?.granted
      ? "granted"
      : permission?.canAskAgain === false
        ? "denied"
        : "undetermined",
    token,
    projectId: pushProjectId(),
  };
}

/** État serveur : nombre d'appareils admin, file en attente, dernier envoi. */
export async function fetchAdminPushSummary(): Promise<AdminPushSummary> {
  return requestJson<AdminPushSummary>("/api/admin/push", { forceRefresh: true });
}

/** Envoie une notification de test à tous les appareils admin. */
export async function sendAdminTestPush(): Promise<
  AdminPushSummary & { sent: number; enqueued: number; errors: string[] }
> {
  return requestJson<AdminPushSummary & { sent: number; enqueued: number; errors: string[] }>(
    "/api/admin/push/test",
    { method: "POST", body: {}, forceRefresh: true }
  );
}
