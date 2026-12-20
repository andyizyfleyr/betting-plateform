import type { OddsChangePolicy } from "./api";

/** Persiste une tentative jusqu'à confirmation du serveur, même après un redémarrage. */
export type PredictionAttemptPayload = {
  questionId: number;
  selection: string;
  stake: number;
  expectedOdds: number;
  oddsPolicy: OddsChangePolicy;
  expectedMaxPayoutXof: number;
};
export type PredictionAttempt = { payload: PredictionAttemptPayload; idempotencyKey: string };
export interface AttemptStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(action);
  locks.set(key, next);
  try { return await next; } finally { if (locks.get(key) === next) locks.delete(key); }
}
function storageKey(userId: number, questionId: number) {
  return `pulse:prediction-attempt:v1:${userId}:${questionId}`;
}
function samePayload(a: PredictionAttemptPayload, b: PredictionAttemptPayload): boolean {
  return a.questionId === b.questionId && a.selection === b.selection && a.stake === b.stake &&
    a.expectedOdds === b.expectedOdds && a.oddsPolicy === b.oddsPolicy &&
    a.expectedMaxPayoutXof === b.expectedMaxPayoutXof;
}
function parseAttempt(raw: string): PredictionAttempt {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Tentative précédente illisible.");
  const attempt = value as Partial<PredictionAttempt>;
  const p = attempt.payload;
  if (!p || typeof p.questionId !== "number" || typeof p.selection !== "string" ||
      typeof p.stake !== "number" || typeof p.expectedOdds !== "number" ||
      !["confirm_all", "accept_higher", "accept_all"].includes(p.oddsPolicy) || typeof p.expectedMaxPayoutXof !== "number" ||
      typeof attempt.idempotencyKey !== "string" || !attempt.idempotencyKey) {
    throw new Error("Tentative précédente illisible.");
  }
  return attempt as PredictionAttempt;
}
export class PendingPredictionAttemptError extends Error {
  constructor() {
    super("Une tentative précédente n'a pas été confirmée. Vérifiez Mes paris et réessayez avec la même sélection, mise et cote, ou contactez le support.");
  }
}
export async function readPredictionAttempt(
  storage: AttemptStorage, userId: number, questionId: number,
): Promise<PredictionAttempt | null> {
  const key = storageKey(userId, questionId);
  return withLock(key, async () => {
    const raw = await storage.getItem(key);
    return raw === null ? null : parseAttempt(raw);
  });
}
export async function acquirePredictionAttempt(
  storage: AttemptStorage, userId: number, payload: PredictionAttemptPayload, createKey: () => string,
): Promise<{ attempt: PredictionAttempt; isNew: boolean }> {
  const key = storageKey(userId, payload.questionId);
  return withLock(key, async () => {
    const raw = await storage.getItem(key);
    if (raw !== null) {
      const previous = parseAttempt(raw);
      if (!samePayload(previous.payload, payload)) throw new PendingPredictionAttemptError();
      return { attempt: previous, isNew: false };
    }
    const attempt = { payload, idempotencyKey: createKey() };
    await storage.setItem(key, JSON.stringify(attempt));
    return { attempt, isNew: true };
  });
}
export async function resolvePredictionAttempt(
  storage: AttemptStorage, userId: number, attempt: PredictionAttempt,
): Promise<void> {
  const key = storageKey(userId, attempt.payload.questionId);
  await withLock(key, async () => {
    const raw = await storage.getItem(key);
    if (raw === null) return;
    if (parseAttempt(raw).idempotencyKey === attempt.idempotencyKey) await storage.removeItem(key);
  });
}
