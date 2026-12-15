// `after()` (Next 16) n'est autorisé que dans les modules serveur : Next refuse
// qu'un module atteint par un composant client l'importe. Les bibliothèques
// partagées entre rendu client et route handlers (ex. `odds-1xbet`) planifient
// donc leur travail via ce registre, alimenté une fois par le module serveur
// `after-server`.
type AfterScheduler = (task: Promise<unknown>) => void;

type GlobalWithScheduler = typeof globalThis & { __pulseAfterScheduler?: AfterScheduler };

/** Enregistre le planificateur de tâches post-réponse (appelé par `after-server`). */
export function registerAfterScheduler(scheduler: AfterScheduler): void {
  (globalThis as GlobalWithScheduler).__pulseAfterScheduler = scheduler;
}

/** Planifie `task` après la réponse. Sans registre (rendu client), le travail est abandonné. */
export function scheduleAfter(task: Promise<unknown>): void {
  const scheduler = (globalThis as GlobalWithScheduler).__pulseAfterScheduler;
  if (!scheduler) {
    void task.catch(() => undefined);
    return;
  }
  try {
    scheduler(task);
  } catch {
    void task.catch(() => undefined);
  }
}
