/** Hôte seul d'une URL PostgreSQL, pour les affichages d'administration. */
export function hostOfDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname || "?";
  } catch {
    return "?";
  }
}
