// Origine publique du site. Le build Cloudflare peut la surcharger
// (`APP_ORIGIN`) pour pointer vers le domaine final ; la valeur par défaut
// garde l'ancien domaine Vercel pendant la bascule.
const DEFAULT_APP_ORIGIN = "https://be-plateform.vercel.app";

export function appOrigin(): string {
  return (process.env.APP_ORIGIN?.trim().replace(/\/+$/, "") || DEFAULT_APP_ORIGIN);
}

/** Vrai quand l'hôte demandé est l'un des noms d'origine connus de l'app. */
export function isAppOriginHost(host: string): boolean {
  const clean = host.replace(/:\d+$/, "").toLowerCase();
  const origins = [DEFAULT_APP_ORIGIN, appOrigin()];
  return origins.some((origin) => {
    try {
      return new URL(origin).host.toLowerCase() === clean;
    } catch {
      return false;
    }
  });
}
