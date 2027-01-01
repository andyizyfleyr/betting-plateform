import { createHash } from "crypto";
import {
  DEFAULT_CRYPTO_PAYMENT,
  getAdminSettingSync,
  type CryptoPaymentSettings,
} from "@/lib/admin-settings";

/** Clé du réglage administrable (`admin_settings.setting_key`). */
export const CRYPTO_PAYMENT_SETTING_KEY = "crypto_payment" as const;

/** Fenêtre maximale acceptée : 7 jours. */
export const MAX_CRYPTO_WINDOW_MINUTES = 7 * 24 * 60;

/** Provider stocké dans `deposits.provider` (visible dans l'historique joueur). */
export const CRYPTO_DEPOSIT_PROVIDER = "crypto" as const;

/** Réseau et token pris en charge par ce module — aucun autre n'est accepté. */
export const CRYPTO_NETWORK = "TRON" as const;
export const CRYPTO_TOKEN = "USDT" as const;

/** Contrat USDT TRC20 (mainnet TRON), adresse Base58 officielle. */
export const USDT_TRC20_CONTRACT_BASE58 = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

/** Nombre de décimales de l'USDT sur TRON : 1 USDT = 1_000_000 micro-USDT. */
export const USDT_DECIMALS = 6;
export const MICRO_PER_USDT = 1_000_000;

/**
 * Réglages effectifs, fusionnés avec les valeurs par défaut et bornés.
 * Lecture synchrone : ils sont servis par le cache admin (même mécanisme que
 * les autres moyens de paiement), aucun aller-retour SQL supplémentaire.
 */
export function cryptoPaymentSettings(): CryptoPaymentSettings {
  const raw = (getAdminSettingSync(CRYPTO_PAYMENT_SETTING_KEY) ??
    {}) as Partial<CryptoPaymentSettings>;
  const merged: CryptoPaymentSettings = { ...DEFAULT_CRYPTO_PAYMENT, ...raw };
  const clampInt = (value: unknown, fallback: number, min: number, max: number) =>
    Number.isFinite(value as number)
      ? Math.min(max, Math.max(min, Math.round(value as number)))
      : fallback;
  const minUsdt =
    Number.isFinite(merged.minUsdt) && (merged.minUsdt as number) > 0
      ? Math.min(1_000_000, merged.minUsdt as number)
      : DEFAULT_CRYPTO_PAYMENT.minUsdt;
  const maxUsdt =
    Number.isFinite(merged.maxUsdt) && (merged.maxUsdt as number) >= minUsdt
      ? Math.min(10_000_000, merged.maxUsdt as number)
      : DEFAULT_CRYPTO_PAYMENT.maxUsdt;
  return {
    ...merged,
    enabled: merged.enabled === true,
    windowMinutes: clampInt(merged.windowMinutes, DEFAULT_CRYPTO_PAYMENT.windowMinutes, 5, MAX_CRYPTO_WINDOW_MINUTES),
    maxOpenPerUser: clampInt(merged.maxOpenPerUser, DEFAULT_CRYPTO_PAYMENT.maxOpenPerUser, 1, 10),
    maxSubmitsPerHour: clampInt(merged.maxSubmitsPerHour, DEFAULT_CRYPTO_PAYMENT.maxSubmitsPerHour, 1, 60),
    maxAttemptsPerDeposit: clampInt(merged.maxAttemptsPerDeposit, DEFAULT_CRYPTO_PAYMENT.maxAttemptsPerDeposit, 1, 20),
    minUsdt,
    maxUsdt,
    usdtEurRate:
      Number.isFinite(merged.usdtEurRate) && (merged.usdtEurRate as number) > 0
        ? Math.min(100, merged.usdtEurRate as number)
        : DEFAULT_CRYPTO_PAYMENT.usdtEurRate,
    requiredConfirmations: clampInt(
      merged.requiredConfirmations,
      DEFAULT_CRYPTO_PAYMENT.requiredConfirmations,
      1,
      200
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Adresses TRON (Base58Check)                                        */
/* ------------------------------------------------------------------ */

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map([...BASE58_ALPHABET].map((c, i) => [c, i]));

/** Décode une chaîne Base58 en octets (BigInt : aucun flottant impliqué). */
export function base58Decode(input: string): Uint8Array | null {
  let value = BigInt(0);
  for (const ch of input) {
    const digit = BASE58_INDEX.get(ch);
    if (digit === undefined) return null;
    value = value * BigInt(58) + BigInt(digit);
  }
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") leadingZeros += 1;
  const bytes: number[] = [];
  let rest = value;
  while (rest > BigInt(0)) {
    bytes.unshift(Number(rest % BigInt(256)));
    rest /= BigInt(256);
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  out.set(bytes, leadingZeros);
  return out;
}

/** Encode des octets en Base58Check n'est pas nécessaire ici ; seule l'inverse compte. */
function base58Encode(bytes: Uint8Array): string {
  let value = BigInt(0);
  for (const b of bytes) value = value * BigInt(256) + BigInt(b);
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros += 1;
  let out = "";
  let rest = value;
  while (rest > BigInt(0)) {
    out = BASE58_ALPHABET[Number(rest % BigInt(58))] + out;
    rest /= BigInt(58);
  }
  return "1".repeat(leadingZeros) + out;
}

function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest();
}

/**
 * Vérifie une adresse TRON (Base58Check) : 25 octets, préfixe `0x41`, et
 * somme de contrôle double SHA-256 valide. Rejette toute forme tronquée ou
 * falsifiée avant même de l'exposer au joueur.
 */
export function isValidTronAddress(address: unknown): address is string {
  if (typeof address !== "string") return false;
  const trimmed = address.trim();
  if (trimmed.length < 33 || trimmed.length > 35) return false;
  const decoded = base58Decode(trimmed);
  if (!decoded || decoded.length !== 25) return false;
  if (decoded[0] !== 0x41) return false;
  const payload = decoded.subarray(0, 21);
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  for (let i = 0; i < 4; i += 1) {
    if (decoded[21 + i] !== checksum[i]) return false;
  }
  return true;
}

/** Adresse Base58 → hexadécimal TRON (`41…`, 42 caractères). */
export function tronBase58ToHex(address: string): string | null {
  if (!isValidTronAddress(address)) return null;
  const decoded = base58Decode(address.trim());
  if (!decoded) return null;
  return Buffer.from(decoded.subarray(0, 21)).toString("hex");
}

/** Hexadécimal TRON (`41…` ou 20 octets nus) → adresse Base58Check. */
export function tronHexToBase58(hex: string): string | null {
  const clean = hex.trim().toLowerCase();
  if (!/^(41)?[0-9a-f]{40}$/.test(clean)) return null;
  const body = clean.startsWith("41") && clean.length === 42 ? clean : `41${clean}`;
  const payload = Buffer.from(body, "hex");
  if (payload.length !== 21) return null;
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  return base58Encode(Buffer.concat([payload, checksum]));
}

/** Hex du contrat USDT TRC20 (calculé une fois depuis l'adresse officielle). */
export const USDT_TRC20_CONTRACT_HEX: string =
  tronBase58ToHex(USDT_TRC20_CONTRACT_BASE58) ?? "";

/* ------------------------------------------------------------------ */
/* TXID et montants (entiers micro-USDT, jamais de flottant métier)   */
/* ------------------------------------------------------------------ */

/** Normalise un TXID TRON : 64 caractères hexadécimaux, minuscules, sans `0x`. */
export function normalizeTxHash(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(clean) ? clean : null;
}

/**
 * Convertit un montant décimal USDT (chaîne ou nombre) en micro-USDT entiers.
 * Le parsing est décimal exact (BigInt) : `10.5` → `10500000`, et toute
 * valeur à plus de 6 décimales est rejetée plutôt qu'arrondie silencieusement.
 */
export function usdtToMicro(amount: unknown): number | null {
  let text: string;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount) || amount <= 0) return null;
    text = String(amount);
  } else if (typeof amount === "string") {
    text = amount.trim().replace(",", ".");
  } else {
    return null;
  }
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > USDT_DECIMALS) return null;
  const micro =
    BigInt(whole) * BigInt(MICRO_PER_USDT) +
    BigInt((fraction + "000000").slice(0, USDT_DECIMALS));
  if (micro <= BigInt(0) || micro > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(micro);
}

/** Micro-USDT entiers → montant USDT décimal exact (chaîne, sans perte). */
export function microToUsdtString(micro: number): string {
  const safe = Math.trunc(micro);
  const whole = Math.floor(safe / MICRO_PER_USDT);
  const fraction = String(safe % MICRO_PER_USDT).padStart(USDT_DECIMALS, "0");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : String(whole);
}

/** Micro-USDT → nombre USDT pour l'affichage (6 décimales max, exact en pratique). */
export function microToUsdtNumber(micro: number): number {
  return Number(microToUsdtString(micro));
}

/* ------------------------------------------------------------------ */
/* Adresse de réception et activation                                 */
/* ------------------------------------------------------------------ */

/**
 * Adresse de réception TRON du dépôt, lue dans l'environnement à chaque appel.
 * Volontairement hors base : une rotation exige un redéploiement explicite.
 */
export function cryptoReceivingAddress(): string | null {
  const raw = (process.env.CRYPTO_TRON_RECEIVING_ADDRESS ?? "").trim();
  return isValidTronAddress(raw) ? raw : null;
}

/**
 * Le réglage admin autorise-t-il le canal ? Deux sources acceptées :
 * le réglage dédié `crypto_payment.enabled` (onglet admin « Dépôt USDT »)
 * et, par compatibilité, la case « USDT (TRON) » des moyens de paiement
 * génériques (`payments.enabledMethods`) cochée avant cet onglet.
 */
export function cryptoSettingsEnabled(): boolean {
  if (cryptoPaymentSettings().enabled) return true;
  const payments = getAdminSettingSync("payments") as { enabledMethods?: unknown };
  return Array.isArray(payments.enabledMethods) && payments.enabledMethods.includes("crypto");
}

/** Le moyen de paiement est-il proposable au joueur ? */
export function cryptoPaymentEnabled(): boolean {
  const settings = cryptoPaymentSettings();
  return cryptoSettingsEnabled() && cryptoReceivingAddress() !== null && settings.usdtEurRate > 0;
}

export interface PublicCryptoPaymentConfig {
  enabled: boolean;
  /** Réglage admin actif (onglet « Dépôt USDT » ou ancienne case générique). */
  settingsEnabled: boolean;
  /** Adresse de réception présente et valide dans l'environnement (booléen seul). */
  addressConfigured: boolean;
  network: typeof CRYPTO_NETWORK;
  token: typeof CRYPTO_TOKEN;
  contractAddress: string;
  /** Adresse de réception — exposée uniquement si le canal est armé. */
  receivingAddress: string | null;
  minUsdt: number;
  maxUsdt: number;
  usdtEurRate: number;
  requiredConfirmations: number;
  windowMinutes: number;
}

/** Configuration publique exposée au joueur (écran de dépôt). */
export function publicCryptoPaymentConfig(): PublicCryptoPaymentConfig {
  const settings = cryptoPaymentSettings();
  const enabled = cryptoPaymentEnabled();
  return {
    enabled,
    settingsEnabled: cryptoSettingsEnabled(),
    addressConfigured: cryptoReceivingAddress() !== null,
    network: CRYPTO_NETWORK,
    token: CRYPTO_TOKEN,
    contractAddress: USDT_TRC20_CONTRACT_BASE58,
    receivingAddress: enabled ? cryptoReceivingAddress() : null,
    minUsdt: settings.minUsdt,
    maxUsdt: settings.maxUsdt,
    usdtEurRate: settings.usdtEurRate,
    requiredConfirmations: settings.requiredConfirmations,
    windowMinutes: settings.windowMinutes,
  };
}
