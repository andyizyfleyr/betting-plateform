const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Configuration Expo SDK 52 de l'application **Pulse Admin** (Android).
 *
 * Différences volontaires avec l'app joueur (`mobile/`) :
 * - canal OTA **dédié** : `/api/admin-expo` (jamais `/api/expo`, réservé à
 *   l'app joueur) et `updates.enabled = true` ;
 * - `runtimeVersion` distinct (`pulse-admin-sdk52-v2`, incrémenté quand du code
 *   natif est ajouté — ici le relais SMS intégré) ;
 * - identifiant Android distinct (`app.pulsebets.admin`) : les deux apps
 *   peuvent être installées côte à côte sur le même téléphone.
 *
 * `EXPO_PUBLIC_ADMIN_UPDATES_URL` permet de pointer un autre canal dédié
 * (par ex. une préversion) ; par défaut `${apiBaseUrl}/api/admin-expo`.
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
    "https://betting-plateform.netlify.app"
  ).replace(/\/$/, "");

  const resolvedUpdatesUrl = (
    process.env.EXPO_PUBLIC_ADMIN_UPDATES_URL || `${resolvedApiBaseUrl}/api/admin-expo`
  ).trim();

  const updates = {
    enabled: true,
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
    ...(config?.updates || {}),
    url: resolvedUpdatesUrl,
    requestHeaders: {
      ...(config?.updates?.requestHeaders || {}),
      "expo-channel-name": "admin",
    },
  };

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
    runtimeVersion: config.runtimeVersion || "pulse-admin-sdk52-v2",
    updates,
    extra: nextExtra,
  };
};
