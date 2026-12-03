import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

/**
 * Archive froide des historiques (paris réglés, événements de webhook) sur Cloudflare R2.
 *
 * - Chiffrement AES-256-GCM, clé dédiée `R2_ARCHIVE_ENCRYPTION_KEY` (32 octets hexadécimaux).
 * - Le nom de l'objet est authentifié (AAD) : un fichier déplacé ne peut pas être rejoué ailleurs.
 * - Aucune copie en clair, aucun accès public : bucket privé uniquement.
 */

const AAD = Buffer.from("pulsebet-history-archive-v1");
const ACCOUNT = "6f3e2c1a84617db0da9cb4bf594446f2";
const BUCKET = "pulsebet";
const MAX_OBJECT_BYTES = 8 * 1024 * 1024;

export interface ArchiveConfig {
  key: Buffer;
  bucket: string;
  client: S3Client;
}

let cached: ArchiveConfig | null | undefined;

/** Configuration R2 privée (null si incomplète : l'archivage est alors désactivé, sans erreur). */
export function archiveConfig(): ArchiveConfig | null {
  if (cached !== undefined) return cached;
  const e = process.env;
  const key = e.R2_ARCHIVE_ENCRYPTION_KEY ?? "";
  if (
    e.R2_ACCOUNT_ID !== ACCOUNT ||
    e.R2_PRIVATE_BUCKET !== BUCKET ||
    !e.R2_PRIVATE_ACCESS_KEY_ID ||
    !e.R2_PRIVATE_SECRET_ACCESS_KEY ||
    !/^[a-fA-F0-9]{64}$/.test(key)
  ) {
    cached = null;
    return cached;
  }
  cached = {
    key: Buffer.from(key, "hex"),
    bucket: BUCKET,
    client: new S3Client({
      region: "auto",
      endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: e.R2_PRIVATE_ACCESS_KEY_ID,
        secretAccessKey: e.R2_PRIVATE_SECRET_ACCESS_KEY,
      },
      maxAttempts: 2,
    }),
  };
  return cached;
}

/** Chiffre un lot et renvoie l'octet magique + IV + tag + ciphertext. */
export function encryptArchive(payload: unknown, key: Buffer, objectKey: string): Buffer {
  const plain = Buffer.from(JSON.stringify(payload));
  if (plain.length > MAX_OBJECT_BYTES) throw new Error("Lot d'archive trop volumineux");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.concat([AAD, Buffer.from(objectKey)]));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), body]);
}

/** Déchiffre une archive (utilisé par les outils de restauration et les tests). */
export function decryptArchive(raw: Buffer, key: Buffer, objectKey: string): unknown {
  if (raw.length < 30 || raw[0] !== 1) throw new Error("Archive invalide");
  const iv = raw.subarray(1, 13);
  const tag = raw.subarray(13, 29);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.concat([AAD, Buffer.from(objectKey)]));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(raw.subarray(29)), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

/**
 * Envoie l'objet puis vérifie sa taille côté R2 avant de rendre la main.
 * La suppression en base n'a lieu qu'après cette vérification.
 */
export async function putArchiveObject(
  config: ArchiveConfig,
  objectKey: string,
  body: Buffer,
  metadata: Record<string, string>
): Promise<void> {
  await config.client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: objectKey,
      Body: body,
      ContentType: "application/octet-stream",
      Metadata: metadata,
    }),
    { abortSignal: AbortSignal.timeout(20_000) }
  );
  const head = await config.client.send(
    new HeadObjectCommand({ Bucket: config.bucket, Key: objectKey }),
    { abortSignal: AbortSignal.timeout(10_000) }
  );
  if (Number(head.ContentLength ?? -1) !== body.length) {
    throw new Error("Vérification R2 échouée : taille de l'objet différente");
  }
}
