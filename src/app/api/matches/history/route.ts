import { isPubliclyOfferedMatch } from "@/lib/real-leagues";
import { enterDbEgressRoute } from "@/lib/db-egress-meter";
import { NextRequest } from "next/server";
import { and, desc, eq, getTableColumns, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { hydrateLiveMatchRow } from "@/db/engine";
import { matches, type MatchRow } from "@/db/schema";
import {
  extractMatchTimelineStats,
  hasVerifiedGoalTimeline,
  oddsFor,
} from "@/db/fixtures";
import { ensureSeeded } from "@/db/seed";
import {
  ensureMatchStoreHydrated,
  getCachedMatchById,
} from "@/lib/active-state-cache";
import { formatServerErrorResponse } from "@/lib/db-error";
import { isMatchHeavyFresh, loadMatchHeavyRow } from "@/lib/match-heavy-cache";
import { computeMatchTelemetry } from "@/lib/live-telemetry";
import {
  buildServerClockAnchor,
  normalizeRealLiveMinuteLabel,
} from "@/lib/live-clock";
import { reconcileRedCardCounts, sanitizeMatchEvents } from "@/lib/match-events";
import { ensureMlLoaded } from "@/lib/ml-engine";
import {
  EDGE_CACHE_TAGS,
  getHistoryBaseCache,
  hasUnexpectedSearchParams,
  isManualRefreshRequest,
  publicJsonWithEdgeCache,
  rejectUnexpectedQueryParams,
  runSingleflight,
  setHistoryBaseCache,
} from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { teamLogo } from "@/lib/team-logos";
import type { ClientMatchHistoryItem } from "@/lib/api";

export const dynamic = "force-dynamic";

const HISTORY_EDGE_POLICY = {
  maxAge: 2,
  sMaxAge: 30,
  staleWhileRevalidate: 60,
  tags: [EDGE_CACHE_TAGS.history],
} as const;

// Projection SQL légère : omet les colonnes JSONB volumineuses ou strictement serveur
// (`markets` ~20 Ko/match, `scripted_events`, `tick_history`) lors du chargement de l'historique.
const {
  markets: _omitMarkets,
  scriptedEvents: _omitScriptedEvents,
  tickHistory: _omitTickHistory,
  ...historyMatchColumns
} = getTableColumns(matches);
void _omitMarkets;
void _omitScriptedEvents;
void _omitTickHistory;
const historyVirtualMatchColumns = {
  ...historyMatchColumns,
  realStats: sql<MatchRow["realStats"]>`NULL::jsonb`,
};

function toIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  if (typeof v === "string") return v;
  return v.toISOString();
}

function mapHistoryItem(rawMatch: MatchRow): ClientMatchHistoryItem {
  const cleanEvents = sanitizeMatchEvents(
    rawMatch.events,
    rawMatch.homeScore,
    rawMatch.awayScore
  );
  const { redHome: cleanRedHome, redAway: cleanRedAway } = reconcileRedCardCounts(
    rawMatch.events,
    cleanEvents,
    rawMatch.redHome,
    rawMatch.redAway
  );
  const m: MatchRow = {
    ...rawMatch,
    events: cleanEvents,
    redHome: cleanRedHome,
    redAway: cleanRedAway,
  };
  const isReal = m.source === "manual";
  const hasScore = m.homeScore != null && m.awayScore != null;
  const h = m.homeScore ?? 0;
  const a = m.awayScore ?? 0;

  // Sur un match réel, la mi-temps est affichée dès que le score MT officiel (`htHomeScore`/`htAwayScore`)
  // ou la chronologie complète des buts est connue (jamais d'estimation pseudo-aléatoire).
  const hasExplicitHt =
    isReal && m.htHomeScore != null && m.htAwayScore != null;
  const canComputeHt =
    hasScore &&
    (!isReal ||
      hasExplicitHt ||
      hasVerifiedGoalTimeline(h, a, m.events, m.htHomeScore, m.htAwayScore));

  const timelineStats =
    canComputeHt && !hasExplicitHt
      ? extractMatchTimelineStats(h, a, m.events, m.id)
      : null;

  const htHome = hasExplicitHt ? m.htHomeScore! : (timelineStats?.htHome ?? null);
  const htAway = hasExplicitHt ? m.htAwayScore! : (timelineStats?.htAway ?? null);

  const winnerCode: "V1" | "X" | "V2" | null = !hasScore
    ? null
    : h > a
      ? "V1"
      : h === a
        ? "X"
        : "V2";

  const htWinnerCode: "V1" | "X" | "V2" | null =
    htHome == null || htAway == null
      ? null
      : htHome > htAway
        ? "V1"
        : htHome === htAway
          ? "X"
          : "V2";

  const telemetry =
    !isReal && (m.status === "finished" || m.status === "live")
      ? computeMatchTelemetry(m)
      : undefined;

  // Cotes « joueur » de l'historique : ouverture figée au coup d'envoi et clôture
  // au dernier prix marché ouvert. Jamais les cotes live finales (bornes 1,01 / 100).
  const plausibleOdds = (v: number | null | undefined): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 1.05 && v <= 50
      ? Math.round(v * 100) / 100
      : null;
  // Repli pour les lignes terminées avant l'archivage : cote pré-match du modèle
  // (déterministe pour le virtuel) ou cote pré-match stockée pour le réel.
  const preMatchFallback = isReal
    ? {
        home: plausibleOdds(m.oddsHome),
        draw: plausibleOdds(m.oddsDraw),
        away: plausibleOdds(m.oddsAway),
      }
    : (() => {
        const p = oddsFor(m.homeTeam, m.awayTeam, {
          homeForm: m.homeForm ?? 1,
          awayForm: m.awayForm ?? 1,
          regime: m.regime ?? null,
          league: m.league ?? null,
        });
        return {
          home: plausibleOdds(p.oddsHome),
          draw: plausibleOdds(p.oddsDraw),
          away: plausibleOdds(p.oddsAway),
        };
      })();
  const openOddsHome = plausibleOdds(m.openOddsHome) ?? preMatchFallback.home;
  const openOddsDraw = plausibleOdds(m.openOddsDraw) ?? preMatchFallback.draw;
  const openOddsAway = plausibleOdds(m.openOddsAway) ?? preMatchFallback.away;
  const closeOddsHome = plausibleOdds(m.closeOddsHome) ?? preMatchFallback.home;
  const closeOddsDraw = plausibleOdds(m.closeOddsDraw) ?? preMatchFallback.draw;
  const closeOddsAway = plausibleOdds(m.closeOddsAway) ?? preMatchFallback.away;

  return {
    id: m.id,
    sport: m.sport,
    league: m.league,
    source: isReal ? "manual" : "virtual",
    homeTeam: m.homeTeam,
    awayTeam: m.awayTeam,
    homeLogo: teamLogo(m.homeTeam, m.homeLogo),
    awayLogo: teamLogo(m.awayTeam, m.awayLogo),
    homeScore: m.homeScore,
    awayScore: m.awayScore,
    htHome,
    htAway,
    status: m.status === "live" || m.status === "finished" ? m.status : "upcoming",
    minute:
      isReal && m.status === "live"
        ? normalizeRealLiveMinuteLabel(m)
        : m.minute,
    startsAt: toIso(m.startsAt) ?? new Date().toISOString(),
    finishedAt: toIso(m.finishedAt),
    oddsHome: m.oddsHome,
    oddsDraw: m.oddsDraw,
    oddsAway: m.oddsAway,
    openOddsHome,
    openOddsDraw,
    openOddsAway,
    closeOddsHome,
    closeOddsDraw,
    closeOddsAway,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? [],
    telemetry,
    realStats: isReal ? (m.realStats ?? null) : null,
    clockAnchor: m.status === "live" ? buildServerClockAnchor(m) : null,
    winnerCode,
    htWinnerCode,
    totalGoals: hasScore ? h + a : null,
    btts: hasScore ? h > 0 && a > 0 : null,
  };
}

// Fenêtre de l'historique public : seules les journées « hier » et « avant-hier »
// sont servies (heure d'Afrique de l'Ouest, UTC+1 sans heure d'été) — cela limite
// la charge en base. Les fiches résultats plus anciennes restent accessibles par
// leur identifiant via le repli dédié du endpoint `matchId`.
const WAT_UTC_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;

function historyWindowBounds(now = Date.now()): { start: Date; end: Date } {
  const startOfTodayWat =
    Math.floor((now + WAT_UTC_OFFSET_MS) / DAY_MS) * DAY_MS - WAT_UTC_OFFSET_MS;
  return {
    start: new Date(startOfTodayWat - 2 * DAY_MS),
    end: new Date(startOfTodayWat),
  };
}

async function getOrBuildBaseHistory(manualRefresh = false): Promise<{
  payload: ReturnType<typeof setHistoryBaseCache>;
  items: ClientMatchHistoryItem[];
  serverTime: string;
}> {
  if (!manualRefresh) {
    const hit = getHistoryBaseCache<ClientMatchHistoryItem>();
    if (hit) return hit;
  }

  return runSingleflight(
    manualRefresh ? "api:matches:history:base:refresh" : "api:matches:history:base",
    async () => {
      if (!manualRefresh) {
        const doubleCheck = getHistoryBaseCache<ClientMatchHistoryItem>();
        if (doubleCheck) return doubleCheck;
      }

      await ensureSeeded();
      await ensureMlLoaded();
      await syncLiveMatchesThrottled(false, { manualRefresh });

    // Historique toujours lu depuis la base principale Prisma Postgres.
    // L'ancien trajet Hyperdrive/Neon est désactivé pour éviter toute lecture stale.
    const { start: historyStart, end: historyEnd } = historyWindowBounds();
    const withinHistoryWindow = sql`COALESCE(${matches.finishedAt}, ${matches.startsAt}) >= ${historyStart} AND COALESCE(${matches.finishedAt}, ${matches.startsAt}) < ${historyEnd}`;
    const [manualFinished, virtualFinished] = await Promise.all([
      db
        .select(historyMatchColumns)
        .from(matches)
        .where(
          and(
            eq(matches.status, "finished"),
            eq(matches.source, "manual"),
            withinHistoryWindow,
          ),
        )
        .orderBy(desc(matches.finishedAt), desc(matches.id))
        .limit(120),
      db
        .select(historyVirtualMatchColumns)
        .from(matches)
        .where(
          and(
            eq(matches.status, "finished"),
            ne(matches.source, "manual"),
            withinHistoryWindow,
          ),
        )
        .orderBy(desc(matches.finishedAt), desc(matches.id))
        .limit(120),
    ]);

    const sortedFinished = [...manualFinished, ...virtualFinished]
      .map((r) => ({ ...r, markets: null, scriptedEvents: null, tickHistory: [] }) as MatchRow)
      .sort((a, b) => {
        const ta = a.finishedAt ? a.finishedAt.getTime() : a.startsAt.getTime();
        const tb = b.finishedAt ? b.finishedAt.getTime() : b.startsAt.getTime();
        return tb - ta || b.id - a.id;
      });

    const mapped = sortedFinished.filter(isPubliclyOfferedMatch).map(mapHistoryItem);
    const serverTime = new Date().toISOString();
    const payload = setHistoryBaseCache(mapped, serverTime);
    return { payload, items: mapped, serverTime };
  });
}

export async function GET(req: NextRequest) {
  enterDbEgressRoute("GET /api/matches/history");
  try {
    const params = req.nextUrl.searchParams;
    if (hasUnexpectedSearchParams(params, ["matchId"])) {
      return rejectUnexpectedQueryParams("Seul le paramètre numérique matchId est autorisé");
    }
    const manualRefresh = isManualRefreshRequest(req);

    const matchIdParam = params.get("matchId");
    let parsedId = NaN;
    if (matchIdParam !== null) {
      if (!/^[1-9]\d{0,9}$/.test(matchIdParam)) {
        return rejectUnexpectedQueryParams("Paramètre matchId numérique invalide");
      }
      parsedId = Number(matchIdParam);
      if (!Number.isInteger(parsedId) || parsedId <= 0 || parsedId > 2_147_483_647) {
        return rejectUnexpectedQueryParams("Paramètre matchId hors plage");
      }
    }
    const hasValidFocusId = Number.isInteger(parsedId) && parsedId > 0;

    const base = await getOrBuildBaseHistory(manualRefresh);

    // Cas majoritaire (99 %+) : `/api/matches/history` sans `matchId` -> sert directement le tampon pré-sérialisé
    if (!hasValidFocusId) {
      return publicJsonWithEdgeCache(req, null, base.payload, HISTORY_EDGE_POLICY);
    }

    let focusedMatch: ClientMatchHistoryItem | null =
      base.items.find((m) => m.id === parsedId) ?? null;

    if (!focusedMatch) {
      await ensureMatchStoreHydrated(manualRefresh);
      const now = Date.now();
      let ramMatch = getCachedMatchById(parsedId);
      if (ramMatch && !manualRefresh && ramMatch.status === "finished" && !isMatchHeavyFresh(parsedId)) {
        // Le store mémoire est allégé : la chronologie complète (buts, cartons)
        // d'un match terminé est relue à la demande, une seule ligne.
        ramMatch = (await loadMatchHeavyRow(parsedId)) ?? ramMatch;
      }
      if (ramMatch && !manualRefresh) {
        focusedMatch = mapHistoryItem(hydrateLiveMatchRow(ramMatch, now));
      } else {
        const [raw] = await db
          .select(historyMatchColumns)
          .from(matches)
          .where(eq(matches.id, parsedId))
          .limit(1);
        if (raw) {
          focusedMatch = mapHistoryItem(
            hydrateLiveMatchRow(
              {
                ...raw,
                markets: null,
                scriptedEvents: null,
                tickHistory: [],
              } as MatchRow,
              now
            )
          );
        } else if (ramMatch) {
          focusedMatch = mapHistoryItem(hydrateLiveMatchRow(ramMatch, now));
        }
      }
    }

    return publicJsonWithEdgeCache(
      req,
      { matches: base.items, focusedMatch, serverTime: base.serverTime },
      undefined,
      HISTORY_EDGE_POLICY
    );
  } catch (err) {
    return formatServerErrorResponse(err, "GET /api/matches/history");
  }
}
