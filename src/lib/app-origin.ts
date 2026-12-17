/**
 * Origine publique centralisée de l'application (site Next.js, routes OTA Expo,
 * métadonnées et liens partagés). Source unique de vérité : la variable
 * d'environnement `APP_ORIGIN`, obligatoire et configurée sur la plateforme
 * d'hébergement (Netlify) ainsi qu'en local dans `.env.local`.
 */
export function appOrigin(): string {
  const raw = process.env.APP_ORIGIN?.trim();
  if (!raw) {
    throw new Error(
      "APP_ORIGIN est requis : configurez l'URL publique de l'application (ex. https://betting-plateform.netlify.app)."
    );
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("protocole invalide");
    }
    return url.origin;
  } catch {
    throw new Error(
      "APP_ORIGIN est invalide : indiquez une URL absolue http(s), sans chemin (ex. https://betting-plateform.netlify.app)."
    );
  }
}

export function appOriginHost(): string {
  return new URL(appOrigin()).host;
}

/** Vrai quand l'hôte demandé correspond au domaine public de l'application. */
export function isAppOriginHost(host: string): boolean {
  const clean = host.replace(/:\d+$/, "").toLowerCase();
  const configured = new URL(appOrigin()).hostname.toLowerCase();
  return clean === configured;
}
