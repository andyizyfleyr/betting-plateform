import { getTableColumns, sql } from "drizzle-orm";
import { matches, type MatchRow } from "@/db/schema";

// Lecture complète : réservée aux chemins qui écrivent réellement la ligne
// (moteur, règlement) ou qui affichent la fiche d'un match.
export const fullHydrationColumns = getTableColumns(matches);

/**
 * Projection de réconciliation « affichage » utilisée par le store mémoire
 * (`ensureMatchStoreHydrated`) : les JSON volumineux ne traversent le réseau
 * que pour les lignes qui en ont réellement besoin.
 *
 * - `events`      : uniquement les matchs en direct (flux de buts / cartons).
 * - `tickHistory` : uniquement les matchs en direct (hystérésis des cotes).
 * - `realStats`   : uniquement les matchs réels (statistiques du flux ESPN).
 * - `markets`     : uniquement les matchs réels (marchés personnalisés admin) —
 *                   les marchés des matchs virtuels sont recalculés à l'affichage.
 *
 * Tout le reste (score, minute, statut, cotes, équipes, logos) reste inchangé.
 * Les lignes complètes restent disponibles à la demande via
 * `src/lib/match-heavy-cache.ts` (fiche match, historique, paris en cours).
 */
export const displayHydrationColumns = {
  ...fullHydrationColumns,
  events: sql<MatchRow["events"]>`CASE WHEN ${matches.status} = 'live' THEN ${matches.events} ELSE '[]'::jsonb END`,
  tickHistory: sql<MatchRow["tickHistory"]>`CASE WHEN ${matches.status} = 'live' THEN ${matches.tickHistory} ELSE '[]'::jsonb END`,
  realStats: sql<MatchRow["realStats"]>`CASE WHEN ${matches.source} = 'manual' THEN ${matches.realStats} ELSE NULL::jsonb END`,
  markets: sql<MatchRow["markets"]>`CASE WHEN ${matches.source} = 'manual' THEN ${matches.markets} ELSE NULL::jsonb END`,
};
