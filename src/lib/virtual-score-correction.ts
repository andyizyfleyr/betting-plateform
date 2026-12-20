import { verifiedGoalSequence, type MatchTimelineEvent } from "@/db/fixtures";
import { isKnownMarket, marketCatalog, marketSettle } from "@/lib/markets";
import { settlementPayout } from "@/lib/settlement-payout";
import type { ComboBetRow, ComboLeg, MatchRow } from "@/db/schema";

/** Fail closed: an unknown historical outcome is not a licence to move money. */
export class ScoreCorrectionError extends Error {}
const fail = (message: string): never => { throw new ScoreCorrectionError(message); };
const round = (n: number) => Math.round(n * 1_000_000) / 1_000_000;

type Simple = {
  id: number; userId: number; status: string; market: string; selection: string;
  stake: number; odds: number; potentialWin: number; payoutMultiplier: number | null; stakeReturned: number | null;
};
type Goal = { team: "home" | "away"; minute: number };
type Change = { id: number; userId: number; status: "won" | "lost" | "void"; oldPayout: number; newPayout: number; delta: number };
type ComboChange = Change & { legs: ComboLeg[] };

export function parseCorrectionGoals(raw: unknown, home: number, away: number): Goal[] {
  if (!Number.isSafeInteger(home) || !Number.isSafeInteger(away) || home < 0 || away < 0 || home > 30 || away > 30)
    return fail("Le score doit contenir deux entiers entre 0 et 30.");
  if (!Array.isArray(raw) || raw.length !== home + away) return fail("La chronologie doit contenir un événement pour chaque but.");
  const goals: Goal[] = raw.map((v: unknown) => {
    if (!v || typeof v !== "object") return fail("But invalide.");
    const g = v as Record<string, unknown>;
    if ((g.team !== "home" && g.team !== "away") || typeof g.minute !== "number" || !Number.isInteger(g.minute) || g.minute < 1 || g.minute > 90)
      return fail("Chaque but doit avoir une équipe et une minute entière entre 1 et 90.");
    return { team: g.team, minute: g.minute } as Goal;
  });
  if (goals.filter(g => g.team === "home").length !== home || goals.filter(g => g.team === "away").length !== away)
    return fail("Les équipes des buts ne correspondent pas au score saisi.");
  if (goals.some((g, i) => i > 0 && goals[i - 1].minute >= g.minute))
    return fail("Les buts doivent être classés par minute, sans minutes identiques.");
  return goals;
}

export function correctionEvents(match: MatchRow, goals: Goal[]): MatchTimelineEvent[] {
  // Preserve player names only for unchanged goals. Never invent scorers or minutes.
  const oldGoals = (match.events ?? []).filter(e => e.type === "goal");
  const events = goals.map(g => {
    const i = oldGoals.findIndex(e => e.team === g.team && e.minute === g.minute);
    return i >= 0 ? oldGoals.splice(i, 1)[0] : { type: "goal", ...g };
  });
  return [...(match.events ?? []).filter(e => e.type !== "goal"), ...events].sort((a, b) => a.minute - b.minute) as MatchTimelineEvent[];
}

export function planScoreCorrection(match: MatchRow, home: number, away: number, rawGoals: unknown, simple: Simple[], combos: ComboBetRow[]) {
  if (match.source !== "virtual" || match.status !== "finished" || match.feedStatusNote === "VOIDED")
    return fail("Seul un match virtuel terminé et non annulé peut être corrigé.");
  if (match.homeScore == null || match.awayScore == null || !Number.isSafeInteger(match.homeScore) || !Number.isSafeInteger(match.awayScore) || match.homeScore < 0 || match.awayScore < 0 ||
      (match.events ?? []).filter(e => e.type === "goal").length !== match.homeScore + match.awayScore ||
      !verifiedGoalSequence(match.homeScore, match.awayScore, match.events))
    return fail("Chronologie initiale incomplète : vérification manuelle nécessaire.");
  const goals = parseCorrectionGoals(rawGoals, home, away);
  const events = correctionEvents(match, goals);
  if (!verifiedGoalSequence(home, away, events)) return fail("Chronologie corrigée incohérente.");
  const catalogue = new Map(marketCatalog().map(m => [m.key, new Set(m.outcomes.map(o => o.key))]));
  const evaluate = (market: string, selection: string, h: number, a: number, ev: MatchTimelineEvent[] | null) => {
    const keys = catalogue.get(market);
    // Previous timing selections omit the v2 suffix; marketSettle explicitly supports them.
    if (!isKnownMarket(market) || !keys || (!keys.has(selection) && !keys.has(`${selection}__v2`)))
      return fail(`Marché ou sélection historique inconnu : ${market} / ${selection}.`);
    const decision = marketSettle(market, selection, h, a, ev, match.id);
    return decision.voided ? "void" as const : decision.won ? "won" as const : "lost" as const;
  };
  const simpleChanges: Change[] = [];
  const comboChanges: ComboChange[] = [];
  let cashouts = 0;
  for (const b of simple) {
    if (b.status === "cashed") { cashouts++; continue; }
    if (b.status !== "won" && b.status !== "lost") return fail(`Pari #${b.id} en attente ou annulé : contrôle manuel nécessaire.`);
    if ((b.payoutMultiplier ?? 1) !== 1 || (b.stakeReturned ?? 0) !== 0) return fail(`Pari #${b.id} à règlement partiel : contrôle manuel nécessaire.`);
    const before = evaluate(b.market, b.selection, match.homeScore, match.awayScore, match.events as MatchTimelineEvent[] | null);
    if (before !== b.status) return fail(`Pari #${b.id} : règlement existant incompatible avec la chronologie. Contrôle manuel nécessaire.`);
    const status = evaluate(b.market, b.selection, home, away, events);
    const oldPayout = settlementPayout(b, b.status === "won", false);
    const newPayout = settlementPayout(b, status === "won", status === "void");
    simpleChanges.push({ id: b.id, userId: b.userId, status, oldPayout, newPayout, delta: round(newPayout - oldPayout) });
  }
  for (const cb of combos) {
    if (cb.status === "cashed") { cashouts++; continue; }
    const legs = cb.legs ?? [];
    if (legs.some(l => l.kind === "sport" && String(l.matchId) === String(match.id) && l.matchId !== match.id))
      return fail(`Combiné #${cb.id} : référence de match historique invalide.`);
    if ((cb.status !== "won" && cb.status !== "lost") || legs.length === 0 || legs.some(l => l.status !== "won" && l.status !== "lost"))
      return fail(`Combiné #${cb.id} en attente ou contenant une annulation : contrôle manuel nécessaire.`);
    if ((legs.some(l => l.status === "lost") ? "lost" : "won") !== cb.status)
      return fail(`Combiné #${cb.id} : statut incohérent.`);
    const next = legs.map(l => {
      if (l.kind !== "sport" || l.matchId !== match.id) return l;
      const before = evaluate(l.market, l.selection, match.homeScore!, match.awayScore!, match.events as MatchTimelineEvent[] | null);
      if (before !== l.status) return fail(`Combiné #${cb.id} : règlement existant incompatible avec la chronologie.`);
      const status = evaluate(l.market, l.selection, home, away, events);
      if (status === "void") return fail(`Combiné #${cb.id} : nouveau remboursement partiel à vérifier manuellement.`);
      return { ...l, status };
    });
    const status = next.some(l => l.status === "lost") ? "lost" as const : "won" as const;
    const oldPayout = cb.status === "won" ? cb.potentialWin : 0;
    const newPayout = status === "won" ? cb.potentialWin : 0;
    comboChanges.push({ id: cb.id, userId: cb.userId, status, oldPayout, newPayout, delta: round(newPayout - oldPayout), legs: next });
  }
  return { events, goals, simpleChanges, comboChanges, cashouts };
}
