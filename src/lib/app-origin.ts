/**
 * Origine publique centralisée de l'application (site Next.js, routes OTA Expo,
 * métadonnées et liens partagés). Source unique de vérité : la variable
 * d'environnement `APP_ORIGIN` définie sur la plateforme d'hébergement (Netlify).
 *
 * En son absence (build local, aperçu), on retombe sur le domaine Netlify de
 * production afin de ne jamais casser le build ni pointer vers un ancien domaine.
 */
export const DEFAULT_APP_ORIGIN = "https://betting-plateform.netlify.app";

export function appOrigin(): string {
  const raw = process.env.APP_ORIGIN?.trim();
  if (!raw) return DEFAULT_APP_ORIGIN;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return DEFAULT_APP_ORIGIN;
    }
    return url.origin;
  } catch {
    return DEFAULT_APP_ORIGIN;
  }
}

export function appOriginHost(): string {
  return new URL(appOrigin()).host;
}

/** Vrai quand l'hôte demandé correspond au domaine public de l'application. */
export function isAppOriginHost(host: string): boolean {
  const clean = host.replace(/:\d+$/, "").toLowerCase();
  const configured = new URL(appOrigin()).hostname.toLowerCase();
  if (clean === configured) return true;
  if (process.env.NODE_ENV === "development") {
    return clean === "localhost" || clean === "127.0.0.1";
  }
  return false;
}
