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
import { serializePublicMatch } from "@/lib/match-serializer";
import { ensureMlLoaded } from "@/lib/ml-engine";
import { isRealFeedSyncInFlight } from "@/lib/real-sports-feed";
import {
  computeWeakEtag,
  EDGE_CACHE_TAGS,
  getMatchesPayloadCache,
  hasUnexpectedSearchParams,
  isManualRefreshRequest,
  publicJsonWithEdgeCache,
  rejectUnexpectedQueryParams,
  runSingleflight,
  setMatchesPayloadCache,
} from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { sweepAdminAlertsThrottled } from "@/lib/admin-push";
import { waitUntil } from "@vercel/functions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MATCHES_EDGE_POLICY = {
  maxAge: 2,
  sMaxAge: 10,
  staleWhileRevalidate: 10,
  tags: [EDGE_CACHE_TAGS.matches],
} as const;

export async function GET(req: NextRequest) {
  // Cotes live réelles du bookmaker : rafraîchies au plus toutes les 12 s, jamais bloquantes
  // (le modèle interne prend le relais en cas d'indisponibilité du flux).
  // Non bloquant : la réponse part sans attendre le provider, le rafraîchissement
  // continue en arrière-plan (aligné sur GET /api/matches/[id] qui fait déjà `void`).
  void refreshOddsProvider().catch(() => undefined);
  enterDbEgressRoute("GET /api/matches");
  // Filet de sécurité : si la passerelle SMS ne donne plus signe de vie, les
  // alertes admin partent quand même grâce au trafic joueur (throttlé 2 min).
  waitUntil(sweepAdminAlertsThrottled().catch(() => {}));
  try {
    if (hasUnexpectedSearchParams(req.nextUrl.searchParams)) {
      return rejectUnexpectedQueryParams();
    }
    const manualRefresh = isManualRefreshRequest(req);

    // Cache hit chaud : ne réveille ni le moteur, ni la réconciliation SQL.
    if (!manualRefresh) {
      const freshCached = getMatchesPayloadCache();
      if (freshCached) {
        return publicJsonWithEdgeCache(
          req,
          null,
          freshCached,
          MATCHES_EDGE_POLICY,
        );
      }
    }

    const { entry: stored, catchingUp } = await runSingleflight(
      manualRefresh ? "api:matches:refresh" : "api:matches",
      async () => {
        await ensureSeeded();
        await ensureMlLoaded();
        await syncLiveMatchesThrottled(false, { manualRefresh });

        const feedInFlight = isRealFeedSyncInFlight();
        if (!manualRefresh && !feedInFlight) {
          const freshCached = getMatchesPayloadCache();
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
        const withMarkets = rows.map((rawRow) =>
          serializePublicMatch(hydrateLiveMatchRow(rawRow, now), now),
        );

        const payload = {
          matches: withMarkets,
          serverTime: new Date(now).toISOString(),
        };
        if (feedInFlight) {
          const json = JSON.stringify(payload);
          return {
            entry: { json, etag: computeWeakEtag(json), at: Date.now() },
            catchingUp: true,
          };
        }
        return { entry: setMatchesPayloadCache(payload), catchingUp: false };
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

    return publicJsonWithEdgeCache(req, null, stored, MATCHES_EDGE_POLICY);
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/matches");
  }
}
