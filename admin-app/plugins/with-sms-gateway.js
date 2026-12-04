const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withDangerousMod,
  AndroidConfig,
} = require("expo/config-plugins");

/**
 * Plugin Expo du **relais SMS intégré à l'application Pulse Admin**.
 *
 * Il ajoute au projet Android généré (`expo prebuild`) exactement ce que fait
 * l'application « Pulse SMS » du téléphone marchand, pour éviter d'installer
 * une troisième application :
 *  - les permissions SMS, service au premier plan, notification, démarrage au
 *    redémarrage, exemption de batterie ;
 *  - le récepteur natif `SmsReceiver` (SMS entrants, app fermée comprise) ;
 *  - le service `SmsGatewayService` (file d'attente + envoi signé HMAC) ;
 *  - le récepteur `BootReceiver` (relance après redémarrage) ;
 *  - le module JS `SmsGatewayModule` (+ `SmsInboxImport` pour la relecture de
 *    la boîte SMS).
 *
 * Les sources Java sont copiées depuis `admin-app/android-src/` : ce sont les
 * mêmes fichiers que dans `sms-gateway/android-src/` (source de référence).
 * Aucune bibliothèque tierce : uniquement le SDK Android et `org.json`.
 */
const JAVA_PACKAGE = "com.pulse.smsgateway";
const ANDROID_MAIN = "app/src/main";
const JAVA_DIR = `${ANDROID_MAIN}/java/${JAVA_PACKAGE.replace(/\./g, "/")}`;

/**
 * Enregistre `SmsGatewayPackage` dans `MainApplication`.
 *
 * Deux gabarits coexistent selon la version de React Native :
 *  - `PackageList(this).packages.apply { … }` (RN ≥ 0.73, donc SDK 52) ;
 *  - `override fun getPackages(): List<ReactPackage> { … }` (ancien gabarit).
 *
 * L'`import` est inséré **après** la ligne `package`, jamais avant (sinon le
 * fichier Kotlin ne compile pas). En cas de gabarit inconnu on échoue
 * explicitement : mieux vaut un build qui s'arrête qu'un module silencieusement
 * absent de l'APK.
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
  let source = fs.readFileSync(file, "utf8");
  if (source.includes("SmsGatewayPackage")) return;

  const withImport = (patched) => {
    const importLine = isKotlin
      ? `import ${JAVA_PACKAGE}.SmsGatewayPackage`
      : `import ${JAVA_PACKAGE}.SmsGatewayPackage;`;
    if (patched.includes(importLine)) return patched;
    // Insère l'import juste après la déclaration de package.
    return patched.replace(/^(package [^\n]+\n)/m, `$1\n${importLine}\n`);
  };

  const call = isKotlin
    ? "SmsGatewayPackage()"
    : `new ${JAVA_PACKAGE}.SmsGatewayPackage()`;

  // 1) Gabarit moderne (React Native ≥ 0.73) : bloc `apply { }` de PackageList.
  let patched = source.replace(
    /(PackageList\(this\)\.packages\.apply\s*\{)/,
    (match) => `${match}\n              add(${call})`
  );

  // 2) Ancien gabarit : la liste est une variable locale `packages` — on ajoute
  //    APRÈS sa déclaration (sinon « unresolved reference »).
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

  fs.writeFileSync(file, withImport(patched));
}

function copyNativeSources(projectRoot, androidRoot) {
  const sourceRoot = path.join(projectRoot, "android-src", "java", ...JAVA_PACKAGE.split("."));
  if (!fs.existsSync(sourceRoot)) {
    throw new Error("[sms-gateway] dossier android-src introuvable");
  }
  const targetJava = path.join(androidRoot, JAVA_DIR);
  fs.mkdirSync(targetJava, { recursive: true });
  for (const file of fs.readdirSync(sourceRoot)) {
    if (!file.endsWith(".java")) continue;
    fs.copyFileSync(path.join(sourceRoot, file), path.join(targetJava, file));
  }
  registerPackageInMainApplication(androidRoot);
}

function withSmsGatewayManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults;
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);

    const permissions = new Set([
      "android.permission.RECEIVE_SMS",
      "android.permission.READ_SMS",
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
        manifest.manifest["uses-permission"].push({ $: { "android:name": permission } });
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
        $: { "android:name": `${JAVA_PACKAGE}.BootReceiver`, "android:exported": "true" },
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
      copyNativeSources(
        modConfig.modRequest.projectRoot,
        modConfig.modRequest.platformProjectRoot
      );
      return modConfig;
    },
  ]);
}

module.exports = function withSmsGateway(config) {
  return withSmsGatewaySources(withSmsGatewayManifest(config));
};

// Exporté pour les tests hors Expo (`prebuild` non requis).
module.exports.registerPackageInMainApplication = registerPackageInMainApplication;
