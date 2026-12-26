import { isPubliclyOfferedMatch } from "@/lib/real-leagues";
import { refreshOddsProvider } from "@/lib/odds-1xbet";
import { randomInt } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, ensureHealthyDbConnection } from "@/db";
import { hydrateLiveMatchRow } from "@/db/engine";
import {
  matches,
  predictionQuestions,
  savedCoupons,
  type MatchRow,
  type PredictionQuestionRow,
  type SavedCouponLegRecord,
  type StoredCouponLeg,
} from "@/db/schema";
import {
  MAX_COMBO_LEGS,
  sortSlipSelectionsChronologically,
} from "@/lib/combo-math";
import { classifyServerError } from "@/lib/db-error";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  marketLabelFor,
  marketOddsFor,
  realMatchOddsFor,
} from "@/lib/markets";

export const dynamic = "force-dynamic";

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
let tableReady = false;

async function ensureSavedCouponsTable(): Promise<void> {
  if (tableReady) return;
  await ensureHealthyDbConnection();
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "saved_coupons" (
      "code" text PRIMARY KEY NOT NULL,
      "legs" jsonb NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL
    );
  `);
  tableReady = true;
}

function generateShortCode(): string {
  // 5 caractères, au moins une lettre et un chiffre, tirés sans biais.
  let code: string;
  do {
    code = Array.from({ length: 5 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  } while (!/[A-Z]/.test(code) || !/[0-9]/.test(code));
  return code;
}

function normalizeServerCode(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  if (/^[A-Z0-9]{5}$/.test(trimmed)) return trimmed;
  const clean = trimmed.replace(/[^A-Z0-9]/g, "");
  if (!clean) return "";
  if (clean.startsWith("BX") && clean.length >= 6) return `BX-${clean.slice(2, 10)}`;
  return `BX-${clean.slice(0, 8)}`;
}

/**
 * POST /api/coupons — Enregistre un coupon et renvoie un code à cinq caractères (ex. `D6M8A`).
 */
export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`coupons:${ip}`, 20, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Trop de coupons enregistrés. Réessayez dans ${rl.retryAfterSec}s.` },
      { status: 429 }
    );
  }
  // Cotes du bookmaker de référence : on rafraîchit le cache local avant de pricer, pour que
  // le prix validé soit exactement celui affiché (aucun écart au moment de miser).
  await refreshOddsProvider();
  try {
    await ensureSavedCouponsTable();

    let body: { legs?: SavedCouponLegRecord[] };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Requête invalide" }, { status: 400 });
    }

    const rawLegs = Array.isArray(body.legs) ? body.legs : [];
    if (rawLegs.length === 0 || rawLegs.length > MAX_COMBO_LEGS) {
      return NextResponse.json(
        { error: `Le coupon doit contenir entre 1 et ${MAX_COMBO_LEGS} sélections.` },
        { status: 400 }
      );
    }

    const sanitizedLegs: StoredCouponLeg[] = [];
    for (const leg of rawLegs) {
      if (!leg || typeof leg !== "object") return NextResponse.json({ error: "Sélection invalide." }, { status: 400 });
      const id = Number(leg.kind === "sport" ? leg.matchId : leg.questionId);
      if ((leg.kind !== "sport" && leg.kind !== "prediction") || !Number.isSafeInteger(id) || id <= 0 || typeof leg.market !== "string" || !leg.market || typeof leg.selection !== "string" || !leg.selection) {
        return NextResponse.json({ error: "Sélection invalide." }, { status: 400 });
      }
      sanitizedLegs.push({ kind: leg.kind, ...(leg.kind === "sport" ? { matchId: id } : { questionId: id }), market: leg.market.slice(0, 48), selection: leg.selection.slice(0, 64) });
    }

    if (sanitizedLegs.length === 0) {
      return NextResponse.json({ error: "Aucune sélection valide à enregistrer." }, { status: 400 });
    }

    // Nettoyage léger probabiliste (coupons > 14 jours) pour préserver le stockage Neon
    if (Math.random() < 0.06) {
      void db
        .execute(sql`DELETE FROM "saved_coupons" WHERE "created_at" < NOW() - INTERVAL '14 days'`)
        .catch(() => undefined);
    }

    for (let attempt = 0; attempt < 6; attempt++) {
      const code = generateShortCode();
      // Les anciennes APK ajoutent BX- : éviter toute collision avec leurs anciens coupons.
      const [legacy] = await db.select({ code: savedCoupons.code }).from(savedCoupons)
        .where(eq(savedCoupons.code, `BX-${code}`)).limit(1);
      if (legacy) continue;
      const inserted = await db
        .insert(savedCoupons)
        .values({
          code,
          legs: sanitizedLegs,
        })
        .onConflictDoNothing()
        .returning({ code: savedCoupons.code });

      if (inserted.length > 0) {
        return NextResponse.json({ code: inserted[0].code });
      }
    }

    return NextResponse.json(
      { error: "Impossible de générer un code pour le moment, réessayez." },
      { status: 500 }
    );
  } catch (err) {
    const info = classifyServerError(err);
    return NextResponse.json({ error: info.message, code: info.code }, { status: info.status });
  }
}

/**
 * GET /api/coupons?code=D6M8A — Charge et réactualise les sélections d'un code coupon.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureSavedCouponsTable();
    const rawCode = req.nextUrl.searchParams.get("code") ?? "";
    const code = normalizeServerCode(rawCode);
    if (!code || code.length < 5) {
      return NextResponse.json({ error: "Code coupon invalide (ex. D6M8A)." }, { status: 400 });
    }

    // Repli compatible avec les anciennes APK et les anciens codes à cinq caractères.
    const alternate = /^BX-[A-Z0-9]{5}$/.test(code)
      ? code.slice(3)
      : /^[A-Z0-9]{5}$/.test(code) ? `BX-${code}` : null;
    let [row] = await db.select().from(savedCoupons).where(eq(savedCoupons.code, code)).limit(1);
    if (!row && alternate) {
      [row] = await db.select().from(savedCoupons).where(eq(savedCoupons.code, alternate)).limit(1);
    }

    if (!row || !Array.isArray(row.legs) || row.legs.length === 0) {
      return NextResponse.json(
        { error: `Aucun coupon trouvé pour le code ${code}.` },
        { status: 404 }
      );
    }

    const matchIds = row.legs
      .filter((l) => l.kind === "sport" && l.matchId)
      .map((l) => Number(l.matchId));
    const questionIds = row.legs
      .filter((l) => l.kind === "prediction" && l.questionId)
      .map((l) => Number(l.questionId));

    const [mRows, qRows] = await Promise.all([
      matchIds.length > 0
        ? db.select().from(matches).where(inArray(matches.id, matchIds))
        : Promise.resolve([] as MatchRow[]),
      questionIds.length > 0
        ? db
            .select()
            .from(predictionQuestions)
            .where(inArray(predictionQuestions.id, questionIds))
        : Promise.resolve([] as PredictionQuestionRow[]),
    ]);

    const nowLoadMs = Date.now();
    const matchMap = new Map(mRows.map((m) => [m.id, hydrateLiveMatchRow(m, nowLoadMs)]));
    const predMap = new Map(qRows.map((q) => [q.id, q]));

    const hydrated: SavedCouponLegRecord[] = [];
    const unavailable: { title: string; reason: string }[] = [];
    const skip = (title: string, reason: string) => unavailable.push({ title, reason });

    for (const leg of row.legs) {
      if (leg.kind === "sport" && leg.matchId) {
        const m = matchMap.get(Number(leg.matchId));
        if (!m || m.status !== "upcoming" || m.startsAt.getTime() <= nowLoadMs || m.suspended) {
          skip(m ? `${m.homeTeam} – ${m.awayTeam}` : (leg.title || `Match ${leg.matchId}`), !m ? "introuvable" : m.suspended && m.status === "upcoming" && m.startsAt.getTime() > nowLoadMs ? "marché suspendu" : "match commencé ou terminé");
          continue;
        }
        if (!isPubliclyOfferedMatch(m)) {
          skip(`${m.homeTeam} – ${m.awayTeam}`, "compétition indisponible");
          continue;
        }
        const market = leg.market || "result";
        let resolvedOdds: number | null = null;
        let resolvedLabel: string | null = null;

        if (m.source === "manual") {
          const realHit = realMatchOddsFor(m, market, leg.selection);
          if (realHit) {
            resolvedOdds = realHit.odds;
            resolvedLabel = realHit.label;
          }
        } else {
          const formOpts = {
            homeForm: m.homeForm ?? 1, awayForm: m.awayForm ?? 1,
            redHome: m.redHome ?? 0, redAway: m.redAway ?? 0,
            events: m.events ?? [], regime: m.regime ?? null,
            league: m.league ?? null, matchId: m.id,
          };
          resolvedOdds = marketOddsFor(market, leg.selection, m.homeTeam, m.awayTeam, formOpts);
          resolvedLabel = marketLabelFor(market, leg.selection, m.homeTeam, m.awayTeam);
        }

        if (resolvedOdds == null) {
          skip(`${m.homeTeam} – ${m.awayTeam}`, "marché indisponible");
          continue;
        }
        hydrated.push({
          uid: `sport-${m.id}`,
          kind: "sport",
          matchId: m.id,
          matchSource: m.source === "manual" ? "manual" : "virtual",
          title: `${m.homeTeam} – ${m.awayTeam}`,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          homeLogo: m.homeLogo,
          awayLogo: m.awayLogo,
          league: m.league,
          market,
          selection: leg.selection,
          selectionLabel: resolvedLabel || leg.selectionLabel || leg.selection,
          odds: resolvedOdds,
          startsAt: m.startsAt ? m.startsAt.toISOString() : null,
          isLive: false,
        });
      } else if (leg.kind === "prediction" && leg.questionId) {
        const q = predMap.get(Number(leg.questionId));
        if (!q || q.status !== "open" || q.resolvesAt.getTime() <= nowLoadMs) {
          skip(q?.question || leg.title || `Prédiction ${leg.questionId}`, "prédiction clôturée");
          continue;
        }
        let freshOdds: number;
        let freshLabel: string;
        if (Array.isArray(q.options) && q.options.length >= 2) {
          const opt = q.options.find((o) => o.key === leg.selection);
          if (!opt) {
            skip(q.question, "choix indisponible");
            continue;
          }
          freshOdds = opt.odds;
          freshLabel = opt.label;
        } else {
          if (leg.selection !== "yes" && leg.selection !== "no") { skip(q.question, "choix indisponible"); continue; }
          freshOdds = leg.selection === "yes" ? q.oddsYes : q.oddsNo;
          freshLabel = leg.selection === "yes" ? "Oui" : "Non";
        }
        hydrated.push({
          uid: `pred-${q.id}`,
          kind: "prediction",
          questionId: q.id,
          title: q.question,
          league: q.category,
          market: leg.market,
          selection: leg.selection,
          selectionLabel: freshLabel,
          odds: freshOdds,
          startsAt: q.resolvesAt ? q.resolvesAt.toISOString() : null,
          isLive: false,
        });
      } else {
        skip(leg.title || "Sélection", "événement introuvable");
      }
    }

    return NextResponse.json({
      code: row.code,
      legs: sortSlipSelectionsChronologically(hydrated),
      skippedClosedCount: unavailable.length,
      unavailable,
    });
  } catch (err) {
    const info = classifyServerError(err);
    return NextResponse.json({ error: info.message, code: info.code }, { status: info.status });
  }
}
