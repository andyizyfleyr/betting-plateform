import { NativeModules, Platform } from "react-native";

/**
 * Pont typé vers le module natif Android `SmsGateway`, **intégré à l'app Pulse
 * Admin** (voir `plugins/with-sms-gateway.js` et `android-src/`).
 *
 * Le module est le même que celui de l'application « Pulse SMS » du téléphone
 * marchand : réception des SMS (app fermée comprise), file locale, envoi signé
 * HMAC, relecture de la boîte SMS. Il permet de n'installer qu'une seule
 * application sur le téléphone qui reçoit les SMS.
 *
 * Sur une version d'APK antérieure au relais intégré (runtime
 * `pulse-admin-sdk52-v1`), `available` vaut `false` : l'écran affiche alors
 * simplement l'état « module absent » au lieu de planter.
 */

export interface GatewayHistoryItem {
  sender: string;
  body: string;
  receivedAt: number;
  sentAt?: number;
}

export interface GatewayStatus {
  configured: boolean;
  endpoint: string;
  deviceId: string;
  label: string;
  allowedSenders: string;
  pending: number;
  serviceRunning: boolean;
  lastUploadAt: number;
  lastSeenAt: number;
  lastError: string;
  smsPermission: boolean;
  /** Permission READ_SMS : nécessaire à la relecture de la boîte SMS. */
  readSmsPermission: boolean;
  batteryExempt: boolean;
  batteryLevel: number;
  history: GatewayHistoryItem[];
  queue: GatewayHistoryItem[];
}

/** Résultat de la relecture de la boîte SMS du téléphone. */
export interface GatewayImportResult {
  scanned: number;
  allowed: number;
  queued: number;
  already: number;
  ignored: number;
  ok: boolean;
  status: number;
  error?: string;
  pending: number;
}

export interface GatewayConfigInput {
  endpoint: string;
  secret: string;
  deviceId: string;
  label: string;
  allowedSenders: string;
}

interface SmsGatewayNative {
  configure(config: GatewayConfigInput): Promise<GatewayStatus>;
  start(reason: string): Promise<boolean>;
  stop(): Promise<boolean>;
  flushNow(): Promise<{ ok: boolean; status: number; error?: string; pending: number }>;
  importInbox(days: number): Promise<GatewayImportResult>;
  getStatus(): Promise<GatewayStatus>;
  requestBatteryExemption(): Promise<boolean>;
  openAppSettings(): Promise<boolean>;
}

const native = (NativeModules as Record<string, unknown>).SmsGateway as
  | SmsGatewayNative
  | undefined;

export const gateway = {
  available: Platform.OS === "android" && !!native,
  configure: (config: GatewayConfigInput) => native!.configure(config),
  start: (reason = "manual") => native!.start(reason),
  stop: () => native!.stop(),
  flushNow: () => native!.flushNow(),
  /** Relit la boîte SMS du téléphone (30 jours) et envoie les SMS manquants. */
  importInbox: (days = 30) => native!.importInbox(days),
  status: () => native!.getStatus(),
  requestBatteryExemption: () => native!.requestBatteryExemption(),
  openAppSettings: () => native!.openAppSettings(),
};

/** Génère un identifiant d'appareil lisible, stable, sans dépendance. */
export function makeDeviceId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let id = "PHONE-";
  for (let i = 0; i < 8; i += 1) {
    id += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return id;
}

/** « à l'instant », « il y a 12 min », « il y a 3 h »… */
export function formatRelative(timestamp: number): string {
  if (!timestamp) return "jamais";
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(hours / 24);
  return `il y a ${days} j`;
}
