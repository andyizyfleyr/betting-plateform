/**
 * Visibilité des matchs dans les listes de l'app mobile.
 *
 * Un match officiellement reporté / interrompu ne doit jamais figurer dans l'app :
 * il reste synchronisé en base (le flux le reprogrammera) mais n'est plus affiché.
 */

export type PostponableMatch = {
  status?: string | null;
  minute?: string | null;
  feedStatusNote?: string | null;
  postponed?: boolean | null;
};

export function isPostponedMatch(m: PostponableMatch): boolean {
  if (m.status === "finished") return false;
  if (m.postponed === true) return true;
  if (m.minute === "Reporté") return true;
  return Boolean(m.feedStatusNote?.startsWith("POSTPONED"));
}

export function withoutPostponedMatches<T extends PostponableMatch>(
  list: T[] | null | undefined,
): T[] {
  if (!list || list.length === 0) return list ? [] : [];
  return list.filter((m) => !isPostponedMatch(m));
}

type WindowableMatch = {
  status?: string | null;
  startsAt?: string | null;
};

/** Maximum upcoming virtual fixtures shown on one match list (live is separate). */
export const VIRTUAL_UPCOMING_DISPLAY_LIMIT = 10;

/**
 * Fenêtre d'affichage des matchs réels à venir : les 7 prochains jours glissants.
 * Les rencontres en direct ou terminées ne sont pas concernées.
 */
export function isWithinDisplayWindow(
  m: WindowableMatch,
  nowMs: number = Date.now(),
): boolean {
  if (m.status !== "upcoming") return true;
  const start = new Date(m.startsAt ?? "").getTime();
  if (!Number.isFinite(start)) return true;
  const sevenDaysMs = 7 * 24 * 60 * 60_000;
  return start >= nowMs && start < nowMs + sevenDaysMs;
}
