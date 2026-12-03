import { createHash, createHmac, timingSafeEqual } from "crypto";

/**
 * Signature des envois du téléphone administrateur.
 *
 *   x-pulse-device    : identifiant de l'appareil
 *   x-pulse-timestamp : horodatage Unix en millisecondes
 *   x-pulse-signature : hex( HMAC-SHA256( secret, `${timestamp}.${corpsBrut}` ) )
 *
 * Le secret vit uniquement dans les variables d'environnement Vercel et dans le
 * stockage sécurisé du téléphone — jamais en base, jamais dans le client web.
 */
export const SMS_GATEWAY_HEADERS = {
  device: "x-pulse-device",
  timestamp: "x-pulse-timestamp",
  signature: "x-pulse-signature",
} as const;

/** Tolérance anti-rejeu : 5 minutes d'écart maximum. */
export const SMS_GATEWAY_MAX_SKEW_MS = 5 * 60_000;

function candidateSecrets(): string[] {
  return [process.env.SMS_GATEWAY_SECRET, process.env.SMS_GATEWAY_SECRET_PREVIOUS]
    .map((s) => (s ?? "").trim())
    .filter((s) => s.length >= 16);
}

export function signSmsGatewayPayload(
  secret: string,
  timestamp: string,
  rawBody: string
): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

/** Empreinte d'un SMS (anti-doublon des renvois du téléphone). */
export function smsFingerprint(parts: {
  sender: string;
  body: string;
  receivedAt: string;
}): string {
  return createHash("sha256")
    .update(`${parts.sender}|${parts.body}|${parts.receivedAt}`)
    .digest("hex");
}

export type SmsGatewayAuthResult =
  | { ok: true; deviceId: string }
  | { ok: false; status: number; error: string };

/**
 * Vérifie l'authenticité d'un envoi du téléphone.
 * - secret absent en production → 503 (le canal n'est pas configuré) ;
 * - signature invalide → 401 ;
 * - horodatage hors fenêtre → 401 (anti-rejeu) ;
 * - comparaison en temps constant.
 */
export function verifySmsGatewayRequest(
  headers: Headers,
  rawBody: string
): SmsGatewayAuthResult {
  const deviceId = (headers.get(SMS_GATEWAY_HEADERS.device) ?? "").trim();
  const timestamp = (headers.get(SMS_GATEWAY_HEADERS.timestamp) ?? "").trim();
  const signature = (headers.get(SMS_GATEWAY_HEADERS.signature) ?? "").trim();

  if (!deviceId || deviceId.length > 80) {
    return { ok: false, status: 400, error: "Appareil non identifié" };
  }

  const secrets = candidateSecrets();
  if (secrets.length === 0) {
    // Mode développement uniquement : permet de tester le canal sans secret.
    if (process.env.NODE_ENV !== "production" && process.env.SMS_GATEWAY_INSECURE === "1") {
      return { ok: true, deviceId };
    }
    return { ok: false, status: 503, error: "Canal SMS non configuré (SMS_GATEWAY_SECRET)" };
  }

  if (!timestamp || !signature) {
    return { ok: false, status: 401, error: "Envoi non signé" };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, status: 401, error: "Horodatage invalide" };
  }
  if (Math.abs(Date.now() - ts) > SMS_GATEWAY_MAX_SKEW_MS) {
    return { ok: false, status: 401, error: "Horodatage expiré" };
  }

  const provided = signature.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) {
    return { ok: false, status: 401, error: "Signature mal formée" };
  }
  const providedBuf = Buffer.from(provided, "hex");

  for (const secret of secrets) {
    const expected = Buffer.from(signSmsGatewayPayload(secret, timestamp, rawBody), "hex");
    if (expected.length === providedBuf.length && timingSafeEqual(expected, providedBuf)) {
      return { ok: true, deviceId };
    }
  }
  return { ok: false, status: 401, error: "Signature invalide" };
}
