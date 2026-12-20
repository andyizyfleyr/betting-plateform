import { eq } from "drizzle-orm";
import {
  ensureGameLinesForMatch,
  oddsProviderVersion,
  refreshOddsProviderForRead,
} from "@/lib/odds-1xbet";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { hydrateLiveMatchRow } from "@/db/engine";
import { matches } from "@/db/schema";
import { ensureSeeded } from "@/db/seed";
import {
  ensureMatchStoreHydrated,
  getCachedMatchById,
  upsertCachedMatches,
} from "@/lib/active-state-cache";
import { formatServerErrorResponse } from "@/lib/db-error";
import { isMatchHeavyFresh, loadMatchHeavyRow } from "@/lib/match-heavy-cache";
import { hasNewerFeedSync } from "@/lib/match-feed-recency";
import { fullHydrationColumns } from "@/lib/match-hydration-projection";
import {
  marketsCatalogFingerprint,
  oddsProviderDebug,
} from "@/lib/markets";
import { serializePublicMatch } from "@/lib/match-serializer";
import { ensureMlLoaded } from "@/lib/ml-engine";
import { isRealFeedSyncInFlight, isRealMatchFeedStale } from "@/lib/real-sports-feed";
import {
  EDGE_CACHE_TAGS,
  hasUnexpectedSearchParams,
  isManualRefreshRequest,
  publicJsonWithEdgeCache,
  rejectUnexpectedQueryParams,
  runSingleflight,
} from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";

export const dynamic = "force-dynamic";

const SINGLE_MATCH_ACTIVE_POLICY = {
  maxAge: 2,
  sMaxAge: 10,
  staleWhileRevalidate: 10,
  tags: [EDGE_CACHE_TAGS.matches],
} as const;

const SINGLE_MATCH_FINISHED_POLICY = {
  maxAge: 5,
  sMaxAge: 30,
  staleWhileRevalidate: 60,
  tags: [EDGE_CACHE_TAGS.matches, EDGE_CACHE_TAGS.history],
} as const;

type DetailCacheEntry = {
  signature: string;
  match: Awaited<ReturnType<typeof serializePublicMatch>>;
  oddsDebug: ReturnType<typeof oddsProviderDebug>;
  at: number;
};

const matchDetailCache = new Map<number, DetailCacheEntry>();
const MATCH_DETAIL_CACHE_MAX = 250;
// Une instance serverless peut avoir une copie live obsolète alors qu'une autre a
// déjà synchronisé la base. Limiter les lectures ciblées en cas de panne durable.
const staleMatchReads = new Map<number, number>();
const STALE_MATCH_READ_INTERVAL_MS = 10_000;


function detailStateSignature(row: Parameters<typeof serializePublicMatch>[0], now: number): string {
  const rowJson = JSON.stringify(row, (key, value) =>
    key === "updatedAt" ? undefined : value,
  );
  return [
    rowJson,
    row.status === "live" ? Math.floor(now / 1000) : 0,
    oddsProviderVersion(),
    marketsCatalogFingerprint(),
  ].join("|");
}

/**
 * GET /api/matches/[id] — Flux ultra-léger (~3 Ko au lieu de ~180 Ko) pour la page
 * dédiée d'un match `/matchs/[id]` et la feuille de marchés :
 * 0 requête SQL à chaud via `getCachedMatchById`, repli PK indexé pour les matchs anciens.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  enterDbEgressRoute("GET /api/matches/[id]");
  try {
    if (hasUnexpectedSearchParams(req.nextUrl.searchParams)) {
      return rejectUnexpectedQueryParams();
    }
    const manualRefresh = isManualRefreshRequest(req);

    const { id: rawId } = await ctx.params;
    if (!/^[1-9]\d{0,9}$/.test(rawId)) {
      return NextResponse.json({ error: "Identifiant de match invalide" }, { status: 400 });
    }
    const matchId = Number(rawId);
    if (!Number.isInteger(matchId) || matchId <= 0 || matchId > 2_147_483_647) {
      return NextResponse.json({ error: "Identifiant de match hors plage" }, { status: 400 });
    }

    // Cotes live réelles : rafraîchies au plus toutes les 12 s, **sans bloquer la réponse**
    // (la fiche doit peindre les marchés tout de suite, les cotes arrivent au tick suivant).
    // Déclenché seulement après validation de l'identifiant (pas de travail sur requête invalide).
    await refreshOddsProviderForRead();

    const result = await runSingleflight(
      manualRefresh ? `api:match:${matchId}:refresh` : `api:match:${matchId}`,
      async () => {
        await ensureSeeded();
        // Moteur et modèles ML : chauffés en tâche de fond, jamais dans le chemin de la
        // réponse. Une fiche match doit répondre en millisecondes, pas attendre un tick.
        void ensureMlLoaded().catch(() => undefined);

        let now = Date.now();
        let row = getCachedMatchById(matchId);
        // Exception ciblée : le match virtuel du créneau UTC vient d'ouvrir mais le
        // tick n'a pas encore persisté son plan ni son statut `live`. On l'attend une
        // seule fois par minute, au tout début du match, pour que la fiche ne serve
        // jamais « à venir »/0-0 en désaccord avec /api/matches/slim.
        const kickoffDue =
          row?.source === "virtual" &&
          row.status === "upcoming" &&
          row.startsAt.getTime() <= now &&
          now < row.startsAt.getTime() +
            (row.virtualDurationSeconds ?? 60) * 1_000;
        if (kickoffDue) {
          await syncLiveMatchesThrottled(false, { manualRefresh }).catch(
            () => undefined,
          );
          now = Date.now();
          row = getCachedMatchById(matchId) ?? row;
        } else {
          void syncLiveMatchesThrottled(false, { manualRefresh }).catch(
            () => undefined,
          );
        }
        if (row && !manualRefresh) {
          // Une ligne en direct ou à venir porte déjà tout ce que la fiche affiche
          // (événements, cotes, marchés). Seul un match TERMINÉ perd sa chronologie
          // dans la projection d'affichage : elle est relue, une seule ligne.
          if (row.status === "finished" && !isMatchHeavyFresh(matchId)) {
            row = (await loadMatchHeavyRow(matchId)) ?? row;
          }
          row = hydrateLiveMatchRow(row, now);
        } else {
          await ensureMatchStoreHydrated(manualRefresh);
          const [dbRow] = await db
            .select(fullHydrationColumns)
            .from(matches)
            .where(eq(matches.id, matchId))
            .limit(1);
          const candidate = dbRow ?? row;
          row = candidate ? hydrateLiveMatchRow(candidate, now) : null;
        }

        if (!row) return null;

        // Récupération ciblée seulement si le flux local est périmé. On garde le
        // verrou de sécurité si la base échoue ou ne contient pas d'état plus récent.
        if (!manualRefresh && isRealMatchFeedStale(row, now) &&
            now - (staleMatchReads.get(matchId) ?? 0) >= STALE_MATCH_READ_INTERVAL_MS) {
          staleMatchReads.set(matchId, now);
          if (staleMatchReads.size > MATCH_DETAIL_CACHE_MAX) {
            const oldest = staleMatchReads.keys().next().value;
            if (oldest != null) staleMatchReads.delete(oldest);
          }
          try {
            const [dbRow] = await db.select(fullHydrationColumns).from(matches).where(eq(matches.id, matchId)).limit(1);
            const current = getCachedMatchById(matchId) ?? row;
            if (dbRow && hasNewerFeedSync(dbRow, current, Date.now())) {
              upsertCachedMatches([dbRow]);
              row = hydrateLiveMatchRow(dbRow, now);
            } else {
              row = hydrateLiveMatchRow(current, now);
            }
          } catch {
            // Ne pas réouvrir sur une information non vérifiée.
          }
        }

        const initialSignature = detailStateSignature(row, now);
        const cached = manualRefresh ? undefined : matchDetailCache.get(matchId);
        const cacheTtlMs = row.status === "finished" ? 300_000 : 90_000;
        if (
          cached &&
          cached.signature === initialSignature &&
          now - cached.at < cacheTtlMs
        ) {
          matchDetailCache.delete(matchId);
          matchDetailCache.set(matchId, { ...cached, at: now });
          return {
            match: cached.match,
            serverTime: new Date(now).toISOString(),
            catchingUp: isRealFeedSyncInFlight(),
            oddsDebug: cached.oddsDebug,
          };
        }

        // Fiche match : on garantit les lignes complètes du book (échelle des totaux,
        // handicaps, totaux par équipe) avant de sérialiser, pour que la première vue soit
        // déjà alignée sur le bookmaker. Budget court : la requête continue en arrière-plan
        // (waitUntil) et remplit le cache pour les vues suivantes.
        await ensureGameLinesForMatch(row.homeTeam, row.awayTeam, 2_000, row).catch(
          () => undefined,
        );

        const match = serializePublicMatch(row, now);
        const debug = oddsProviderDebug(row);
        matchDetailCache.delete(matchId);
        matchDetailCache.set(matchId, {
          signature: detailStateSignature(row, now),
          match,
          oddsDebug: debug,
          at: now,
        });
        if (matchDetailCache.size > MATCH_DETAIL_CACHE_MAX) {
          const oldest = matchDetailCache.keys().next().value;
          if (oldest != null) matchDetailCache.delete(oldest);
        }
        return {
          match,
          serverTime: new Date(now).toISOString(),
          catchingUp: isRealFeedSyncInFlight(),
          oddsDebug: debug,
        };
      }
    );

    if (!result) {
      return NextResponse.json({ error: "Match introuvable" }, { status: 404 });
    }

    if (result.catchingUp) {
      return NextResponse.json(
        {
          match: result.match,
          serverTime: result.serverTime,
          oddsDebug: result.oddsDebug,
        },
        {
          status: 200,
          headers: {
            "Cache-Control": "no-store, max-age=0",
            "CDN-Cache-Control": "no-store",
            "Vercel-CDN-Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        }
      );
    }

    const policy =
      result.match.status === "finished"
        ? SINGLE_MATCH_FINISHED_POLICY
        : SINGLE_MATCH_ACTIVE_POLICY;

    return publicJsonWithEdgeCache(
      req,
      {
        match: result.match,
        serverTime: result.serverTime,
        oddsDebug: result.oddsDebug,
      },
      undefined,
      policy
    );
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/matches/[id]");
  }
}
