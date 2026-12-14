/**
 * Modèle des matchs virtuels — totalement séparé du modèle des matchs réels.
 *
 * Règles produit :
 * - les nouveaux matchs virtuels durent exactement 5 minutes réelles ;
 * - les départs suivent une grille UTC de 28 min 48 s, soit exactement 50 créneaux
 *   par journée UTC ;
 * - les lignes historiques conservent leur durée enregistrée (60 s avant la migration).
 *
 * Module pur (aucune dépendance serveur) : partagé par le moteur, l'API et les
 * applications web + mobile.
 */

/** Durée réelle cible des nouveaux matchs virtuels (secondes). */
export const VIRTUAL_MATCH_SECONDS = 300;
/** Durée historique des matchs créés avant le changement de cadence (secondes). */
export const LEGACY_VIRTUAL_MATCH_SECONDS = 60;

/** Resolve a persisted per-match duration; absent pre-migration values stay legacy-safe. */
export function resolveVirtualDurationSeconds(value: number | null | undefined): number {
  return Number.isFinite(value) && Number(value) > 0
    ? Math.floor(Number(value))
    : LEGACY_VIRTUAL_MATCH_SECONDS;
}

/** Durée réelle d'un match virtuel (millisecondes). */
export const VIRTUAL_MATCH_DURATION_MS = VIRTUAL_MATCH_SECONDS * 1_000;

/** Nombre de matchs lancés ensemble à chaque créneau : un seul match par créneau. */
export const VIRTUAL_BATCH_SIZE = 1;

/** Un seul direct : la durée (5 min) est plus courte que l'intervalle (28 min 48 s). */
export const VIRTUAL_CONCURRENT_LIVE = 1;

/** Une journée UTC contient exactement 50 créneaux de 28 min 48 s. */
export const VIRTUAL_MATCHES_PER_DAY = 50;
export const VIRTUAL_SLOTS_PER_DAY = VIRTUAL_MATCHES_PER_DAY / VIRTUAL_BATCH_SIZE;
export const VIRTUAL_SLOT_MS = 24 * 60 * 60_000 / VIRTUAL_SLOTS_PER_DAY;

/** Nombre maximal de matchs virtuels à venir affichés simultanément (hors direct). */
export const VIRTUAL_UPCOMING_DISPLAY_LIMIT = 10;

/** Libellé d'un match virtuel arrivé au terme de sa durée. */
export const VIRTUAL_ENDED_LABEL = "Terminé";

/** `4:42` — horloge réelle d'un match virtuel (minutes pleines : secondes). */
export function formatVirtualClock(
  totalSeconds: number,
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): string {
  const sec = Math.max(
    0,
    Math.min(
      Math.max(0, durationSeconds),
      Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0),
    ),
  );
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Secondes réelles écoulées depuis le coup d'envoi, bornées à la durée du match. */
export function virtualElapsedSeconds(
  startsAtMs: number,
  nowMs: number = Date.now(),
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): number {
  if (!Number.isFinite(startsAtMs)) return 0;
  const raw = (nowMs - startsAtMs) / 1_000;
  return Math.max(0, Math.min(Math.max(0, durationSeconds), raw));
}

/**
 * Minute « football » équivalente (1..90), utilisée uniquement pour l'ordre des
 * faits de match et la compatibilité du règlement : elle n'est **jamais affichée**.
 */
export function virtualGameMinute(
  elapsedSeconds: number,
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): number {
  const ratio = Math.max(
    0,
    Math.min(1, elapsedSeconds / Math.max(1, durationSeconds)),
  );
  return Math.max(1, Math.min(90, Math.ceil(ratio * 90)));
}

export interface VirtualClock {
  /** `0:00` … `4:59`, ou `Terminé`. */
  display: string;
  elapsedSeconds: number;
  isFinished: boolean;
  progressPct: number;
  gameMinute: number;
}

/** Horloge d'un match virtuel à l'instant `nowMs`. */
export function virtualClock(
  startsAtMs: number,
  nowMs: number = Date.now(),
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): VirtualClock {
  const elapsedSeconds = virtualElapsedSeconds(startsAtMs, nowMs, durationSeconds);
  const isFinished = elapsedSeconds >= durationSeconds;
  return {
    display: isFinished
      ? VIRTUAL_ENDED_LABEL
      : formatVirtualClock(elapsedSeconds, durationSeconds),
    elapsedSeconds: Math.floor(elapsedSeconds),
    isFinished,
    progressPct: Math.min(100, (elapsedSeconds / Math.max(1, durationSeconds)) * 100),
    gameMinute: virtualGameMinute(elapsedSeconds, durationSeconds),
  };
}

/** Index du créneau de 28 min 48 s contenant `ms` (grille alignée sur minuit UTC). */
export function virtualSlotIndex(ms: number): number {
  return Math.floor(ms / VIRTUAL_SLOT_MS);
}

/** Début (ms) du créneau `index` de la grille UTC. */
export function virtualSlotStart(index: number): number {
  return index * VIRTUAL_SLOT_MS;
}

/** Premier créneau dont le coup d'envoi est au moins à `ms`. */
export function nextVirtualSlotStart(ms: number): number {
  return virtualSlotStart(Math.ceil(ms / VIRTUAL_SLOT_MS));
}

/** Vrai si `ms` tombe pile sur un début de créneau de la grille. */
export function isVirtualSlotStart(ms: number): boolean {
  return ms % VIRTUAL_SLOT_MS === 0;
}

/** Vrai uniquement pour une programmation conforme à la cadence et durée actuelles. */
export function isCurrentVirtualSchedule(
  startsAtMs: number,
  durationSeconds: number | null | undefined,
): boolean {
  return (
    isVirtualSlotStart(startsAtMs) &&
    resolveVirtualDurationSeconds(durationSeconds) === VIRTUAL_MATCH_SECONDS
  );
}
