import crypto from "node:crypto";

/**
 * Envoi direct vers **Firebase Cloud Messaging (HTTP v1)**.
 *
 * Pourquoi ce chemin existe : l'app admin possède déjà la clé de service
 * Firebase utilisée par Pulse Bet. En parlant directement à FCM, le canal admin
 * ne dépend plus des identifiants FCM stockés dans le projet Expo — la même clé
 * suffit, côté serveur, dans la variable `FCM_SERVICE_ACCOUNT_JSON`.
 *
 * Si la variable est absente, `admin-push` retombe automatiquement sur l'API
 * push d'Expo (`exp.host`).
 */

type ServiceAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
};

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

let cachedToken: { value: string; expiresAt: number } | null = null;
let cachedAccount: ServiceAccount | null | undefined;

/**
 * Raison lisible de l'état, exposée par `/api/health` (aucune donnée secrète) :
 * - `ok` : clé lue et exploitable ;
 * - `absent` : variable non définie sur ce déploiement ;
 * - `invalid_json` : valeur tronquée / non JSON (guillemets, « ... », retour ligne) ;
 * - `missing_fields` : JSON valide mais project_id / client_email / private_key absents ;
 * - `bad_key` : clé privée qui n'est pas un PEM RSA.
 */
export type FcmStatusReason = "ok" | "absent" | "invalid_json" | "missing_fields" | "bad_key";
let statusReason: FcmStatusReason = "absent";

/**
 * Corrige les erreurs de collage les plus fréquentes avant de parser :
 * espaces/retours à la ligne autour, `NOM_DE_LA_VARIABLE=` collé par erreur,
 * guillemets englobants, et valeur encodée en base64.
 */
function normalizeServiceAccountValue(value: string | undefined): string | null {
  if (!value) return null;
  let raw = value.trim();
  raw = raw.replace(/^FCM_SERVICE_ACCOUNT_JSON\s*=\s*/i, "").trim();
  if (
    (raw.startsWith("'") && raw.endsWith("'") && raw.length > 2) ||
    (raw.startsWith('"') && raw.endsWith('"') && raw.length > 2)
  ) {
    raw = raw.slice(1, -1).trim();
  }
  if (!raw.startsWith("{")) {
    // Certains collent la clé encodée en base64 (fichier exporté par un script).
    const compact = raw.replace(/\s+/g, "");
    if (/^[A-Za-z0-9+/=]{100,}$/.test(compact)) {
      try {
        const decoded = Buffer.from(compact, "base64").toString("utf8").trim();
        if (decoded.startsWith("{")) raw = decoded;
      } catch {
        /* on garde la valeur d'origine, l'erreur sera explicite */
      }
    }
  }
  return raw.length > 0 ? raw : null;
}

function isPemRsa(privateKey: string): boolean {
  return /-----BEGIN (RSA )?PRIVATE KEY-----/.test(privateKey);
}

function readAccount(): ServiceAccount | null {
  if (cachedAccount !== undefined) return cachedAccount;
  const raw = normalizeServiceAccountValue(
    process.env.FCM_SERVICE_ACCOUNT_JSON ??
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON ??
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );
  if (!raw) {
    statusReason = "absent";
    cachedAccount = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as ServiceAccount;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
      statusReason = "missing_fields";
      console.error("[fcm] clé de service incomplète (project_id / client_email / private_key)");
      cachedAccount = null;
      return null;
    }
    // Les clés collées dans une variable d'environnement contiennent souvent des
    // `\\n` échappés : on les restaure pour obtenir un PEM valide.
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    if (!isPemRsa(parsed.private_key)) {
      statusReason = "bad_key";
      console.error("[fcm] private_key n'est pas un PEM RSA");
      cachedAccount = null;
      return null;
    }
    statusReason = "ok";
    cachedAccount = parsed;
    return parsed;
  } catch (err) {
    statusReason = "invalid_json";
    console.error("[fcm] FCM_SERVICE_ACCOUNT_JSON illisible :", err instanceof Error ? err.message : err);
    cachedAccount = null;
    return null;
  }
}

export function fcmConfigured(): boolean {
  return readAccount() !== null;
}

/** `{ configured, reason }` — utilisable dans une route publique de diagnostic. */
export function fcmStatus(): { configured: boolean; reason: FcmStatusReason } {
  const configured = readAccount() !== null;
  return { configured, reason: statusReason };
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function accessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt > now + 60) return cachedToken.value;

  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: SCOPE,
      aud: account.token_uri ?? "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = base64url(signer.sign(account.private_key));
  const assertion = `${header}.${claims}.${signature}`;

  const response = await fetch(account.token_uri ?? "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  const payload = (await response.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number; error?: string; error_description?: string }
    | null;
  if (!response.ok || !payload?.access_token) {
    throw new Error(
      `OAuth FCM refusé : ${payload?.error ?? response.status} ${payload?.error_description ?? ""}`.trim()
    );
  }
  cachedToken = {
    value: payload.access_token,
    expiresAt: now + (payload.expires_in ?? 3600),
  };
  return cachedToken.value;
}

export type FcmSendResult =
  | { ok: true }
  | { ok: false; deadToken: boolean; error: string };

/**
 * Envoie une notification à **un** appareil.
 * `deadToken` signale un jeton définitivement invalide (appareil désinstallé).
 */
export async function sendFcmNotification(input: {
  token: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channelId?: string;
}): Promise<FcmSendResult> {
  const account = readAccount();
  if (!account) return { ok: false, deadToken: false, error: "FCM non configuré" };

  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.data ?? {})) {
    if (value !== undefined && value !== null) data[key] = String(value);
  }

  let bearer: string;
  try {
    bearer = await accessToken(account);
  } catch (err) {
    return { ok: false, deadToken: false, error: err instanceof Error ? err.message : String(err) };
  }

  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: input.token,
          notification: { title: input.title, body: input.body },
          data,
          android: {
            priority: "high",
            notification: {
              channel_id: input.channelId ?? "admin-alerts",
              default_vibrate_timings: true,
            },
          },
        },
      }),
    }
  );

  if (response.ok) return { ok: true };

  const payload = (await response.json().catch(() => null)) as
    | { error?: { status?: string; message?: string; details?: { errorCode?: string }[] } }
    | null;
  const status = payload?.error?.status ?? "";
  const errorCode =
    payload?.error?.details?.map((d) => d.errorCode).find(Boolean) ??
    payload?.error?.message ??
    `HTTP ${response.status}`;
  const deadToken =
    status === "NOT_FOUND" ||
    /UNREGISTERED|INVALID_ARGUMENT|invalid.*registration/i.test(String(errorCode));
  return { ok: false, deadToken, error: String(errorCode) };
}
