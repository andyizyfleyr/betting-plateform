// Types minimales du runtime Workers, déclarés localement pour ne pas entrer
// en conflit avec les types DOM de Next.js (le triple-slash global de
// `@cloudflare/workers-types` redéclare `Request`/`Response` et casserait
// `req.json()` typé dans tout le projet).

export interface CfExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface CfScheduledController {
  readonly cron: string;
  readonly scheduledTime: number;
  noRetry(): void;
}

export interface CfWorkerEnv {
  CRON_SECRET?: string;
}

export interface CfWorker {
  fetch(
    request: Request,
    env?: CfWorkerEnv,
    ctx?: CfExecutionContext
  ): Response | Promise<Response>;
  scheduled?(
    controller: CfScheduledController,
    env: CfWorkerEnv,
    ctx: CfExecutionContext
  ): void | Promise<void>;
}
