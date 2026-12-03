import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { matches, type MatchRow } from "@/db/schema";
import { fullHydrationColumns } from "@/lib/match-hydration-projection";

/**
 * Chargement à la demande des colonnes lourdes d'un match (`events`,
 * `real_stats`, `tick_history`, `markets`, `scripted_events`).
 *
 * Le store mémoire (`src/lib/active-state-cache.ts`) ne transporte plus ces JSON
 * que pour les lignes qui en ont besoin. Les écrans qui les affichent vraiment
 * (fiche match, historique ciblé, combiné en cours) passent par ici : une seule
 * ligne, mise en cache quelques secondes, jamais plus de quelques Ko.
 */

const HEAVY_ROW_TTL_MS = 45_000;
const MAX_HEAVY_ROWS = 120;

const heavyCache = new Map<number, { at: number; row: MatchRow }>();
const inflight = new Map<number, Promise<MatchRow | null>>();

function trimCache(): void {
  while (heavyCache.size > MAX_HEAVY_ROWS) {
    const oldest = heavyCache.keys().next().value;
    if (oldest === undefined) break;
    heavyCache.delete(oldest);
  }
}

/** Vrai si la fiche complète du match est déjà en mémoire (aucune requête SQL). */
export function isMatchHeavyFresh(matchId: number): boolean {
  const hit = heavyCache.get(matchId);
  return Boolean(hit && Date.now() - hit.at < HEAVY_ROW_TTL_MS);
}

export function invalidateHeavyMatchCache(matchIds?: number[]): void {
  if (!matchIds || matchIds.length === 0) {
    heavyCache.clear();
    return;
  }
  for (const id of matchIds) heavyCache.delete(id);
}

/** Lit la ligne complète d'un match (colonnes explicites, jamais `SELECT *`). */
export async function loadMatchHeavyRow(
  matchId: number,
  force = false
): Promise<MatchRow | null> {
  if (!force) {
    const hit = heavyCache.get(matchId);
    if (hit && Date.now() - hit.at < HEAVY_ROW_TTL_MS) return hit.row;
    const pending = inflight.get(matchId);
    if (pending) return pending;
  }

  const task = (async () => {
    try {
      const [row] = await db
        .select(fullHydrationColumns)
        .from(matches)
        .where(eq(matches.id, matchId))
        .limit(1);
      if (!row) return null;
      heavyCache.set(matchId, { at: Date.now(), row });
      trimCache();
      return row;
    } finally {
      inflight.delete(matchId);
    }
  })();

  inflight.set(matchId, task);
  return task;
}

/** Version groupée : utilisée quand plusieurs matchs doivent être lus en entier. */
export async function loadMatchHeavyRows(matchIds: number[]): Promise<MatchRow[]> {
  const unique = [...new Set(matchIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (unique.length === 0) return [];

  const missing = unique.filter((id) => !isMatchHeavyFresh(id));
  if (missing.length > 0) {
    const rows = await db
      .select(fullHydrationColumns)
      .from(matches)
      .where(inArray(matches.id, missing));
    const at = Date.now();
    for (const row of rows) heavyCache.set(row.id, { at, row });
    trimCache();
  }

  const out: MatchRow[] = [];
  for (const id of unique) {
    const hit = heavyCache.get(id);
    if (hit) out.push(hit.row);
  }
  return out;
}
