/**
 * État « en cours » des questions de prédiction, côté client.
 *
 * Les questions de match (espn_match) ferment dès le coup d'envoi :
 * le serveur expose `kickoffAt` et `live` dans le catalogue, et ce
 * helper recalcule la même chose pour les données en cache. La date
 * de résolution d'une question automatique vaut coup d'envoi + 3,5 h.
 */
export interface LivePredictionLike {
  source?: string | null;
  status: string;
  resolvesAt: string | Date;
  kickoffAt?: string | Date | null;
  live?: boolean | null;
}

export function predictionKickoffAt(q: LivePredictionLike): Date | null {
  if (q.kickoffAt) return new Date(q.kickoffAt);
  if (q.source === "espn_match" && q.resolvesAt) {
    return new Date(new Date(q.resolvesAt).getTime() - 3.5 * 3_600_000);
  }
  return null;
}

/** Vrai dès le coup d'envoi du match (paris fermés, question non résolue). */
export function isLiveQuestion(
  q: LivePredictionLike,
  nowMs: number = Date.now()
): boolean {
  if (q.status !== "open") return false;
  if (q.live != null) return q.live;
  const kickoff = predictionKickoffAt(q);
  return kickoff != null && kickoff.getTime() <= nowMs;
}

/**
 * Coup d'envoi d'une question de match (variante serveur, `Date` acceptés).
 * Sans colonne dédiée, il vaut `resolvesAt` − 3,5 h pour les espn_match.
 */
export function matchKickoffAt(q: {
  source?: string | null;
  kickoffAt?: string | Date | null;
  resolvesAt?: string | Date | null;
}): Date | null {
  return predictionKickoffAt(q as LivePredictionLike);
}

function toNowMs(now: Date | number): number {
  return now instanceof Date ? now.getTime() : now;
}

/**
 * Les paris ferment dès le coup d'envoi pour les questions de match :
 * les cotes d'avant-match ne doivent plus être pariables pendant le
 * match (sinon l'information en direct donnerait un avantage certain).
 */
export function isBettingClosed(
  q: {
    source?: string | null;
    status: string;
    kickoffAt?: string | Date | null;
    resolvesAt?: string | Date | null;
  },
  now: Date | number = new Date()
): boolean {
  if (q.status !== "open") return true;
  const nowMs = toNowMs(now);
  const kickoff = matchKickoffAt(q);
  if (kickoff) return kickoff.getTime() <= nowMs;
  if (q.resolvesAt) return new Date(q.resolvesAt).getTime() <= nowMs;
  return false;
}

/** Vrai quand le match a démarré mais que la question n'est pas encore résolue. */
export function isPredictionLive(
  q: {
    source?: string | null;
    status: string;
    kickoffAt?: string | Date | null;
    resolvesAt?: string | Date | null;
  },
  now: Date | number = new Date()
): boolean {
  if (q.status !== "open") return false;
  const kickoff = matchKickoffAt(q);
  return kickoff != null && kickoff.getTime() <= toNowMs(now);
}

/** Vrai quand on ne peut plus parier : question non ouverte ou coup d'envoi atteint. */
export function isPredictionBettingClosed(
  q: LivePredictionLike,
  nowMs: number = Date.now()
): boolean {
  if (q.status !== "open") return true;
  const kickoff = predictionKickoffAt(q);
  if (kickoff) return kickoff.getTime() <= nowMs;
  return new Date(q.resolvesAt).getTime() <= nowMs;
}
