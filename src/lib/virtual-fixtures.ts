import { virtualTeamIdentity } from "./team-logos";
import { getAdminSettingSync, type VirtualSimulatorSettings } from "@/lib/admin-settings";

/** Nombre de matchs virtuels en direct simultanés max (configurable admin). */
export const VIRTUAL_MAX_LIVE = 4;
/** Intervalle de repli entre deux coups d'envoi (utilisé si le simulateur est désactivé).
 * L'intervalle effectif est calculé par `virtualKickoffGapMs()`. */
export const VIRTUAL_KICKOFF_GAP_MS = 48 * 60_000; // 2 880 000 ms
export const VIRTUAL_REMATCH_GAP_MS = 7 * 24 * 60 * 60_000;

/** Valeur effective du plafond de matchs live simultanés (admin configurable). */
export function virtualMaxLive(): number {
  const s = getAdminSettingSync("virtual_simulator") as unknown as VirtualSimulatorSettings;
  return s.enabled ? s.maxLive : 0;
}

/** Durée réelle d'un match virtuel complet (95 pas de ~6,3 s ≈ 10 min 08 s). */
export const VIRTUAL_MATCH_DURATION_MS = 608_000;

/** Valeur effective de l'intervalle entre coups d'envoi (admin configurable).
 *
 * Un créneau plus long que `durée / maxLive` laisse la chaîne vide : avec
 * l'ancien réglage (48 min entre deux coups d'envoi pour 10 min de jeu), le
 * direct virtuel restait muet 38 minutes sur 48. On plafonne donc l'intervalle
 * pour que le nombre de matchs simultanés demandé soit réellement atteint.
 */
export function virtualKickoffGapMs(): number {
  const s = getAdminSettingSync("virtual_simulator") as unknown as VirtualSimulatorSettings;
  if (!s.enabled) return VIRTUAL_KICKOFF_GAP_MS;
  const maxLive = Math.max(1, Math.floor(s.maxLive || 1));
  const ceiling = Math.ceil(VIRTUAL_MATCH_DURATION_MS / maxLive);
  const wanted =
    Number.isFinite(s.kickoffGapMs) && s.kickoffGapMs > 0
      ? s.kickoffGapMs
      : VIRTUAL_KICKOFF_GAP_MS;
  return Math.max(45_000, Math.min(wanted, ceiling));
}
export interface VirtualFixtureWindow { home: string; away: string; start: number; end: number }
const team = virtualTeamIdentity;
/** Une affiche est identique même si domicile et extérieur sont inversés. */
export const virtualPairKey = (home: string, away: string): string => [team(home), team(away)].sort().join("\u0000");
export function sharesVirtualTeam(a: Pick<VirtualFixtureWindow, "home" | "away">, b: Pick<VirtualFixtureWindow, "home" | "away">): boolean {
  const names = new Set([team(a.home), team(a.away)]);
  return names.has(team(b.home)) || names.has(team(b.away));
}
/** Premier créneau compatible : aucune équipe en simultané, et sept jours entre deux mêmes affiches. */
export function nextVirtualStart(fixture: Pick<VirtualFixtureWindow, "home" | "away">, proposed: number, duration: number, windows: readonly VirtualFixtureWindow[]): number {
  let start = proposed;
  const pair = virtualPairKey(fixture.home, fixture.away);
  for (;;) {
    let next = start;
    for (const other of windows) {
      const samePair = pair === virtualPairKey(other.home, other.away);
      if (samePair && start < other.end + VIRTUAL_REMATCH_GAP_MS && start + duration + VIRTUAL_REMATCH_GAP_MS > other.start) next = Math.max(next, other.end + VIRTUAL_REMATCH_GAP_MS);
      else if (sharesVirtualTeam(fixture, other) && start < other.end && start + duration > other.start) next = Math.max(next, other.end);
    }
    if (next === start) return start;
    start = next;
  }
}

/** Parcours complet du catalogue sans cycle court, quel que soit son nombre d'éléments. */
export function coprimeStride(length: number, seed: number): number {
  if (length <= 1) return 1;
  const gcd = (a: number, b: number): number => { while (b) [a, b] = [b, a % b]; return a; };
  let stride = (seed % (length - 1)) + 1;
  while (gcd(stride, length) !== 1) stride = (stride % (length - 1)) + 1;
  return stride;
}

export interface VirtualFixtureTemplate { league: string; home: string; away: string }
/** Affiches déjà définies, puis toutes les nouvelles combinaisons sans doublon. */
export function buildVirtualFixturePool(classics: readonly VirtualFixtureTemplate[], clubs: readonly string[]): VirtualFixtureTemplate[] {
  const fixtures = [...classics];
  const seen = new Set(fixtures.map(f => virtualPairKey(f.home, f.away)));
  for (let i = 0; i < clubs.length; i++) {
    for (let j = i + 1; j < clubs.length; j++) {
      if (team(clubs[i]) === team(clubs[j])) continue;
      const pair = virtualPairKey(clubs[i], clubs[j]);
      if (seen.has(pair)) continue;
      seen.add(pair);
      fixtures.push({ league: "Coupe virtuelle", home: clubs[i], away: clubs[j] });
    }
  }
  return fixtures;
}

/** Planifie une file mondiale, sans laisser une revanche tardive bloquer les autres affiches. */
export function planVirtualQueue<T>(items: readonly T[], cursor: number, fixtureOf: (item: T) => Pick<VirtualFixtureWindow, "home" | "away">, durationOf: (item: T) => number, existing: readonly VirtualFixtureWindow[], gapMs: number = virtualKickoffGapMs()): Array<{ item: T; start: number; duration: number }> {
  const remaining = [...items];
  const windows = [...existing];
  const planned: Array<{ item: T; start: number; duration: number }> = [];
  while (remaining.length) {
    let bestIndex = 0;
    let bestStart = Number.POSITIVE_INFINITY;
    for (let i = 0; i < remaining.length; i++) {
      const proposed = nextVirtualStart(fixtureOf(remaining[i]), cursor, durationOf(remaining[i]), windows);
      if (proposed < bestStart) { bestStart = proposed; bestIndex = i; }
    }
    const [item] = remaining.splice(bestIndex, 1);
    const duration = durationOf(item);
    planned.push({ item, start: bestStart, duration });
    windows.push({ ...fixtureOf(item), start: bestStart, end: bestStart + duration });
    cursor = bestStart + gapMs;
  }
  return planned;
}
