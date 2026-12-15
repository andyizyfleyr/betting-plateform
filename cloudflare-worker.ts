// Le worker OpenNext est généré par `opennextjs-cloudflare build` dans
// `.open-next/worker.js`. On l'importe pour conserver le handler HTTP complet,
// puis on ajoute le handler `scheduled` que Wrangler appelle pour le cron
// quotidien (le tick de prix reste piloté par ses planificateurs externes :
// cron-job.org et le workflow GitHub `virtual-heartbeat`).
// @ts-ignore - le module n'existe qu'après le build OpenNext.
import openNextWorker from "./.open-next/worker.js";

// Réexport les classes Durable Objects internes (queue/tag cache) si le build
// les génère ; `export *` reste valide quand il n'y en a pas.
// @ts-ignore - classes Durable Objects exportées par le worker généré.
export * from "./.open-next/worker.js";

import type {
  CfExecutionContext,
  CfScheduledController,
  CfWorkerEnv,
  CfWorker,
} from "./cloudflare-worker.types";

/** Correspondance entre l'expression Cloudflare et l'endpoint Next.js. */
const CRON_ROUTES: Record<string, string> = {
  "15 3 * * *": "/api/cron/archive",
};

export default {
  fetch: openNextWorker.fetch,
  async scheduled(
    controller: CfScheduledController,
    env: CfWorkerEnv,
    ctx: CfExecutionContext
  ): Promise<void> {
    const route = CRON_ROUTES[controller.cron];
    if (!route) return;

    const secret = env.CRON_SECRET?.trim();
    if (!secret) {
      console.error(`[cron] CRON_SECRET absent pour ${controller.cron}`);
      return;
    }

    try {
      // Appel direct du handler OpenNext : pas de round-trip réseau, et le
      // contexte d'exécution reste celui du cron (utile pour `after()`).
      const response = await openNextWorker.fetch(
        new Request(new URL(route, "https://pulse-bet.internal"), {
          headers: { Authorization: `Bearer ${secret}` },
        }),
        env,
        ctx
      );
      if (!response.ok) {
        console.error(`[cron] ${controller.cron} -> ${route} HTTP ${response.status}`);
      }
    } catch (err) {
      console.error(`[cron] ${controller.cron} -> ${route} échec`, err);
    }
  },
} satisfies CfWorker;
