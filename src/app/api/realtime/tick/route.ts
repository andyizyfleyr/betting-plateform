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
import { verifyPartyBearerHeader } from "@/lib/partykit";
import {
  markLiveSnapshotPublished,
  setMatchesSlimPayloadCache,
} from "@/lib/response-cache";
import { syncLiveMatchesThrottled } from "@/lib/sync-throttle";
import { recordVisitorActivity } from "@/lib/visitor-activity";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Dernier snapshot slim servi par cette instance (cache mémoire isolat) pour
 * répondre en différentiel quand PartyKit fournit le jeton de base exact.
 */
const tickState: {
  token: string | null;
  seq: number;
  byId: Map<number, string>;
  order: number[];
  orderJson: string;
} = {
  token: null,
  seq: 0,
  byId: new Map(),
  order: [],
  orderJson: "[]",
};

const LIVE_TICK_MS = 4_000;
const KICKOFF_SOON_MS = 4_000;
const IDLE_TICK_MS = 10_000;

function computeNextTickMs(rows: ReturnType<typeof getCachedAllMatchesForFeed>, now: number): number {
  let nextKickoff = Infinity;
  let hasLiveOrSoon = false;
  for (const row of rows) {
    if (row.status === "live") {
      hasLiveOrSoon = true;
      break;
    }
    if (row.status === "upcoming") {
      const start = row.startsAt.getTime();
      if (start <= now + 30_000) {
        hasLiveOrSoon = true;
        if (start >= now) nextKickoff = Math.min(nextKickoff, start);
      }
    }
  }
  if (!hasLiveOrSoon) return IDLE_TICK_MS;
  if (nextKickoff !== Infinity) {
    return Math.max(1_500, Math.min(LIVE_TICK_MS, nextKickoff - now + 300));
  }
  return LIVE_TICK_MS;
}

/**
 * POST /api/realtime/tick - Appelé par `onAlarm()` du salon PartyKit `live-matches`
 * uniquement lorsqu'au moins 1 client WebSocket est connecté.
 * Auth vérifiée avant tout travail ; réponse différentielle si le jeton de base
 * correspond au dernier snapshot de l'isolat, sinon snapshot complet.
 */
export async function POST(req: NextRequest) {
  enterDbEgressRoute("POST /api/realtime/tick");
  try {
    if (!verifyPartyBearerHeader(req.headers.get("authorization"))) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    let clientToken: string | null = null;
    try {
      const body = (await req.json()) as { token?: unknown };
      if (typeof body?.token === "string" && body.token.length > 0) {
        clientToken = body.token;
      }
    } catch {
      /* corps optionnel */
    }

    // Le tick lui-même pousse le snapshot via la réponse PartyKit : on marque
    // immédiatement la publication pour que le sync interne ne double-pousse pas.
    markLiveSnapshotPublished(Date.now());
    // Rafraîchissement bookmaker après authentification, jamais bloquant.
    void refreshOddsProvider().catch(() => undefined);
    recordVisitorActivity();
    await ensureSeeded();
    await ensureMlLoaded();
    await syncLiveMatchesThrottled();
    await ensureMatchStoreHydrated();

    const now = Date.now();
    const rows = getCachedAllMatchesForFeed()
      .filter(isPubliclyOfferedMatch)
      .filter((row) => !isPostponedMatch(row));
    const slimMatches = rows.map((r) =>
      serializeSlimPublicMatch(hydrateLiveMatchRow(r, now), now),
    );
    const serverTime = new Date(now).toISOString();
    const payload = { matches: slimMatches, serverTime };
    setMatchesSlimPayloadCache(payload, false);
    markLiveSnapshotPublished(now);

    const nextById = new Map<number, string>();
    for (const match of slimMatches) {
      nextById.set(match.id, JSON.stringify(match));
    }
    const order = slimMatches.map((m) => m.id);
    const orderJson = JSON.stringify(order);
    const canDelta =
      clientToken != null &&
      tickState.token != null &&
      clientToken === tickState.token &&
      tickState.orderJson === orderJson;

    let responseBody: Record<string, unknown>;
    if (canDelta) {
      const changed: unknown[] = [];
      for (const match of slimMatches) {
        if (tickState.byId.get(match.id) !== nextById.get(match.id)) {
          changed.push(match);
        }
      }
      const seq = ++tickState.seq;
      const token = `${now.toString(36)}-${seq.toString(36)}`;
      responseBody = {
        ok: true,
        delta: true,
        token,
        matches: changed,
        order,
        serverTime,
        nextTickMs: computeNextTickMs(rows, now),
      };
      tickState.token = token;
    } else {
      const seq = ++tickState.seq;
      const token = `${now.toString(36)}-${seq.toString(36)}`;
      responseBody = {
        ok: true,
        delta: false,
        token,
        matches: slimMatches,
        serverTime,
        nextTickMs: computeNextTickMs(rows, now),
      };
      tickState.token = token;
    }
    tickState.byId = nextById;
    tickState.order = order;
    tickState.orderJson = orderJson;

    return NextResponse.json(responseBody);
  } catch (err) {
    return formatServerErrorResponse(err, "POST /api/realtime/tick");
  }
}
