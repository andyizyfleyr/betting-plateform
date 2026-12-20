import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { adminAuditLog, appUser, bets, comboBets, matches, walletAdjustments } from "@/db/schema";
import { invalidateHouseHealthCache } from "@/lib/house-brain";
import { notifyBetsSettledOrMutated } from "@/lib/active-state-cache";
import { planScoreCorrection, ScoreCorrectionError } from "@/lib/virtual-score-correction";

const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

export async function correctVirtualScore(body: Record<string, unknown>, actorId: number) {
  const matchId = body.matchId;
  const home = body.homeScore;
  const away = body.awayScore;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (typeof matchId !== "number" || !Number.isSafeInteger(matchId) || matchId <= 0 ||
      typeof home !== "number" || typeof away !== "number" || reason.length < 10 || reason.length > 400)
    throw new ScoreCorrectionError("Paramètres invalides : une raison de 10 à 400 caractères est requise.");
  const result = await db.transaction(async tx => {
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for("update");
    if (!match) throw new ScoreCorrectionError("Match introuvable.");
    if (body.expectedHome !== match.homeScore || body.expectedAway !== match.awayScore || body.expectedEvents !== JSON.stringify(match.events ?? []))
      throw new ScoreCorrectionError("Le match a changé depuis l'ouverture : rechargez avant de confirmer.");
    if (home === match.homeScore && away === match.awayScore)
      throw new ScoreCorrectionError("Le score est inchangé.");
    const simple = await tx.select().from(bets).where(eq(bets.matchId, matchId)).orderBy(bets.id).for("update");
    const combos = await tx.select().from(comboBets)
      .where(sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${comboBets.legs}) AS leg WHERE leg->>'kind' = 'sport' AND leg->>'matchId' = ${String(matchId)})`)
      .orderBy(comboBets.id).for("update");
    const plan = planScoreCorrection(match, home, away, body.goals, simple, combos);
    const deltas = new Map<number, number>();
    for (const c of [...plan.simpleChanges, ...plan.comboChanges]) {
      deltas.set(c.userId, round((deltas.get(c.userId) ?? 0) + c.delta));
    }
    for (const [uid, delta] of [...deltas].sort((a, b) => a[0] - b[0])) {
      const [user] = await tx.select({ id: appUser.id, balance: appUser.balance, bonusLocked: appUser.bonusLocked })
        .from(appUser).where(eq(appUser.id, uid)).for("update");
      if (!user) throw new ScoreCorrectionError(`Joueur #${uid} introuvable.`);
      if (delta < 0 && round(user.balance + delta) < Math.max(0, user.bonusLocked))
        throw new ScoreCorrectionError(`Régularisation impossible : solde disponible insuffisant pour le joueur #${uid}. Aucun changement effectué.`);
    }
    for (const c of plan.simpleChanges) {
      if (c.delta === 0 && simple.find(b => b.id === c.id)?.status === c.status) continue;
      await tx.update(bets).set({ status: c.status }).where(eq(bets.id, c.id));
    }
    for (const c of plan.comboChanges) {
      await tx.update(comboBets).set({ status: c.status, legs: c.legs }).where(eq(comboBets.id, c.id));
    }
    for (const [uid, delta] of deltas) {
      if (delta !== 0) await tx.update(appUser).set({ balance: sql`round((${appUser.balance} + ${delta})::numeric, 6)::float8` }).where(eq(appUser.id, uid));
    }
    for (const c of plan.simpleChanges) if (c.delta !== 0) await tx.insert(walletAdjustments).values({ userId: c.userId, amount: c.delta, reason: `Correction score match #${matchId}, pari #${c.id}` });
    for (const c of plan.comboChanges) if (c.delta !== 0) await tx.insert(walletAdjustments).values({ userId: c.userId, amount: c.delta, reason: `Correction score match #${matchId}, combiné #${c.id}` });
    const htHomeScore = plan.goals.filter(g => g.team === "home" && g.minute <= 45).length;
    const htAwayScore = plan.goals.filter(g => g.team === "away" && g.minute <= 45).length;
    await tx.update(matches).set({ homeScore: home, awayScore: away, htHomeScore, htAwayScore, events: plan.events }).where(eq(matches.id, matchId));
    await tx.insert(adminAuditLog).values({
      actorId, actorLabel: `#${actorId}`, action: "correctVirtualScore", targetType: "match", targetId: String(matchId),
      summary: `Correction du score virtuel ${match.homeScore}–${match.awayScore} → ${home}–${away}`,
      details: { reason, before: { home: match.homeScore, away: match.awayScore, events: match.events }, after: { home, away, events: plan.events }, simple: plan.simpleChanges, combos: plan.comboChanges, cashouts: plan.cashouts },
    });
    return { simple: plan.simpleChanges.length, combos: plan.comboChanges.length, cashouts: plan.cashouts, users: [...deltas.keys()] };
  });
  invalidateHouseHealthCache();
  notifyBetsSettledOrMutated(result.users);
  return result;
}
