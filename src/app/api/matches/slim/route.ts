import { isPubliclyOfferedMatch } from "@/lib/real-leagues";
import { refreshOddsProvider } from "@/lib/odds-1xbet";
import { isPostponedMatch } from "@/lib/match-visibility";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { NextRequest, NextResponse } from "next/server";
import { hydrateLiveMatchRow } from "@/db/engine";
import { ensureSeeded } from "@/db/seed";
import {
  ensureMatchStoreHydrated,
  getCachedAllMatchesForFeed,
} from "@/lib/active-state-cache";
import { formatServerErrorResponse } from "@/lib/db-error";
import { serializeSlimPublicMatch } from "@/lib/match-serializer";
import { ensureMlLoaded } from "@/lib/ml-engine";
import { isRealFeedSyncInFlight } from "@/lib/real-sports-feed";
import {
  computeWeakEtag,
  EDGE_CACHE_TAGS,
  getMatchesSlimPayloadCache,
  hasUnexpectedSearchParams,
  isManualRefreshRequest,
  publicJsonWithEdgeCache,
  rejectUnexpectedQueryParams,
  runSingleflight,
  setMatchesSlimPayloadCache,
} from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { recordVisitorActivity } from "@/lib/visitor-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MATCHES_SLIM_EDGE_POLICY = {
  maxAge: 2,
  sMaxAge: 10,
  staleWhileRevalidate: 10,
  tags: [EDGE_CACHE_TAGS.matches],
} as const;

export async function GET(req: NextRequest) {
  // Cotes live réelles du bookmaker : rafraîchies au plus toutes les 12 s, jamais bloquantes
  // (le modèle interne prend le relais en cas d'indisponibilité du flux).
  // Non bloquant : la réponse part sans attendre le provider (voir GET /api/matches).
  void refreshOddsProvider().catch(() => undefined);
  enterDbEgressRoute("GET /api/matches/slim");
  try {
    if (hasUnexpectedSearchParams(req.nextUrl.searchParams)) {
      return rejectUnexpectedQueryParams();
    }
    recordVisitorActivity();
    const manualRefresh = isManualRefreshRequest(req);

    // Cache hit chaud : ne réveille ni le moteur, ni la réconciliation SQL.
    if (!manualRefresh) {
      const freshCached = getMatchesSlimPayloadCache();
      if (freshCached) {
        return publicJsonWithEdgeCache(
          req,
          null,
          freshCached,
          MATCHES_SLIM_EDGE_POLICY,
        );
      }
    }

    const { entry: stored, catchingUp } = await runSingleflight(
      manualRefresh ? "api:matches:slim:refresh" : "api:matches:slim",
      async () => {
        await ensureSeeded();
        await ensureMlLoaded();
        await syncLiveMatchesThrottled(false, { manualRefresh });

        const feedInFlight = isRealFeedSyncInFlight();
        if (!manualRefresh && !feedInFlight) {
          const freshCached = getMatchesSlimPayloadCache();
          if (freshCached) {
            return { entry: freshCached, catchingUp: false };
          }
        }

        await ensureMatchStoreHydrated(manualRefresh);
        const now = Date.now();
        // Un match reporté n'est jamais proposé sur le site / l'app.
        const rows = getCachedAllMatchesForFeed()
          .filter(isPubliclyOfferedMatch)
          .filter((row) => !isPostponedMatch(row));
        const slimMatches = rows.map((rawRow) =>
          serializeSlimPublicMatch(hydrateLiveMatchRow(rawRow, now), now),
        );

        const payload = {
          matches: slimMatches,
          serverTime: new Date(now).toISOString(),
        };
        if (feedInFlight) {
          const json = JSON.stringify(payload);
          return {
            entry: { json, etag: computeWeakEtag(json), at: Date.now() },
            catchingUp: true,
          };
        }
        return {
          entry: setMatchesSlimPayloadCache(payload),
          catchingUp: false,
        };
      },
    );

    if (catchingUp) {
      return new NextResponse(stored.json, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          ETag: stored.etag,
          "Cache-Control": "no-store, max-age=0",
          "CDN-Cache-Control": "no-store",
          "Vercel-CDN-Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    return publicJsonWithEdgeCache(req, null, stored, MATCHES_SLIM_EDGE_POLICY);
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/matches/slim");
  }
}
