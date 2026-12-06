/**
 * Modèle des matchs virtuels — totalement séparé du modèle des matchs réels.
 *
 * Règles produit :
 * - un match dure **exactement 5 minutes réelles** (`VIRTUAL_MATCH_SECONDS`) ;
 * - le chrono affiché est une **horloge réelle mm:ss** de `0:00` à `5:00`, sans
 *   découpage en « pas » et sans temps additionnel ;
 * - deux matchs partent ensemble toutes les **1 h 36** (`VIRTUAL_SLOT_MS`), soit
 *   **15 créneaux et 30 matchs par jour**, ni plus ni moins (1 h 36 × 15 = 24 h).
 *
 * Module pur (aucune dépendance serveur) : partagé par le moteur, l'API et les
 * applications web + mobile.
 */

/** Durée réelle d'un match virtuel (secondes). */
export const VIRTUAL_MATCH_SECONDS = 300;

/** Durée réelle d'un match virtuel (millisecondes). */
export const VIRTUAL_MATCH_DURATION_MS = VIRTUAL_MATCH_SECONDS * 1_000;

/** Nombre de matchs lancés ensemble à chaque créneau. */
export const VIRTUAL_BATCH_SIZE = 2;

/** Intervalle entre deux créneaux : 1 h 36 (divise exactement 24 h). */
export const VIRTUAL_SLOT_MS = 96 * 60_000;

/** Créneaux par jour (24 h / 1 h 36). */
export const VIRTUAL_SLOTS_PER_DAY = 15;

/** Matchs par jour : 15 créneaux × 2 matchs. */
export const VIRTUAL_MATCHES_PER_DAY =
  VIRTUAL_SLOTS_PER_DAY * VIRTUAL_BATCH_SIZE;

/** Libellé d'un match arrivé au terme de ses 5 minutes. */
export const VIRTUAL_ENDED_LABEL = "Terminé";

/** `2:07` — horloge réelle d'un match virtuel (minutes pleines : secondes). */
export function formatVirtualClock(totalSeconds: number): string {
  const sec = Math.max(
    0,
    Math.min(
      VIRTUAL_MATCH_SECONDS,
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
): number {
  if (!Number.isFinite(startsAtMs)) return 0;
  const raw = (nowMs - startsAtMs) / 1_000;
  return Math.max(0, Math.min(VIRTUAL_MATCH_SECONDS, raw));
}

/**
 * Minute « football » équivalente (1..90), utilisée uniquement pour l'ordre des
 * faits de match et la compatibilité du règlement : elle n'est **jamais affichée**.
 */
export function virtualGameMinute(elapsedSeconds: number): number {
  const ratio = Math.max(
    0,
    Math.min(1, elapsedSeconds / VIRTUAL_MATCH_SECONDS),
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
): VirtualClock {
  const elapsedSeconds = virtualElapsedSeconds(startsAtMs, nowMs);
  const isFinished = elapsedSeconds >= VIRTUAL_MATCH_SECONDS;
  return {
    display: isFinished
      ? VIRTUAL_ENDED_LABEL
      : formatVirtualClock(elapsedSeconds),
    elapsedSeconds: Math.floor(elapsedSeconds),
    isFinished,
    progressPct: Math.min(100, (elapsedSeconds / VIRTUAL_MATCH_SECONDS) * 100),
    gameMinute: virtualGameMinute(elapsedSeconds),
  };
}

/** Index du créneau de 1 h 36 contenant `ms` (grille alignée sur l'époque UTC). */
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

/**
 * Fenêtre pendant laquelle les deux matchs d'un même créneau peuvent être lancés.
 * Sert à autoriser le second coup d'envoi du lot tout en interdisant un départ isolé.
 */
export const VIRTUAL_BATCH_WINDOW_MS = 2 * 60_000;
