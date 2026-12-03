const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Configuration Expo SDK 52 de l'application **Pulse Admin** (Android).
 *
 * Différences volontaires avec l'app joueur (`mobile/`) :
 * - aucun canal OTA partagé : `updates.enabled = false` par défaut, pour ne
 *   jamais recevoir un bundle de l'app joueur publié sur `/api/expo` ;
 * - `runtimeVersion` distinct (`pulse-admin-sdk52-v1`) ;
 * - identifiant Android distinct (`app.pulsebets.admin`) : les deux apps
 *   peuvent être installées côte à côte sur le même téléphone.
 *
 * OTA possible mais explicite : définir `EXPO_PUBLIC_ADMIN_UPDATES_URL`
 * (par ex. `https://be-plateform.vercel.app/api/admin-expo`) uniquement si un
 * canal dédié existe côté serveur.
 */
module.exports = ({ config }) => {
  const candidateId = (
    process.env.EXPO_PUBLIC_ADMIN_EAS_PROJECT_ID ||
    process.env.EAS_BUILD_PROJECT_ID ||
    config?.extra?.eas?.projectId ||
    ""
  ).trim();

  const validEasProjectId =
    UUID_RE.test(candidateId) &&
    candidateId !== "00000000-0000-0000-0000-000000000000"
      ? candidateId
      : null;

  const resolvedApiBaseUrl = (
    process.env.EXPO_PUBLIC_API_URL ||
    config?.extra?.apiBaseUrl ||
    "https://be-plateform.vercel.app"
  ).replace(/\/$/, "");

  const explicitUpdatesUrl = (
    process.env.EXPO_PUBLIC_ADMIN_UPDATES_URL || ""
  ).trim();

  const updates = explicitUpdatesUrl
    ? {
        enabled: true,
        checkAutomatically: "ON_LOAD",
        fallbackToCacheTimeout: 0,
        url: explicitUpdatesUrl,
        requestHeaders: { "expo-channel-name": "admin" },
      }
    : { enabled: false };

  const nextExtra = {
    ...(config.extra || {}),
    apiBaseUrl: resolvedApiBaseUrl,
    partykitHost:
      process.env.EXPO_PUBLIC_PARTYKIT_HOST ||
      config?.extra?.partykitHost ||
      "pulse-bet.matiasanauld.workers.dev",
  };

  if (validEasProjectId) {
    nextExtra.eas = {
      ...(config?.extra?.eas || {}),
      projectId: validEasProjectId,
    };
  }

  return {
    ...config,
    owner: config.owner || "andyizyfleur",
    slug: config.slug || "pulseadmin-android",
    platforms: ["android"],
    jsEngine: "hermes",
    runtimeVersion: config.runtimeVersion || "pulse-admin-sdk52-v1",
    updates,
    extra: nextExtra,
  };
};
