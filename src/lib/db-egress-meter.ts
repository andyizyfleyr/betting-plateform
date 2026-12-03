import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Compteur d'octets lus en base, par route.
 *
 * Le quota Neon (5 Go de transfert réseau / projet / mois) se compte en octets
 * renvoyés par PostgreSQL. Ce module mesure ces octets **à la sortie du pool `pg`**
 * et les attribue à la route HTTP qui a déclenché la requête.
 *
 * - Aucune requête supplémentaire : tout est agrégé en RAM (donc 0 octet de plus).
 * - Attribution via `AsyncLocalStorage` : chaque handler appelle
 *   `enterDbEgressRoute("GET /api/…")` en première ligne.
 * - Deux vues : totaux depuis le démarrage de l'instance, et fenêtre glissante de 5 min.
 * - Les octets sont une estimation de la taille utile des lignes (`jsonb` compris),
 *   ce qui correspond à ce que Neon facture à quelques pour cent près.
 *
 * Important : les chiffres sont **par instance Vercel**. Une instance froide repart de zéro.
 */

const WINDOW_MS = 5 * 60_000;
const MAX_ROUTES = 60;
const UNATTRIBUTED = "(non attribué)";

interface Counters {
  queries: number;
  rows: number;
  bytes: number;
}

interface RouteEntry extends Counters {
  route: string;
  lastAt: number;
}

interface MeterState {
  startedAt: number;
  totals: Counters;
  routes: Map<string, RouteEntry>;
  windowStart: number;
  window: Map<string, Counters>;
  installed: boolean;
  /** Nombre d'appels à `enterDbEgressRoute` (sert de témoin d'attribution). */
  routeEnters: number;
  /** Dernière route déclarée et son horodatage (repli si le contexte ALS est perdu). */
  lastRoute: string | null;
  lastRouteAt: number;
  /** Requêtes attribuées via le repli temporel (transparence). */
  hintAttributions: number;
}

/**
 * L'`AsyncLocalStorage` est stocké sur `globalThis` : Next.js compile chaque route
 * dans son propre bundle, donc plusieurs copies de ce module coexistent dans le
 * même processus. Sans ce partage, le pool enrobé par une copie ne verrait jamais
 * le contexte posé par une autre copie — c'était la cause des 100 % « non attribué ».
 */
const globalStore = globalThis as typeof globalThis & {
  __pulseDbEgressMeterV1?: MeterState;
  __pulseDbEgressAlsV1?: AsyncLocalStorage<{ route: string }>;
};

function getRouteContext(): AsyncLocalStorage<{ route: string }> {
  if (!globalStore.__pulseDbEgressAlsV1) {
    globalStore.__pulseDbEgressAlsV1 = new AsyncLocalStorage<{ route: string }>();
  }
  return globalStore.__pulseDbEgressAlsV1;
}

/**
 * Fenêtre pendant laquelle la dernière route déclarée sert de repli.
 * Volontairement très courte : depuis que la route est capturée **à l'appel SQL**
 * (et non après `await`), le repli ne sert qu'aux cas résiduels — et une fenêtre
 * large attribuerait à tort des requêtes de fond à la dernière route visitée.
 */
const ROUTE_HINT_TTL_MS = 750;

function getState(): MeterState {
  if (!globalStore.__pulseDbEgressMeterV1) {
    globalStore.__pulseDbEgressMeterV1 = {
      startedAt: Date.now(),
      totals: { queries: 0, rows: 0, bytes: 0 },
      routes: new Map(),
      windowStart: Date.now(),
      window: new Map(),
      installed: false,
      routeEnters: 0,
      lastRoute: null,
      lastRouteAt: 0,
      hintAttributions: 0,
    };
  }
  return globalStore.__pulseDbEgressMeterV1;
}

/**
 * Déclare la route courante pour toutes les requêtes SQL de ce contexte asynchrone.
 * À appeler en première ligne d'un handler (aucun coût mesurable).
 */
export function enterDbEgressRoute(route: string): void {
  const st = getState();
  st.routeEnters += 1;
  st.lastRoute = route;
  st.lastRouteAt = Date.now();
  getRouteContext().enterWith({ route });
}

/** Variante explicite pour les appelants qui préfèrent encapsuler un bloc. */
export function runWithDbEgressRoute<T>(route: string, fn: () => Promise<T>): Promise<T> {
  const st = getState();
  st.routeEnters += 1;
  st.lastRoute = route;
  st.lastRouteAt = Date.now();
  return getRouteContext().run({ route }, fn);
}

function roughValueBytes(value: unknown): number {
  if (value == null) return 4;
  const t = typeof value;
  if (t === "number") return 8;
  if (t === "boolean") return 5;
  if (t === "string") return Buffer.byteLength(value as string, "utf8");
  if (value instanceof Date) return 26;
  if (Buffer.isBuffer(value)) return (value as Buffer).length;
  // jsonb / tableaux : la sérialisation est exactement ce qui traverse le réseau.
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return 32;
  }
}

function roughRowBytes(row: Record<string, unknown>): number {
  let total = 0;
  for (const key in row) {
    total += roughValueBytes(row[key]) + key.length + 4;
  }
  return total + 8;
}

/** Estime la taille utile d'un jeu de lignes (échantillonné au-delà de 40 lignes). */
function estimateRowsBytes(rows: Array<Record<string, unknown>>): number {
  const sampleSize = Math.min(rows.length, 40);
  let sample = 0;
  for (let i = 0; i < sampleSize; i++) {
    sample += roughRowBytes(rows[i]);
  }
  if (sampleSize === 0) return 0;
  return Math.round((sample / sampleSize) * rows.length);
}

function bump(map: Map<string, Counters>, key: string, delta: Counters, now: number): void {
  const current = map.get(key);
  if (current) {
    current.queries += delta.queries;
    current.rows += delta.rows;
    current.bytes += delta.bytes;
  } else {
    map.set(key, { ...delta });
  }
  void now;
}

/**
 * Route courante, résolue **synchronement dans la pile du handler**.
 *
 * Indispensable : `pg` résout ses promesses depuis le callback de la socket TCP,
 * une ressource asynchrone créée bien avant la requête. Le contexte ALS y est donc
 * perdu — le lire après `await` donnerait toujours `undefined`. On capture donc le
 * nom de la route au moment de l'appel SQL, puis on mesure au retour.
 */
function resolveRouteNow(): { route: string; viaHint: boolean } {
  const alsRoute = getRouteContext().getStore()?.route;
  if (alsRoute) return { route: alsRoute, viaHint: false };

  const st = getState();
  if (st.lastRoute && Date.now() - st.lastRouteAt < ROUTE_HINT_TTL_MS) {
    return { route: st.lastRoute, viaHint: true };
  }
  return { route: UNATTRIBUTED, viaHint: false };
}

function recordQuery(rows: unknown, route: string, viaHint: boolean, now: number): void {
  const st = getState();
  if (now - st.windowStart >= WINDOW_MS) {
    st.windowStart = now;
    st.window.clear();
  }

  const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  const delta: Counters = {
    queries: 1,
    rows: list.length,
    bytes: list.length > 0 ? estimateRowsBytes(list) : 0,
  };

  if (viaHint) st.hintAttributions += 1;

  st.totals.queries += delta.queries;
  st.totals.rows += delta.rows;
  st.totals.bytes += delta.bytes;

  const entry = st.routes.get(route);
  if (entry) {
    entry.queries += delta.queries;
    entry.rows += delta.rows;
    entry.bytes += delta.bytes;
    entry.lastAt = now;
  } else {
    if (st.routes.size >= MAX_ROUTES) {
      // Évince la route la moins coûteuse pour borner la mémoire.
      let cheapestKey: string | null = null;
      let cheapestBytes = Number.POSITIVE_INFINITY;
      for (const [key, value] of st.routes) {
        if (value.bytes < cheapestBytes) {
          cheapestBytes = value.bytes;
          cheapestKey = key;
        }
      }
      if (cheapestKey) st.routes.delete(cheapestKey);
    }
    st.routes.set(route, { route, ...delta, lastAt: now });
  }

  bump(st.window, route, delta, now);
}

type QueryableClient = {
  query: (...args: unknown[]) => unknown;
};

/**
 * Enveloppe le pool `pg` (et chaque client prêté par le pool) pour mesurer les
 * octets renvoyés par PostgreSQL. Idempotent : un seul enrobage par objet.
 */
export function installDbEgressMeter(pool: unknown): void {
  const st = getState();
  if (st.installed) return;
  st.installed = true;

  const wrap = (client: QueryableClient) => {
    const target = client as QueryableClient & { __egressWrapped?: boolean };
    if (target.__egressWrapped) return;
    target.__egressWrapped = true;
    const original = client.query.bind(client);
    client.query = function patchedQuery(this: unknown, ...args: unknown[]) {
      // Capturé ici, dans la pile du handler : après `await`, le contexte pg est perdu.
      const { route, viaHint } = resolveRouteNow();
      const result = original(...args) as unknown;
      if (result && typeof (result as Promise<unknown>).then === "function") {
        return (result as Promise<{ rows?: unknown }>).then((res) => {
          try {
            recordQuery(res?.rows, route, viaHint, Date.now());
          } catch {
            /* la mesure ne doit jamais casser une requête */
          }
          return res;
        });
      }
      return result;
    } as QueryableClient["query"];
  };

  // On enrobe uniquement les clients prêtés par le pool : `pool.query` délègue
  // toujours à un client (événement `acquire`), donc tout est mesuré une seule
  // fois — sans double comptage entre le pool et le client.
  const poolTarget = pool as {
    on?: (event: "acquire", listener: (client: unknown) => void) => unknown;
  };
  poolTarget.on?.("acquire", (client) => wrap(client as QueryableClient));
}

export interface EgressRouteSnapshot {
  route: string;
  queries: number;
  rows: number;
  bytes: number;
  bytesPerHour: number;
  share: number;
  windowBytes: number;
  windowQueries: number;
}

export interface DbEgressSnapshot {
  startedAt: string;
  uptimeMs: number;
  windowMs: number;
  totalQueries: number;
  totalRows: number;
  totalBytes: number;
  bytesPerHour: number;
  monthlyEstimateBytes: number;
  /** Nombre de handlers ayant déclaré leur route (témoin d'attribution). */
  routeEnters: number;
  /** Requêtes attribuées par le repli temporel plutôt que par le contexte ALS. */
  hintAttributions: number;
  routes: EgressRouteSnapshot[];
}

/** Photographie mémoire (aucune requête SQL). */
export function getDbEgressSnapshot(): DbEgressSnapshot {
  const st = getState();
  const now = Date.now();
  if (now - st.windowStart >= WINDOW_MS) {
    st.windowStart = now;
    st.window.clear();
  }

  const uptimeMs = Math.max(1, now - st.startedAt);
  const routes: EgressRouteSnapshot[] = [...st.routes.values()]
    .map((entry) => {
      const win = st.window.get(entry.route);
      return {
        route: entry.route,
        queries: entry.queries,
        rows: entry.rows,
        bytes: entry.bytes,
        bytesPerHour: Math.round((entry.bytes / uptimeMs) * 3_600_000),
        share: st.totals.bytes > 0 ? Math.round((entry.bytes / st.totals.bytes) * 1000) / 10 : 0,
        windowBytes: win?.bytes ?? 0,
        windowQueries: win?.queries ?? 0,
      };
    })
    .sort((a, b) => b.bytes - a.bytes);

  return {
    startedAt: new Date(st.startedAt).toISOString(),
    uptimeMs,
    windowMs: WINDOW_MS,
    totalQueries: st.totals.queries,
    totalRows: st.totals.rows,
    totalBytes: st.totals.bytes,
    bytesPerHour: Math.round((st.totals.bytes / uptimeMs) * 3_600_000),
    monthlyEstimateBytes: Math.round((st.totals.bytes / uptimeMs) * 30 * 24 * 3_600_000),
    routeEnters: st.routeEnters,
    hintAttributions: st.hintAttributions,
    routes,
  };
}

/** Remet les compteurs à zéro (utilisé par le bouton admin). */
export function resetDbEgressMeter(): void {
  const st = getState();
  st.startedAt = Date.now();
  st.totals = { queries: 0, rows: 0, bytes: 0 };
  st.routes.clear();
  st.windowStart = Date.now();
  st.window.clear();
  st.hintAttributions = 0;
}
