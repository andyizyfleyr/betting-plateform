/**
 * Simulateur des matchs virtuels — moteur **dédié**, distinct de celui des matchs réels.
 *
 * Principe : dès le coup d'envoi, la **chronologie complète** du match est tirée
 * (buts, seconde exacte, buteur) et figée dans `scripted_events`. Le tick serveur
 * ne fait ensuite que *révéler* les faits déjà planifiés en fonction du temps réel
 * écoulé. Conséquences :
 * - les nouveaux matchs durent exactement 5 minutes ; les anciennes lignes conservent leur durée ;
 * - le score ne peut plus « bouger » entre deux ticks de la même seconde ;
 * - aucun carton, aucune simulation de momentum : rien de commun avec le direct réel.
 */

import { createServerRng } from "@/lib/server-rng";
import { pickScorerName, teamStrength } from "@/db/fixtures";
import type { MatchRow } from "@/db/schema";
import {
  VIRTUAL_ENDED_LABEL,
  VIRTUAL_MATCH_SECONDS,
  formatVirtualClock,
  virtualElapsedSeconds,
  virtualGameMinute,
  resolveVirtualDurationSeconds,
} from "@/lib/virtual-match";
import { buildVirtualMarkets, virtualHeadline1x2 } from "@/lib/virtual-markets";

/** Un fait de match planifié à une seconde précise du match. */
export interface VirtualPlannedEvent {
  type: "goal";
  team: "home" | "away";
  atSecond: number;
  player?: string;
}

/** Répartition du nombre de buts par match virtuel (moyenne ≈ 2,6). */
const GOAL_COUNT_WEIGHTS = [0.082, 0.205, 0.257, 0.214, 0.134, 0.108];

/** Part des buts marqués par l'équipe à domicile, via l'écart de niveau. */
function homeGoalShare(home: string, away: string): number {
  const diff = teamStrength(home) - teamStrength(away);
  return 1 / (1 + Math.pow(10, -(diff + 3) / 20));
}

function drawGoalCount(rng: () => number): number {
  const r = rng();
  let acc = 0;
  for (let i = 0; i < GOAL_COUNT_WEIGHTS.length; i++) {
    acc += GOAL_COUNT_WEIGHTS[i];
    if (r <= acc) return i;
  }
  return GOAL_COUNT_WEIGHTS.length - 1;
}

/**
 * Tire la chronologie complète d'un match virtuel. Déterministe pour une même
 * graine (id de match + nonce de scénario).
 */
export function buildVirtualScenario(
  seedKey: string,
  home: string,
  away: string,
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): VirtualPlannedEvent[] {
  const duration = Math.max(1, Math.floor(durationSeconds));
  const rng = createServerRng(`virtual-v6|${seedKey}|${duration}`);
  const total = drawGoalCount(rng);
  // Buts à domicile tirés binomialement (part de buts domicile).
  const share = homeGoalShare(home, away);
  let homeGoals = 0;
  for (let i = 0; i < total; i++) {
    if (rng() < share) homeGoals++;
  }
  const awayGoals = total - homeGoals;

  const events: VirtualPlannedEvent[] = [];
  const usedSeconds = new Set<number>();
  const push = (team: "home" | "away") => {
    const firstGoalSecond = Math.min(4, Math.max(0, duration - 1));
    const goalSecondCount = Math.max(1, duration - 9);
    let second = firstGoalSecond + Math.floor(rng() * goalSecondCount);
    while (usedSeconds.has(second)) {
      second = firstGoalSecond + ((second - firstGoalSecond + 1) % goalSecondCount);
    }
    usedSeconds.add(second);
    const player = pickScorerName(
      team === "home" ? home : away,
      Math.floor(rng() * 1_000_000),
    );
    events.push({ type: "goal", team, atSecond: second, player });
  };
  for (let i = 0; i < homeGoals; i++) push("home");
  for (let i = 0; i < awayGoals; i++) push("away");
  events.sort((a, b) => a.atSecond - b.atSecond);
  return events;
}

/** Chronologie déjà figée sur la ligne (`scripted_events`), en secondes réelles. */
export function plannedScenarioOf(m: MatchRow): VirtualPlannedEvent[] {
  const raw = Array.isArray(m.scriptedEvents) ? m.scriptedEvents : [];
  const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
  return raw
    .filter((e) => e.type === "goal")
    .map((e) => ({
      type: "goal" as const,
      team: e.team === "home" ? ("home" as const) : ("away" as const),
      atSecond: Math.max(
        0,
        Math.min(
          duration - 1,
          e.atSecond ??
            Math.round(((Number(e.minute) || 0) / 90) * duration),
        ),
      ),
      player: e.player,
    }))
    .sort((a, b) => a.atSecond - b.atSecond);
}

/** Forme persistée dans `matches.scripted_events` (compatible admin + moteur). */
export function virtualScenarioToScriptedEvents(
  scenario: readonly VirtualPlannedEvent[],
): NonNullable<MatchRow["scriptedEvents"]> {
  return scenario.map((e) => ({
    type: e.type,
    team: e.team,
    minute: e.atSecond,
    atSecond: e.atSecond,
    ...(e.player ? { player: e.player } : {}),
  }));
}

export function virtualScoreAt(
  scenario: readonly VirtualPlannedEvent[],
  elapsedSeconds: number,
): { home: number; away: number } {
  let home = 0;
  let away = 0;
  for (const e of scenario) {
    if (e.atSecond > elapsedSeconds) break;
    if (e.team === "home") home++;
    else away++;
  }
  return { home, away };
}

/**
 * Cote d'une sélection virtuelle — **unique source de prix** côté serveur, donc la
 * cote enregistrée sur le pari est exactement celle affichée à l'écran.
 */
export function virtualQuote(
  m: Pick<
    MatchRow,
    | "virtualDurationSeconds"
    | "homeTeam"
    | "awayTeam"
    | "homeScore"
    | "awayScore"
    | "startsAt"
    | "status"
    | "homeForm"
    | "awayForm"
  >,
  market: string,
  selection: string,
  now: number = Date.now(),
): { odds: number; label: string } | null {
  const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
  const elapsed =
    m.status === "live"
      ? virtualElapsedSeconds(m.startsAt.getTime(), now, duration)
      : 0;
  const live = m.status === "live";
  const groups = buildVirtualMarkets({
    home: m.homeTeam,
    away: m.awayTeam,
    homeScore: live ? (m.homeScore ?? 0) : 0,
    awayScore: live ? (m.awayScore ?? 0) : 0,
    elapsedSeconds: live ? elapsed : 0,
    homeForm: m.homeForm ?? 1,
    awayForm: m.awayForm ?? 1,
    durationSeconds: duration,
  });
  const outcome = groups
    .find((g) => g.key === market)
    ?.outcomes.find((o) => o.key === selection);
  return outcome ? { odds: outcome.odds, label: outcome.label } : null;
}

/** Minute « football » dérivée d'un match virtuel (pour les garde-fous de marché). */
export function virtualMinuteNumber(
  startsAt: Date | string,
  now: number = Date.now(),
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): number {
  const ms =
    startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
  return virtualGameMinute(virtualElapsedSeconds(ms, now, durationSeconds), durationSeconds);
}

/** Vrai dans les dernières secondes d'un match virtuel (marché verrouillé). */
export function isVirtualLateLock(
  startsAt: Date | string,
  now: number = Date.now(),
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): boolean {
  const ms =
    startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
  return virtualElapsedSeconds(ms, now, durationSeconds) >= Math.max(0, durationSeconds - 30);
}

/** Cotes d'ouverture (bandeau 1x2) utilisées à la création du match. */
export function virtualOpeningOdds(
  home: string,
  away: string,
  homeForm = 1,
  awayForm = 1,
): { oddsHome: number; oddsDraw: number; oddsAway: number } {
  return virtualHeadline1x2({
    home,
    away,
    homeScore: 0,
    awayScore: 0,
    elapsedSeconds: 0,
    homeForm,
    awayForm,
  });
}

/**
 * Fait avancer un match virtuel en pure mémoire (aucune requête SQL).
 *
 * Le seul paramètre qui compte est le temps réel écoulu depuis `startsAt` : pas
 * de compteur de pas, pas d'état intermédiaire, donc aucune dérive possible entre
 * le serveur, le web et le mobile.
 */
export function stepVirtualMatchInMemory(
  m: MatchRow,
  now: number,
  scenarioOverride?: readonly VirtualPlannedEvent[],
): { changed: boolean; finished: boolean; row: MatchRow } {
  const startsAtMs = m.startsAt.getTime();
  const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
  const elapsed = virtualElapsedSeconds(startsAtMs, now, duration);
  const scenario =
    scenarioOverride && scenarioOverride.length > 0
      ? scenarioOverride
      : plannedScenarioOf(m);

  // Compatibilité de transition : les lignes créées avant la chronologie persistée
  // n'ont pas de plan de scénario. On conserve leur score/chronologie courants au
  // lieu de les réinitialiser à 0-0, puis elles se terminent normalement.
  const hasPlan =
    (scenarioOverride?.length ?? 0) > 0 || Array.isArray(m.scriptedEvents);
  const revealed = scenario.filter((e) => e.atSecond <= elapsed);
  const score = hasPlan
    ? virtualScoreAt(scenario, elapsed)
    : { home: m.homeScore ?? 0, away: m.awayScore ?? 0 };
  const events = hasPlan
    ? revealed.map((e) => ({
        type: "goal" as const,
        team: e.team,
        minute: virtualGameMinute(e.atSecond, duration),
        atSecond: e.atSecond,
        ...(e.player ? { player: e.player } : {}),
      }))
    : Array.isArray(m.events)
      ? m.events
      : [];

  const finished = elapsed >= duration;
  const minute = finished ? VIRTUAL_ENDED_LABEL : formatVirtualClock(elapsed, duration);
  const odds = virtualHeadline1x2({
    home: m.homeTeam,
    away: m.awayTeam,
    homeScore: score.home,
    awayScore: score.away,
    elapsedSeconds: finished ? duration : elapsed,
    homeForm: m.homeForm ?? 1,
    awayForm: m.awayForm ?? 1,
    durationSeconds: duration,
  });

  const prevEvents = Array.isArray(m.events) ? m.events : [];
  const changed =
    m.status !== (finished ? "finished" : "live") ||
    (m.homeScore ?? 0) !== score.home ||
    (m.awayScore ?? 0) !== score.away ||
    prevEvents.length !== events.length ||
    m.minute !== minute ||
    Math.abs((m.oddsHome ?? 0) - odds.oddsHome) > 0.01 ||
    Math.abs((m.oddsDraw ?? 0) - odds.oddsDraw) > 0.01 ||
    Math.abs((m.oddsAway ?? 0) - odds.oddsAway) > 0.01;

  if (!changed && !finished) return { changed: false, finished: false, row: m };

  const row: MatchRow = {
    ...m,
    status: finished ? "finished" : "live",
    homeScore: score.home,
    awayScore: score.away,
    redHome: 0,
    redAway: 0,
    events,
    minute,
    oddsHome: odds.oddsHome,
    oddsDraw: odds.oddsDraw,
    oddsAway: odds.oddsAway,
    openOddsHome: m.openOddsHome ?? m.oddsHome,
    openOddsDraw: m.openOddsDraw ?? m.oddsDraw,
    openOddsAway: m.openOddsAway ?? m.oddsAway,
    closeOddsHome: m.closeOddsHome ?? m.openOddsHome ?? m.oddsHome,
    closeOddsDraw: m.closeOddsDraw ?? m.openOddsDraw ?? m.oddsDraw,
    closeOddsAway: m.closeOddsAway ?? m.openOddsAway ?? m.oddsAway,
    suspended: false,
    tickHistory: [],
    lastGoalAt:
      revealed.length > prevEvents.length
        ? new Date(startsAtMs + revealed[revealed.length - 1].atSecond * 1_000)
        : m.lastGoalAt,
    finishedAt: finished
      ? (m.finishedAt ?? new Date(startsAtMs + duration * 1_000))
      : m.finishedAt,
  };

  return { changed: true, finished, row };
}

/** Copie « coup d'envoi » d'un match virtuel, chronologie déjà tirée. */
export function kickOffVirtualMatch(
  m: MatchRow,
  scenario: readonly VirtualPlannedEvent[],
): MatchRow {
  return {
    ...m,
    status: "live",
    // Le coup d'envoi reste celui du créneau UTC : jamais l'heure du tick, qui
    // peut arriver avec quelques secondes de retard et décaler toute la grille.
    startsAt: m.startsAt,
    homeScore: 0,
    awayScore: 0,
    redHome: 0,
    redAway: 0,
    minute: formatVirtualClock(0),
    events: [],
    tickHistory: [],
    suspended: false,
    finishedAt: null,
    scriptedEvents: virtualScenarioToScriptedEvents(scenario),
    ...virtualHeadline1x2({
      home: m.homeTeam,
      away: m.awayTeam,
      homeScore: 0,
      awayScore: 0,
      elapsedSeconds: 0,
      homeForm: m.homeForm ?? 1,
      awayForm: m.awayForm ?? 1,
      durationSeconds: resolveVirtualDurationSeconds(m.virtualDurationSeconds),
    }),
  };
}
