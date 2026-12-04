#!/usr/bin/env node
/**
 * Publie une mise à jour OTA pour l'app **admin** (`admin-app/`) :
 *
 * 1. `expo export --platform android` (bundle Hermes `.hbc` + assets) ;
 * 2. empreintes SHA-256 base64url exigées par `expo-updates` SDK 52 ;
 * 3. écriture dans `public/admin-expo/` + `src/lib/admin-expo-meta.json`,
 *    lus par `/api/admin-expo`.
 *
 * Le canal est strictement séparé de celui de l'app joueur : aucun fichier de
 * `public/expo-sdk52/` n'est touché, et le runtimeVersion reste celui de
 * `app.json` (`pulse-admin-sdk52-v2` depuis l'intégration du relais SMS).
 *
 * Usage : `node scripts/export-admin-ota.js` (depuis `admin-app/`).
 */

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ADMIN_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(ADMIN_ROOT, "..");
const PUBLIC_OUT = path.join(REPO_ROOT, "public", "admin-expo");
const ASSETS_OUT = path.join(PUBLIC_OUT, "assets");
const META_FILE = path.join(REPO_ROOT, "src", "lib", "admin-expo-meta.json");

const MIME_BY_EXT = {
  ttf: "font/ttf",
  otf: "font/otf",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

function sha256Base64Url(buf) {
  return crypto.createHash("sha256").update(buf).digest("base64url");
}

/** Un nom à empreinte ne doit jamais être écrasé par des octets différents. */
function writeImmutable(file, data) {
  if (fs.existsSync(file)) {
    if (!fs.readFileSync(file).equals(data)) {
      throw new Error(`Asset immuable différent : ${file}`);
    }
    return;
  }
  fs.writeFileSync(file, data);
}

function md5ToUuidV4(hex) {
  const h = hex.toLowerCase().padEnd(32, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function readEasProjectId() {
  // Priorité aux variables d'environnement, puis à `app.json` (`eas init`
  // écrit `extra.eas.projectId` dans le fichier).
  let fromAppJson = "";
  try {
    const appJson = JSON.parse(fs.readFileSync(path.join(ADMIN_ROOT, "app.json"), "utf8"));
    fromAppJson = String(appJson?.expo?.extra?.eas?.projectId ?? "").trim();
  } catch {
    fromAppJson = "";
  }
  const candidates = [
    process.env.EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID,
    process.env.EAS_BUILD_PROJECT_ID,
    fromAppJson,
  ]
    .map((v) => (v || "").trim())
    .filter(Boolean);
  const valid = candidates.find((v) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)
  );
  return valid ?? null;
}

function main() {
  const tmpExportDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-expo-"));
  try {
    console.log("[1/3] Compilation Expo SDK 52 Android (bundle Hermes)…");
    execFileSync(
      process.execPath,
      [
        path.join(ADMIN_ROOT, "node_modules", "expo", "bin", "cli"),
        "export",
        "--platform",
        "android",
        "--output-dir",
        tmpExportDir,
      ],
      {
        cwd: ADMIN_ROOT,
        stdio: "inherit",
        env: { ...process.env, EXPO_NO_TELEMETRY: "1", CI: "1" },
      }
    );

    const metadata = JSON.parse(
      fs.readFileSync(path.join(tmpExportDir, "metadata.json"), "utf8")
    );
    const androidMeta = metadata.fileMetadata && metadata.fileMetadata.android;
    if (!androidMeta || !androidMeta.bundle) {
      throw new Error("metadata.json Android invalide");
    }

    fs.mkdirSync(ASSETS_OUT, { recursive: true });

    console.log("[2/3] Empreintes SHA-256 et copie des assets…");
    const bundleBuf = fs.readFileSync(path.join(tmpExportDir, androidMeta.bundle));
    const bundleMd5 = crypto.createHash("md5").update(bundleBuf).digest("hex");
    const bundleExt = path.extname(androidMeta.bundle) || ".hbc";
    const bundleFileName = `AppEntry-${bundleMd5.slice(0, 12)}${bundleExt}`;
    writeImmutable(path.join(PUBLIC_OUT, bundleFileName), bundleBuf);

    const assetsManifest = [];
    for (const item of androidMeta.assets || []) {
      const assetBuf = fs.readFileSync(path.join(tmpExportDir, item.path));
      const key = path.basename(item.path);
      const ext = String(item.ext || "").replace(/^\\./, "");
      writeImmutable(path.join(ASSETS_OUT, key), assetBuf);
      assetsManifest.push({
        hash: sha256Base64Url(assetBuf),
        key,
        contentType: MIME_BY_EXT[ext] || "application/octet-stream",
        fileExtension: ext ? `.${ext}` : "",
        relativePath: `/admin-expo/assets/${key}`,
      });
    }

    const appJson = JSON.parse(fs.readFileSync(path.join(ADMIN_ROOT, "app.json"), "utf8"));
    const appExpo = appJson.expo || {};
    const runtimeVersion = String(appExpo.runtimeVersion || "pulse-admin-sdk52-v2");

    const outMeta = {
      id: md5ToUuidV4(bundleMd5),
      createdAt: new Date().toISOString(),
      appVersion: String(appExpo.version || "1.0.0"),
      versionCode: Number(appExpo.android?.versionCode || 1),
      runtimeVersion,
      sdkVersion: "52.0.0",
      easProjectId: readEasProjectId(),
      launchAsset: {
        hash: sha256Base64Url(bundleBuf),
        key: bundleMd5,
        contentType: "application/javascript",
        fileExtension: bundleExt,
        relativePath: `/admin-expo/${bundleFileName}`,
      },
      assets: assetsManifest,
    };

    fs.writeFileSync(META_FILE, JSON.stringify(outMeta, null, 2) + "\n", "utf8");
    console.log(
      `[3/3] Canal admin publié : ${bundleFileName} (${(bundleBuf.length / 1024 / 1024).toFixed(
        2
      )} Mo) + ${assetsManifest.length} assets → /api/admin-expo`
    );
  } finally {
    fs.rmSync(tmpExportDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err);
  process.exit(1);
}
