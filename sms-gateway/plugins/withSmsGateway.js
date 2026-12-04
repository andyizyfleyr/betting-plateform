const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withDangerousMod,
  AndroidConfig,
} = require("expo/config-plugins");

/**
 * Plugin Expo du « Paiement par SMS ».
 *
 * Il ajoute au projet Android généré (`expo prebuild`) :
 *  - les permissions SMS, service au premier plan, démarrage au redémarrage ;
 *  - le récepteur natif `SmsReceiver` (SMS entrants, app fermée comprise) ;
 *  - le service `SmsGatewayService` (file d'attente + envoi signé) ;
 *  - le récepteur `BootReceiver` (relance après redémarrage) ;
 *  - le module JS `SmsGatewayModule`.
 *
 * Aucune bibliothèque tierce : uniquement le SDK Android et `org.json`.
 */
const JAVA_PACKAGE = "com.pulse.smsgateway";
const ANDROID_MAIN = "app/src/main";
const JAVA_DIR = `${ANDROID_MAIN}/java/${JAVA_PACKAGE.replace(/\./g, "/")}`;

function copyNativeSources(projectRoot, androidRoot) {
  const sourceRoot = path.join(projectRoot, "android-src");
  if (!fs.existsSync(sourceRoot)) {
    throw new Error("[sms-gateway] dossier android-src introuvable");
  }

  const javaFiles = fs.readdirSync(path.join(sourceRoot, "java", ...JAVA_PACKAGE.split(".")));
  const targetJava = path.join(androidRoot, JAVA_DIR);
  fs.mkdirSync(targetJava, { recursive: true });
  for (const file of javaFiles) {
    fs.copyFileSync(
      path.join(sourceRoot, "java", ...JAVA_PACKAGE.split("."), file),
      path.join(targetJava, file)
    );
  }

  const targetRes = path.join(androidRoot, ANDROID_MAIN, "res", "xml");
  fs.mkdirSync(targetRes, { recursive: true });
  fs.copyFileSync(
    path.join(sourceRoot, "res", "xml", "sms_gateway_network_security.xml"),
    path.join(targetRes, "sms_gateway_network_security.xml")
  );

  registerPackageInMainApplication(androidRoot);
}

/**
 * Enregistre `SmsGatewayPackage` dans `MainApplication`.
 *
 * Deux gabarits coexistent : `PackageList(this).packages.apply { ... }` (React
 * Native >= 0.73, donc SDK 52) et l'ancien `getPackages(): List<ReactPackage>`
 * avec une variable locale `packages`. L'`import` est inséré APRÈS la ligne
 * `package` : placé avant, le fichier Kotlin ne compile pas.
 */
function registerPackageInMainApplication(androidRoot) {
  const packagesRoot = path.join(androidRoot, ANDROID_MAIN, "java");

  const findMainApplication = (dir, depth = 0) => {
    if (depth > 6 || !fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = findMainApplication(full, depth + 1);
        if (found) return found;
      } else if (
        entry.name.endsWith("MainApplication.kt") ||
        entry.name.endsWith("MainApplication.java")
      ) {
        return full;
      }
    }
    return null;
  };

  const file = findMainApplication(packagesRoot);
  if (!file) {
    throw new Error("[sms-gateway] MainApplication introuvable dans le projet Android");
  }

  const isKotlin = file.endsWith(".kt");
  const source = fs.readFileSync(file, "utf8");
  if (source.includes("SmsGatewayPackage")) return;

  const call = isKotlin ? "SmsGatewayPackage()" : `new ${JAVA_PACKAGE}.SmsGatewayPackage()`;

  let patched = source.replace(
    /(PackageList\(this\)\.packages\.apply\s*\{)/,
    (match) => `${match}\n              add(${call})`
  );
  if (patched === source) {
    patched = source.replace(
      /(^[ \t]*(?:val|var)\s+packages\s*=\s*PackageList\(this\)[^\n]*\n)/m,
      (match) => `${match}              packages.add(${call})\n`
    );
  }
  if (patched === source) {
    patched = source.replace(
      /(^[ \t]*List<ReactPackage>\s+packages\s*=\s*new PackageList\(this\)[^\n]*\n)/m,
      (match) => `${match}    packages.add(${call});\n`
    );
  }
  if (patched === source) {
    throw new Error(
      "[sms-gateway] gabarit de MainApplication non reconnu : ajoutez SmsGatewayPackage() à la main"
    );
  }

  const importLine = isKotlin
    ? `import ${JAVA_PACKAGE}.SmsGatewayPackage`
    : `import ${JAVA_PACKAGE}.SmsGatewayPackage;`;
  fs.writeFileSync(
    file,
    patched.replace(/^(package [^\n]+\n)/m, `$1\n${importLine}\n`)
  );
}

function withSmsGatewayManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults;
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    application.$["android:usesCleartextTraffic"] = "false";

    const permissions = new Set([
      "android.permission.RECEIVE_SMS",
      "android.permission.READ_SMS",
      "android.permission.INTERNET",
      "android.permission.ACCESS_NETWORK_STATE",
      "android.permission.RECEIVE_BOOT_COMPLETED",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.WAKE_LOCK",
      "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
    ]);
    manifest.manifest["uses-permission"] = manifest.manifest["uses-permission"] || [];
    const existing = new Set(
      manifest.manifest["uses-permission"].map((p) => p.$["android:name"])
    );
    for (const permission of permissions) {
      if (!existing.has(permission)) {
        manifest.manifest["uses-permission"].push({
          $: { "android:name": permission },
        });
      }
    }

    application.receiver = application.receiver || [];
    if (!application.receiver.some((r) => r.$["android:name"] === `${JAVA_PACKAGE}.SmsReceiver`)) {
      application.receiver.push({
        $: {
          "android:name": `${JAVA_PACKAGE}.SmsReceiver`,
          "android:exported": "true",
          "android:permission": "android.permission.BROADCAST_SMS",
        },
        "intent-filter": [
          {
            action: [{ $: { "android:name": "android.provider.Telephony.SMS_RECEIVED" } }],
          },
        ],
      });
    }
    if (!application.receiver.some((r) => r.$["android:name"] === `${JAVA_PACKAGE}.BootReceiver`)) {
      application.receiver.push({
        $: {
          "android:name": `${JAVA_PACKAGE}.BootReceiver`,
          "android:exported": "true",
        },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "android.intent.action.BOOT_COMPLETED" } },
              { $: { "android:name": "android.intent.action.QUICKBOOT_POWERON" } },
            ],
          },
        ],
      });
    }

    application.service = application.service || [];
    if (!application.service.some((s) => s.$["android:name"] === `${JAVA_PACKAGE}.SmsGatewayService`)) {
      application.service.push({
        $: {
          "android:name": `${JAVA_PACKAGE}.SmsGatewayService`,
          "android:exported": "false",
          "android:foregroundServiceType": "dataSync",
          "android:stopWithTask": "false",
        },
      });
    }

    modConfig.modResults = manifest;
    return modConfig;
  });
}

function withSmsGatewaySources(config) {
  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const androidRoot = modConfig.modRequest.platformProjectRoot;
      copyNativeSources(projectRoot, androidRoot);
      return modConfig;
    },
  ]);
}

module.exports = function withSmsGateway(config) {
  config = withSmsGatewayManifest(config);
  config = withSmsGatewaySources(config);
  return config;
};

// Exporté pour les tests hors Expo (`prebuild` non requis).
module.exports.registerPackageInMainApplication = registerPackageInMainApplication;
