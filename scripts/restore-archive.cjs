#!/usr/bin/env node
// Restaure une archive R2 (fichier .enc chiffré AES-256-GCM) en JSON lisible.
// Usage : node scripts/restore-archive.cjs archive/v1/bets/2026-11-27/bets-1200-1600.enc [sortie.json]
// Variables requises : R2_ACCOUNT_ID, R2_PRIVATE_BUCKET, R2_PRIVATE_ACCESS_KEY_ID,
//                      R2_PRIVATE_SECRET_ACCESS_KEY, R2_ARCHIVE_ENCRYPTION_KEY
const { createDecipheriv } = require("node:crypto");
const fs = require("node:fs/promises");
const { S3Client, GetObjectCommand } = require("@aws-sdk/client-s3");

const AAD = Buffer.from("pulsebet-history-archive-v1");
const ACCOUNT = "6f3e2c1a84617db0da9cb4bf594446f2";
const BUCKET = "pulsebet";

function config(env) {
  const key = env.R2_ARCHIVE_ENCRYPTION_KEY || "";
  if (env.R2_ACCOUNT_ID !== ACCOUNT || env.R2_PRIVATE_BUCKET !== BUCKET) {
    throw new Error("Compte ou bucket privé incorrect.");
  }
  if (!env.R2_PRIVATE_ACCESS_KEY_ID || !env.R2_PRIVATE_SECRET_ACCESS_KEY) {
    throw new Error("Identifiants R2 privés manquants.");
  }
  if (!/^[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error("R2_ARCHIVE_ENCRYPTION_KEY doit faire 32 octets en hexadécimal.");
  }
  return {
    key: Buffer.from(key, "hex"),
    client: new S3Client({
      region: "auto",
      endpoint: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: env.R2_PRIVATE_ACCESS_KEY_ID,
        secretAccessKey: env.R2_PRIVATE_SECRET_ACCESS_KEY,
      },
    }),
  };
}

function decrypt(raw, key, objectKey) {
  if (raw.length < 30 || raw[0] !== 1) throw new Error("Archive invalide.");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(1, 13));
  decipher.setAAD(Buffer.concat([AAD, Buffer.from(objectKey)]));
  decipher.setAuthTag(raw.subarray(13, 29));
  const plain = Buffer.concat([decipher.update(raw.subarray(29)), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

async function main() {
  const objectKey = process.argv[2];
  const outPath = process.argv[3];
  if (!objectKey) {
    console.error("Objet à restaurer manquant (ex. archive/v1/bets/2026-11-27/bets-1200-1600.enc)");
    process.exit(1);
  }
  const { key, client } = config(process.env);
  const res = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }));
  const raw = Buffer.from(await res.Body.transformToByteArray());
  const payload = decrypt(raw, key, objectKey);
  const json = JSON.stringify(payload, null, 2);
  if (outPath) {
    await fs.writeFile(outPath, json, "utf8");
    console.log(`${payload.rows?.length ?? 0} ligne(s) restaurée(s) → ${outPath}`);
  } else {
    console.log(json);
  }
}

main().catch((err) => {
  console.error("RESTORE_FAILED:", err.message);
  process.exitCode = 1;
});
