import { normalizeAssetOrigin } from "@/lib/public-assets";

/**
 * #6b : dit si une URL de logo d'équipe peut passer par `next/image`
 * (redimensionnement CDN) — uniquement les hôtes autorisés dans
 * `next.config.ts` (`images.remotePatterns`). Un hôte inconnu (logo
 * custom en base) resterait bloqué par le validateur, d'où le repli
 * `<img>` classique côté composant.
 *
 * Exports séparés du composant : un module ne doit exporter qu'un seul
 * composant pour rester une frontière Fast Refresh valide.
 */
export function isOptimizableLogoUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true; // asset local
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    if (u.hostname === "a.espncdn.com" || u.hostname === "media.api-sports.io")
      return true;
    const r2 = normalizeAssetOrigin(process.env.NEXT_PUBLIC_R2_PUBLIC_ORIGIN);
    return Boolean(r2) && u.origin === r2;
  } catch {
    return false;
  }
}
