/**
 * Simulateur des matchs virtuels — moteur **dédié**, distinct de celui des matchs réels.
 *
 * Principe : dès le coup d'envoi, la **chronologie complète** du match est tirée
 * (buts, seconde exacte, buteur) et figée dans `scripted_events`. Le tick serveur
 * ne fait ensuite que *révéler* les faits déjà planifiés en fonction du temps réel
 * écoulé. Conséquences :
 * - les nouveaux matchs durent exactement 5 minutes ; les anciennes lignes conservent leur durée ;
 * - le score ne peut plus « bouger » entre deux ticks de la même seconde ;
 * - les nouveaux tirages ne génèrent pas de cartons ni de momentum ; les anciens
 *   cartons scénarisés restent interprétés pour préserver les chronologies.
 */

import { createServerRng } from "@/lib/server-rng";
import { pickScorerName } from "@/db/fixtures";
import type { MatchRow } from "@/db/schema";
import {
  VIRTUAL_ENDED_LABEL,
  VIRTUAL_MATCH_SECONDS,
  formatVirtualClock,
  virtualElapsedSeconds,
  virtualGameMinute,
  resolveVirtualDurationSeconds,
} from "@/lib/virtual-match";
import {
  buildVirtualMarkets,
  virtualGoalRates,
  virtualHeadline1x2,
  VIRTUAL_MAX_ADDITIONAL_GOALS,
} from "@/lib/virtual-markets";

/** Un fait de match planifié à une seconde précise du match. */
export interface VirtualPlannedEvent {
  type: "goal" | "red_card";
  team: "home" | "away";
  atSecond: number;
  player?: string;
}

/** Tirage exact d'une loi de Poisson(λ) tronquée à `VIRTUAL_MAX_ADDITIONAL_GOALS` (aligné sur le modèle de cotes). */
function samplePoissonGoals(rng: () => number, lambda: number): number {
  const l = Math.max(0.0001, lambda);
  const limit = Math.exp(-l);
  let k = 0;
  let p = 1;
  while (k < VIRTUAL_MAX_ADDITIONAL_GOALS) {
    p *= rng();
    if (p <= limit) return k;
    k++;
  }
  return VIRTUAL_MAX_ADDITIONAL_GOALS;
}

/**
 * Tire la chronologie complète d'un match virtuel. Déterministe pour une même
 * graine (id de match + nonce de scénario), et exactement cohérente avec la
 * grille de Poisson utilisée pour coter tous les marchés virtuels.
 */
export function buildVirtualScenario(
  seedKey: string,
  home: string,
  away: string,
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
  homeForm = 1,
  awayForm = 1,
): VirtualPlannedEvent[] {
  const duration = Math.max(1, Math.floor(durationSeconds));
  const rng = createServerRng(`virtual-v7|${seedKey}|${duration}`);
  const rates = virtualGoalRates({
    home,
    away,
    elapsedSeconds: 0,
    homeForm,
    awayForm,
    durationSeconds: duration,
  });
  const firstGoalSecond = Math.min(4, Math.max(0, duration - 1));
  const goalSecondCount = Math.max(1, duration - 9);
  let homeGoals = samplePoissonGoals(rng, rates.home);
  let awayGoals = samplePoissonGoals(rng, rates.away);
  // Garde-fou : ne jamais dépasser le nombre de secondes disponibles.
  while (homeGoals + awayGoals > goalSecondCount) {
    if (homeGoals >= awayGoals && homeGoals > 0) homeGoals--;
    else if (awayGoals > 0) awayGoals--;
    else break;
  }

  const events: VirtualPlannedEvent[] = [];
  const usedSeconds = new Set<number>();
  const push = (team: "home" | "away") => {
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
    .filter((e) => (e.type === "goal" || e.type === "red_card") && (e.team === "home" || e.team === "away"))
    .map((e) => ({
      // The previous runtime treated every legacy live scripted event as a goal.
      // Preserve already-running fixtures until they end; versioned plans use
      // proper card semantics, including legacy plans normalized at kickoff.
      type: e.type === "red_card" && !(m.status === "live" && e.planVersion !== 2)
        ? ("red_card" as const) : ("goal" as const),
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
  durationSeconds: number = VIRTUAL_MATCH_SECONDS,
): NonNullable<MatchRow["scriptedEvents"]> {
  return scenario.map((e) => ({
    type: e.type,
    team: e.team,
    planVersion: 2 as const,
    minute: virtualGameMinute(e.atSecond, durationSeconds),
    atSecond: e.atSecond,
    ...(e.player ? { player: e.player } : {}),
  }));
}

/** The forecast and kickoff must read exactly the same persisted or deterministic plan. */
export function virtualScenarioForMatch(m: MatchRow): VirtualPlannedEvent[] {
  if (Array.isArray(m.scriptedEvents)) return plannedScenarioOf(m);
  return buildVirtualScenario(
    `${m.id}|${m.scenarioNonce ?? 0}`,
    m.homeTeam,
    m.awayTeam,
    resolveVirtualDurationSeconds(m.virtualDurationSeconds),
    m.homeForm ?? 1,
    m.awayForm ?? 1,
  );
}

export function virtualScenarioForecast(m: MatchRow) {
  const scenario = virtualScenarioForMatch(m);
  const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
  const events = virtualScenarioToScriptedEvents(scenario, duration);
  const goals = virtualScoreAt(scenario, duration);
  const firstHalf = events.filter(e => e.type === "goal" && e.minute <= 45);
  return {
    matchId: m.id,
    finalHomeScore: goals.home,
    finalAwayScore: goals.away,
    htHomeScore: firstHalf.filter(e => e.team === "home").length,
    htAwayScore: firstHalf.filter(e => e.team === "away").length,
    isLocked: Boolean(m.scenarioLocked && Array.isArray(m.scriptedEvents)),
    events,
  };
}

export function virtualScoreAt(
  scenario: readonly VirtualPlannedEvent[],
  elapsedSeconds: number,
): { home: number; away: number } {
  let home = 0;
  let away = 0;
  for (const e of scenario) {
    if (e.atSecond > elapsedSeconds) break;
    if (e.type !== "goal") continue;
    if (e.team === "home") home++;
    else away++;
  }
  return { home, away };
}

/** Only the unplayed part may change; a target below the current score is invalid. */
export function forcedVirtualScenario(
  m: MatchRow, home: number, away: number, now: number, nonce: number,
): VirtualPlannedEvent[] | null {
  if (!Number.isInteger(home) || !Number.isInteger(away) || home < 0 || away < 0 || home > 9 || away > 9) return null;
  const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
  const live = m.status === "live";
  if (live && !Array.isArray(m.scriptedEvents)) return null;
  const elapsed = live ? virtualElapsedSeconds(m.startsAt.getTime(), now, duration) : 0;
  if (live && elapsed >= duration) return null;
  const prior = live ? plannedScenarioOf(m).filter(e => e.atSecond <= elapsed) : [];
  const current = virtualScoreAt(prior, elapsed);
  if (current.home < (m.homeScore ?? 0) || current.away < (m.awayScore ?? 0)) return null;
  if (home < current.home || away < current.away) return null;
  const remaining = (home - current.home) + (away - current.away);
  const firstSecond = live ? Math.floor(elapsed) + 1 : Math.min(4, duration - 1);
  const available = duration - firstSecond;
  if (remaining > available) return null;
  const rng = createServerRng(`admin-force-score|${m.id}|${home}|${away}|${nonce}`);
  const slots = Array.from({ length: available }, (_, i) => firstSecond + i);
  // Forcing goals must not remove future cards from a legacy scripted plan.
  const futureCards = Array.isArray(m.scriptedEvents)
    ? plannedScenarioOf(m).filter(e => e.type === "red_card" && (!live || e.atSecond > elapsed))
    : [];
  const next = [...prior, ...futureCards];
  const append = (team: "home" | "away") => {
    const index = Math.floor(rng() * slots.length);
    const [atSecond] = slots.splice(index, 1);
    const player = pickScorerName(team === "home" ? m.homeTeam : m.awayTeam, Math.floor(rng() * 1_000_000));
    next.push({ type: "goal", team, atSecond, ...(player ? { player } : {}) });
  };
  for (let i = current.home; i < home; i++) append("home");
  for (let i = current.away; i < away; i++) append("away");
  return next.sort((a, b) => a.atSecond - b.atSecond);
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
        type: e.type,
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
    redHome: events.filter(e => e.type === "red_card" && e.team === "home").length,
    redAway: events.filter(e => e.type === "red_card" && e.team === "away").length,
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
    scriptedEvents: virtualScenarioToScriptedEvents(scenario, resolveVirtualDurationSeconds(m.virtualDurationSeconds)),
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
