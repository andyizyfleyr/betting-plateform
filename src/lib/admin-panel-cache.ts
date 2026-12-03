/**
 * Cache mémoire du panneau admin et de l'aperçu IA.
 *
 * Le panneau `/api/admin` est interrogé toutes les 5 s par l'interface
 * d'administration et renvoie plusieurs milliers de lignes (joueurs, paris,
 * dépôts, retraits, matchs, pronostics). Sans cache, chaque poll relisait tout
 * depuis Neon : c'était le plus gros poste de transfert réseau de la plateforme.
 *
 * - Panneau : 10 s (deux polls sur trois environ sont servis depuis la RAM).
 * - Aperçu IA : 60 s (il parcourt les 600 derniers paris ; il ne change pas en
 *   quelques secondes).
 *
 * Toute mutation admin (`POST /api/admin`) vide les deux caches immédiatement :
 * l'admin voit toujours le résultat de son action en temps réel.
 */

const ADMIN_PANEL_TTL_MS = 10_000;
const ADMIN_ML_TTL_MS = 60_000;

interface CacheSlot {
  at: number;
  value: unknown;
}

interface AdminCacheState {
  panel: CacheSlot | null;
  ml: CacheSlot | null;
  panelInFlight: Promise<unknown> | null;
  mlInFlight: Promise<unknown> | null;
}

const globalStore = globalThis as typeof globalThis & {
  __pulseAdminPanelCacheV1?: AdminCacheState;
};

function getState(): AdminCacheState {
  if (!globalStore.__pulseAdminPanelCacheV1) {
    globalStore.__pulseAdminPanelCacheV1 = {
      panel: null,
      ml: null,
      panelInFlight: null,
      mlInFlight: null,
    };
  }
  return globalStore.__pulseAdminPanelCacheV1;
}

/** Vide les caches admin (appelé après chaque mutation administrateur). */
export function invalidateAdminPanelCache(): void {
  const st = getState();
  st.panel = null;
  st.ml = null;
}

export async function getCachedAdminPanel<T>(loader: () => Promise<T>): Promise<T> {
  const st = getState();
  const now = Date.now();
  if (st.panel && now - st.panel.at < ADMIN_PANEL_TTL_MS) {
    return st.panel.value as T;
  }
  if (st.panelInFlight) return st.panelInFlight as Promise<T>;

  const task = loader()
    .then((value) => {
      st.panel = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      st.panelInFlight = null;
    });

  st.panelInFlight = task;
  return task;
}

export async function getCachedAdminMlOverview<T>(loader: () => Promise<T>): Promise<T> {
  const st = getState();
  const now = Date.now();
  if (st.ml && now - st.ml.at < ADMIN_ML_TTL_MS) {
    return st.ml.value as T;
  }
  if (st.mlInFlight) return st.mlInFlight as Promise<T>;

  const task = loader()
    .then((value) => {
      st.ml = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      st.mlInFlight = null;
    });

  st.mlInFlight = task;
  return task;
}
