/**
 * Visibilité des matchs dans les listes publiques.
 *
 * Un match officiellement reporté / interrompu ne doit **jamais** figurer sur le site
 * ni dans l'app mobile : c'est un état d'attente d'une nouvelle programmation, pas une
 * offre de pari. Il reste évidemment synchronisé en base (le flux le reprogrammera),
 * simplement il n'est plus servi dans les flux publics.
 */

type PostponableMatch = {
  status?: string | null;
  minute?: string | null;
  feedStatusNote?: string | null;
  postponed?: boolean | null;
};

/** `true` si le match est officiellement reporté / interrompu (jamais s'il est terminé). */
export function isPostponedMatch(m: PostponableMatch): boolean {
  if (m.status === "finished") return false;
  if (m.postponed === true) return true;
  if (m.minute === "Reporté") return true;
  return Boolean(m.feedStatusNote?.startsWith("POSTPONED"));
}

/** Retire les matchs reportés d'une liste publique. */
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

// Fenêtre des résultats : seules les journées « hier » et « avant-hier » sont
// servies (heure d'Afrique de l'Ouest, UTC+1 sans heure d'été) — cela limite la
// charge en base. Partagée par `/api/matches/history` et par l'hydratation des
// matchs terminés du store de flux : la base ne transfère des données de
// résultats que sur cette fenêtre.
const WAT_UTC_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export function historyWindowBounds(now = Date.now()): { start: Date; end: Date } {
  const startOfTodayWat =
    Math.floor((now + WAT_UTC_OFFSET_MS) / DAY_MS) * DAY_MS - WAT_UTC_OFFSET_MS;
  return {
    start: new Date(startOfTodayWat - 2 * DAY_MS),
    end: new Date(startOfTodayWat),
  };
}
