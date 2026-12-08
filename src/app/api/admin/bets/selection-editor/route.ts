import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { appUser, bets, comboBets, matches, type ComboLeg, type MatchRow } from "@/db/schema";
import { clearAuthCookie, getAuthUserId } from "@/lib/session";
import { preMatchSelectionCatalogue } from "@/lib/bet-selection-edit";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
  Vary: "Cookie",
} as const;

async function requireAdmin(req: NextRequest): Promise<number | NextResponse> {
  await ensureSeeded();
  const uid = await getAuthUserId(req);
  if (!uid) {
    const res = NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    clearAuthCookie(res);
    return res;
  }
  const [user] = await db.select({ role: appUser.role }).from(appUser).where(eq(appUser.id, uid));
  if (!user || (user.role ?? "user") !== "admin") {
    return NextResponse.json({ error: "Accès réservé à l'administrateur" }, { status: 403 });
  }
  return uid;
}

function matchSummary(m: MatchRow) {
  return {
    id: m.id,
    sport: m.sport,
    league: m.league,
    homeTeam: m.homeTeam,
    awayTeam: m.awayTeam,
    homeScore: m.homeScore ?? null,
    awayScore: m.awayScore ?? null,
    status: m.status,
    minute: m.minute ?? null,
    startsAt: m.startsAt,
    source: m.source,
  };
}

/**
 * GET /api/admin/bets/selection-editor?kind=sport|combo&id=123[&legIndex=0]
 *
 * Contexte complet de modification d'une sélection :
 * - le ticket (mise, cote d'origine conservée, statut) ;
 * - pour un combiné, la liste de ses sélections avec leur éditableté ;
 * - le catalogue pré-match du match concerné : TOUS les marchés et leurs cotes
 *   d'avant match, même si le match est déjà terminé.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await requireAdmin(req);
    if (typeof auth !== "number") return auth;

    const sp = req.nextUrl.searchParams;
    const kind = sp.get("kind") ?? "";
    const id = Number(sp.get("id"));
    const legIndexRaw = sp.get("legIndex");
    const legIndex = legIndexRaw == null ? null : Number(legIndexRaw);

    if (!Number.isSafeInteger(id) || id <= 0 || !["sport", "combo"].includes(kind)) {
      return NextResponse.json({ error: "Pari invalide" }, { status: 400, headers: NO_STORE });
    }
    if (legIndex != null && (!Number.isSafeInteger(legIndex) || legIndex < 0)) {
      return NextResponse.json({ error: "Sélection invalide" }, { status: 400, headers: NO_STORE });
    }

    const matchById = new Map<number, MatchRow>();
    const getMatch = async (matchId: number | null | undefined) => {
      if (!matchId) return null;
      const hit = matchById.get(matchId);
      if (hit) return hit;
      const [m] = await db.select().from(matches).where(eq(matches.id, matchId));
      if (m) matchById.set(m.id, m);
      return m ?? null;
    };

    if (kind === "sport") {
      if (legIndex != null) {
        return NextResponse.json({ error: "Paramètre legIndex inattendu" }, { status: 400, headers: NO_STORE });
      }
      const [bet] = await db.select().from(bets).where(eq(bets.id, id));
      if (!bet) return NextResponse.json({ error: "Pari introuvable" }, { status: 404, headers: NO_STORE });
      if (bet.status === "cashed") {
        return NextResponse.json(
          { error: "Pari vendu (cash out) : la modification de sélection est impossible" },
          { status: 409, headers: NO_STORE },
        );
      }
      const match = await getMatch(bet.matchId);
      if (!match) return NextResponse.json({ error: "Match introuvable" }, { status: 404, headers: NO_STORE });
      if (match.source !== "manual") {
        return NextResponse.json(
          { error: "Matchs réels uniquement : ce pari porte sur un match virtuel" },
          { status: 409, headers: NO_STORE },
        );
      }

      const [user] = await db.select({ name: appUser.name }).from(appUser).where(eq(appUser.id, bet.userId));
      return NextResponse.json(
        {
          bet: {
            id: bet.id,
            kind: "sport",
            userId: bet.userId,
            userName: user?.name ?? `Joueur #${bet.userId}`,
            status: bet.status,
            stake: bet.stake,
            odds: bet.odds,
            potentialWin: bet.potentialWin,
            placedAt: bet.placedAt,
          },
          current: {
            legIndex: null,
            market: bet.market,
            selection: bet.selection,
            selectionLabel: bet.selectionLabel,
            odds: bet.odds,
          },
          match: matchSummary(match),
          groups: preMatchSelectionCatalogue(match),
        },
        { headers: NO_STORE },
      );
    }

    // kind === "combo"
    const [cb] = await db.select().from(comboBets).where(eq(comboBets.id, id));
    if (!cb) return NextResponse.json({ error: "Combiné introuvable" }, { status: 404, headers: NO_STORE });

    const legs = (cb.legs ?? []) as ComboLeg[];
    if (legIndex != null && legIndex >= legs.length) {
      return NextResponse.json({ error: "Sélection introuvable dans ce combiné" }, { status: 404, headers: NO_STORE });
    }

    const legMatches = new Map<number, MatchRow | null>();
    for (const l of legs) {
      if (l.kind === "sport" && l.matchId && !legMatches.has(l.matchId)) {
        legMatches.set(l.matchId, await getMatch(l.matchId));
      }
    }

    const legSummaries = await Promise.all(
      legs.map(async (l, i) => {
        const m = l.kind === "sport" && l.matchId ? legMatches.get(l.matchId) ?? null : null;
        let editable = true;
        let reason: string | undefined;
        if (cb.status === "cashed") {
          editable = false;
          reason = "Combiné vendu (cash out)";
        } else if (l.kind !== "sport") {
          editable = false;
          reason = "Pronostic : hors périmètre (matchs réels uniquement)";
        } else if (!m) {
          editable = false;
          reason = "Match introuvable";
        } else if (m.source !== "manual") {
          editable = false;
          reason = "Match virtuel : hors périmètre";
        }
        return {
          legIndex: i,
          kind: l.kind,
          title: l.title,
          homeTeam: l.homeTeam ?? m?.homeTeam ?? null,
          awayTeam: l.awayTeam ?? m?.awayTeam ?? null,
          homeScore: m?.homeScore ?? null,
          awayScore: m?.awayScore ?? null,
          market: l.market,
          selection: l.selection,
          selectionLabel: l.selectionLabel,
          odds: l.odds,
          status: l.status,
          matchId: l.matchId ?? null,
          matchStatus: m?.status ?? null,
          editable,
          reason,
        };
      }),
    );

    const [user] = await db.select({ name: appUser.name }).from(appUser).where(eq(appUser.id, cb.userId));
    const base = {
      bet: {
        id: cb.id,
        kind: "combo",
        userId: cb.userId,
        userName: user?.name ?? `Joueur #${cb.userId}`,
        status: cb.status,
        stake: cb.stake,
        odds: cb.totalOdds,
        potentialWin: cb.potentialWin,
        placedAt: cb.placedAt,
      },
      legs: legSummaries,
    };

    if (legIndex == null) {
      return NextResponse.json(base, { headers: NO_STORE });
    }

    const leg = legs[legIndex];
    const target = legSummaries[legIndex];
    if (!target.editable) {
      return NextResponse.json({ error: target.reason ?? "Sélection non modifiable" }, { status: 409, headers: NO_STORE });
    }
    const match = leg.matchId ? legMatches.get(leg.matchId) ?? null : null;
    if (!match) return NextResponse.json({ error: "Match introuvable" }, { status: 404, headers: NO_STORE });

    return NextResponse.json(
      {
        ...base,
        current: {
          legIndex,
          market: leg.market,
          selection: leg.selection,
          selectionLabel: leg.selectionLabel,
          odds: leg.odds,
        },
        match: matchSummary(match),
        groups: preMatchSelectionCatalogue(match),
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Erreur serveur" },
      { status: 500, headers: NO_STORE },
    );
  }
}
