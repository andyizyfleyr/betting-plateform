import { virtualTeamIdentity } from "./team-logos";
import {
  getAdminSettingSync,
  type VirtualSimulatorSettings,
} from "@/lib/admin-settings";
import {
  VIRTUAL_BATCH_SIZE,
  VIRTUAL_CONCURRENT_LIVE,
  VIRTUAL_MATCH_DURATION_MS,
  VIRTUAL_SLOT_MS,
} from "./virtual-match";

/** Plafond de directs simultanés (2) : le créneau suivant part pendant que le
 *  précédent se termine, sinon les kickoffs dérivent et les lignes échues sont
 *  recyclées (« Imminent » puis disparition). */
export const VIRTUAL_MAX_LIVE = VIRTUAL_CONCURRENT_LIVE;
/** Intervalle entre deux coups d'envoi : un créneau de 1 min (1440 matchs / 24 h). */
export const VIRTUAL_KICKOFF_GAP_MS = VIRTUAL_SLOT_MS;
export const VIRTUAL_REMATCH_GAP_MS = 7 * 24 * 60 * 60_000;

/** Plafond de directs simultanés : toujours le lot du créneau (1 match). */
export function virtualMaxLive(): number {
  const s = getAdminSettingSync(
    "virtual_simulator",
  ) as unknown as VirtualSimulatorSettings;
  // Le plafond de directs (2) est fixe : le réglage admin ne peut que
  // couper le simulateur, jamais l'élargir.
  return s.enabled ? VIRTUAL_MAX_LIVE : 0;
}

/** Durée réelle d'un match virtuel complet : 1 minute. */
export { VIRTUAL_MATCH_DURATION_MS };

/** Valeur effective de l'intervalle entre coups d'envoi (admin configurable).
 *
 * Un créneau plus long que `durée / maxLive` laisse la chaîne vide : avec
 * l'ancien réglage (48 min entre deux coups d'envoi pour 10 min de jeu), le
 * direct virtuel restait muet 38 minutes sur 48. On plafonne donc l'intervalle
 * pour que le nombre de matchs simultanés demandé soit réellement atteint.
 */
export function virtualKickoffGapMs(): number {
  // Grille fixe : 1 min entre deux créneaux, 1440 créneaux × 1 match = 1440 par jour.
  // Le réglage admin ne peut plus la raccourcir (il casserait le quota quotidien).
  return VIRTUAL_KICKOFF_GAP_MS;
}
export interface VirtualFixtureWindow {
  home: string;
  away: string;
  start: number;
  end: number;
}
const team = virtualTeamIdentity;
/** Une affiche est identique même si domicile et extérieur sont inversés. */
export const virtualPairKey = (home: string, away: string): string =>
  [team(home), team(away)].sort().join("\u0000");
export function sharesVirtualTeam(
  a: Pick<VirtualFixtureWindow, "home" | "away">,
  b: Pick<VirtualFixtureWindow, "home" | "away">,
): boolean {
  const names = new Set([team(a.home), team(a.away)]);
  return names.has(team(b.home)) || names.has(team(b.away));
}
/** Premier créneau compatible : aucune équipe en simultané, et sept jours entre deux mêmes affiches. */
export function nextVirtualStart(
  fixture: Pick<VirtualFixtureWindow, "home" | "away">,
  proposed: number,
  duration: number,
  windows: readonly VirtualFixtureWindow[],
): number {
  let start = proposed;
  const pair = virtualPairKey(fixture.home, fixture.away);
  for (;;) {
    let next = start;
    for (const other of windows) {
      const samePair = pair === virtualPairKey(other.home, other.away);
      if (
        samePair &&
        start < other.end + VIRTUAL_REMATCH_GAP_MS &&
        start + duration + VIRTUAL_REMATCH_GAP_MS > other.start
      )
        next = Math.max(next, other.end + VIRTUAL_REMATCH_GAP_MS);
      else if (
        sharesVirtualTeam(fixture, other) &&
        start < other.end &&
        start + duration > other.start
      )
        next = Math.max(next, other.end);
    }
    if (next === start) return start;
    start = next;
  }
}

/** Parcours complet du catalogue sans cycle court, quel que soit son nombre d'éléments. */
export function coprimeStride(length: number, seed: number): number {
  if (length <= 1) return 1;
  const gcd = (a: number, b: number): number => {
    while (b) [a, b] = [b, a % b];
    return a;
  };
  let stride = (seed % (length - 1)) + 1;
  while (gcd(stride, length) !== 1) stride = (stride % (length - 1)) + 1;
  return stride;
}

export interface VirtualFixtureTemplate {
  league: string;
  home: string;
  away: string;
}
/** Affiches déjà définies, puis toutes les nouvelles combinaisons sans doublon. */
export function buildVirtualFixturePool(
  classics: readonly VirtualFixtureTemplate[],
  clubs: readonly string[],
): VirtualFixtureTemplate[] {
  const fixtures = [...classics];
  const seen = new Set(fixtures.map((f) => virtualPairKey(f.home, f.away)));
  for (let i = 0; i < clubs.length; i++) {
    for (let j = i + 1; j < clubs.length; j++) {
      if (team(clubs[i]) === team(clubs[j])) continue;
      const pair = virtualPairKey(clubs[i], clubs[j]);
      if (seen.has(pair)) continue;
      seen.add(pair);
      fixtures.push({
        league: "Coupe virtuelle",
        home: clubs[i],
        away: clubs[j],
      });
    }
  }
  return fixtures;
}

/** Planifie une file mondiale, sans laisser une revanche tardive bloquer les autres affiches. */
export function planVirtualQueue<T>(
  items: readonly T[],
  cursor: number,
  fixtureOf: (item: T) => Pick<VirtualFixtureWindow, "home" | "away">,
  durationOf: (item: T) => number,
  existing: readonly VirtualFixtureWindow[],
  gapMs: number = virtualKickoffGapMs(),
  batchSize: number = 1,
): Array<{ item: T; start: number; duration: number }> {
  const remaining = [...items];
  const windows = [...existing];
  const planned: Array<{ item: T; start: number; duration: number }> = [];
  const batch = Math.max(1, Math.floor(batchSize));
  // Les coups d'envoi tombent toujours sur la grille (multiples de `gapMs`) : le
  // nombre de matchs par tranche de 24 h est donc exact, sans dérive.
  let slot = Math.ceil(Math.max(cursor, 0) / gapMs) * gapMs;
  while (remaining.length) {
    let placed = 0;
    while (placed < batch && remaining.length) {
      let picked = -1;
      for (let i = 0; i < remaining.length; i++) {
        const proposed = nextVirtualStart(
          fixtureOf(remaining[i]),
          slot,
          durationOf(remaining[i]),
          windows,
        );
        if (proposed === slot) {
          picked = i;
          break;
        }
      }
      if (picked < 0) break;
      const item = remaining.splice(picked, 1)[0];
      const duration = durationOf(item);
      planned.push({ item, start: slot, duration });
      windows.push({ ...fixtureOf(item), start: slot, end: slot + duration });
      placed++;
    }
    if (placed === 0) {
      // Aucune affiche libre sur ce créneau (conflit d'équipe / revanche récente) :
      // on place l'affiche disponible au premier créneau compatible.
      const item = remaining.splice(0, 1)[0];
      const start = nextVirtualStart(
        fixtureOf(item),
        slot,
        durationOf(item),
        windows,
      );
      const duration = durationOf(item);
      planned.push({ item, start, duration });
      windows.push({ ...fixtureOf(item), start, end: start + duration });
      slot = Math.ceil((start + gapMs) / gapMs) * gapMs;
    } else {
      slot += gapMs;
    }
  }
  return planned;
}
