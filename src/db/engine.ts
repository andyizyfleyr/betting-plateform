import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureSeeded } from "@/db/seed";
import { settlePendingCombos } from "@/lib/combo";
import { settleMatchesBetsBatch } from "@/lib/settle";
import {
  adminSettings,
  appUser,
  bets,
  comboBets,
  matches,
  type MatchRow,
} from "@/db/schema";
import {
  expectedGoals,
  hashString,
  liveOddsFor,
  minuteGoalShare,
  oddsFor,
  pickScorerName,
  teamStrength,
} from "@/db/fixtures";
import {
  computeUserPatternRiskWeights,
  getGlobalHouseHealth,
} from "@/lib/house-brain";
import {
  ensureMatchStoreHydrated,
  getCachedActiveVirtualMatches,
  getCachedMatchById,
  getCachedPendingBookForMatches,
  invalidateAllActiveCaches,
  removeCachedMatch,
  upsertCachedMatches,
} from "@/lib/active-state-cache";
import { minuteNumber } from "@/lib/markets";
import { buildServerClockAnchor, virtualClockFromStep } from "@/lib/live-clock";
import {
  VIRTUAL_BATCH_SIZE,
  VIRTUAL_CONCURRENT_LIVE,
  VIRTUAL_MATCH_DURATION_MS,
  VIRTUAL_MATCH_SECONDS,
  VIRTUAL_UPCOMING_DISPLAY_LIMIT,
  isVirtualSlotStart,
  isCurrentVirtualSchedule,
  virtualElapsedSeconds,
  virtualSlotIndex,
  virtualSlotStart,
  resolveVirtualDurationSeconds,
} from "@/lib/virtual-match";
import {
  buildVirtualScenario,
  kickOffVirtualMatch,
  stepVirtualMatchInMemory,
  virtualOpeningOdds,
  virtualScenarioForMatch,
  virtualScenarioForecast,
  virtualScenarioToScriptedEvents,
  forcedVirtualScenario,
  plannedScenarioOf,
} from "@/db/virtual-sim";
import { fullHydrationColumns } from "@/lib/match-hydration-projection";
import { ensureMlLoaded, recordMatchesFinishedBatchMl } from "@/lib/ml-engine";
import { createServerRng, hmacUint32 } from "@/lib/server-rng";
import {
  teamLogo,
  virtualClubNames,
  virtualTeamAliases,
  virtualTeamIdentity,
} from "@/lib/team-logos";
import {
  planVirtualQueue,
  sharesVirtualTeam,
  virtualPairKey,
  coprimeStride,
  buildVirtualFixturePool,
  VIRTUAL_REMATCH_GAP_MS,
  virtualMaxLive,
  virtualKickoffGapMs,
  type VirtualFixtureWindow,
} from "@/lib/virtual-fixtures";
import {
  claimVirtualKickoff,
  VIRTUAL_SCHEDULE_LOCK,
} from "@/db/virtual-kickoff";

/** Suspension brève du marché après un but (~2,2 s). */
const GOAL_SUSPEND_MS = 2_200;
const TICK_THROTTLE_MS = 2_400;
/** Transition courte entre la fin d'un match et le coup d'envoi planifié du suivant sur un même canal. */
const INTER_MATCH_GAP_MS = 3_000;

/**
 * Rythme des matchs :
 * - Matchs virtuels automatiques (`source = "virtual"`) : 5 minutes réelles,
 *   50 créneaux régulièrement répartis par journée UTC, chrono mm:ss.
 *   Les lignes existantes conservent leur durée persistée.
 * - Matchs manuels créés par l'admin (`source = "manual"`) : rythme réel confortable (40 s / min)
 *   pour laisser le pilotage complet à l'administrateur.
 */
export const MANUAL_MINUTE_REAL_MS = 40_000;
// Conservés uniquement pour l'horloge des matchs réels pilotés par l'admin.
export const VIRTUAL_STEP_MIN_MS = 6_240;
export const VIRTUAL_STEP_MAX_MS = 6_400;
const TOTAL_CLOCK_STEPS = 95;

/** Le nouvel espacement de 28 min 48 s garantit un seul direct à la fois. */
export function concurrentLiveVirtual(): number {
  return Math.max(1, VIRTUAL_CONCURRENT_LIVE);
}

const MATCH_REGIMES = [
  "balanced",
  "tactical_lock",
  "high_tempo",
  "underdog_ambush",
  "favorite_surge",
  "late_drama",
] as const;

interface FixtureTemplate {
  league: string;
  home: string;
  away: string;
}

/** Affiches historiques, complétées par une coupe virtuelle de clubs variés. */
const CLASSIC_FIXTURES: FixtureTemplate[] = [
  { league: "Ligue 1", home: "Marseille", away: "Paris SG" },
  { league: "Premier League", home: "Chelsea", away: "Arsenal" },
  { league: "Ligue des Champions", home: "Bayern Munich", away: "Real Madrid" },
  { league: "Premier League", home: "Liverpool", away: "Manchester City" },
  { league: "Liga", home: "Atlético Madrid", away: "FC Barcelone" },
  { league: "Serie A", home: "Juventus", away: "Inter Milan" },
  { league: "Bundesliga", home: "Dortmund", away: "Leverkusen" },
  { league: "Ligue 1", home: "Lyon", away: "Monaco" },
  { league: "Serie A", home: "AC Milan", away: "Naples" },
  { league: "Liga", home: "Real Betis", away: "Villarreal" },
  { league: "Premier League", home: "Newcastle", away: "Aston Villa" },
  { league: "Ligue 1", home: "Nice", away: "Lille" },
  { league: "Ligue des Champions", home: "Inter Milan", away: "Paris SG" },
  { league: "Premier League", home: "Manchester United", away: "Tottenham" },
  { league: "Bundesliga", home: "RB Leipzig", away: "Bayern Munich" },
  { league: "Serie A", home: "AS Rome", away: "Atalanta" },
  { league: "Liga", home: "Real Sociedad", away: "Athletic Bilbao" },
  { league: "Ligue 1", home: "Rennes", away: "Lens" },
  { league: "Ligue des Champions", home: "FC Barcelone", away: "Liverpool" },
  { league: "Premier League", home: "Bournemouth", away: "Brighton" },
  { league: "Bundesliga", home: "Stuttgart", away: "Eintracht Francfort" },
  { league: "Serie A", home: "Fiorentina", away: "Latium" },
  { league: "Ligue 1", home: "Toulouse", away: "Strasbourg" },
  { league: "Liga", home: "Valence", away: "FC Séville" },
  { league: "Ligue 1", home: "Brest", away: "Paris SG" },
  { league: "Premier League", home: "Everton", away: "Liverpool" },
  { league: "Liga", home: "Getafe", away: "Real Madrid" },
  { league: "Bundesliga", home: "Augsbourg", away: "Bayern Munich" },
  { league: "Serie A", home: "Bologne", away: "AC Milan" },
  { league: "Premier League", home: "Crystal Palace", away: "Chelsea" },
  { league: "Ligue des Champions", home: "Sporting CP", away: "Arsenal" },
  { league: "Liga", home: "Gérone", away: "Atlético Madrid" },
  { league: "Serie A", home: "Turin", away: "Naples" },
  { league: "Bundesliga", home: "Fribourg", away: "Dortmund" },
  { league: "Ligue 1", home: "Reims", away: "Marseille" },
  {
    league: "Ligue des Champions",
    home: "PSV Eindhoven",
    away: "Manchester City",
  },
];

const FIXTURE_POOL = buildVirtualFixturePool(
  CLASSIC_FIXTURES,
  virtualClubNames(),
);

/**
 * Oriente une affiche Domicile / Extérieur sans aucun biais exploitable :
 * alterne dynamiquement les favoris à domicile et les favoris en déplacement
 * pour maintenir une parité ~50/50 dans la file active.
 */
export function orientFixtureBalanced(
  fx: FixtureTemplate,
  seedTag: string,
  currentNetHomeStronger: number,
): FixtureTemplate {
  const sA = teamStrength(fx.home);
  const sB = teamStrength(fx.away);
  const rng = createServerRng(`orient|${seedTag}|${fx.home}|${fx.away}`);

  if (Math.abs(sA - sB) <= 1) {
    return rng() < 0.5
      ? fx
      : { league: fx.league, home: fx.away, away: fx.home };
  }

  const stronger = sA > sB ? fx.home : fx.away;
  const weaker = sA > sB ? fx.away : fx.home;

  // Si la file a déjà plus de favoris à domicile, place le club le plus fort à l'extérieur (et inversement)
  let putStrongerAway: boolean;
  if (currentNetHomeStronger >= 1) {
    putStrongerAway = rng() < 0.82;
  } else if (currentNetHomeStronger <= -1) {
    putStrongerAway = rng() < 0.18;
  } else {
    putStrongerAway = rng() < 0.54;
  }

  return putStrongerAway
    ? { league: fx.league, home: weaker, away: stronger }
    : { league: fx.league, home: stronger, away: weaker };
}

let lastTick = 0;
let inFlight: Promise<void> | null = null;

/** Pas d'horloge (ms par minute simulée) propre à chaque match. */
export function stepMsForMatch(
  matchId: number,
  source?: string | null,
): number {
  if (source === "manual") return MANUAL_MINUTE_REAL_MS;
  const h = hashString(`virt-tempo|${matchId}`);
  const span = VIRTUAL_STEP_MAX_MS - VIRTUAL_STEP_MIN_MS;
  return VIRTUAL_STEP_MIN_MS + (h % (span + 1));
}

/**
 * Durée totale canonique d'un match (ms) du coup d'envoi au coup de sifflet final.
 * Les nouveaux matchs virtuels durent 300 s ; les anciennes lignes conservent leur durée enregistrée.
 */
export function matchDurationMs(
  matchId: number,
  source?: string | null,
  virtualDurationSeconds?: number | null,
): number {
  if (source !== "manual") {
    return resolveVirtualDurationSeconds(virtualDurationSeconds) * 1_000;
  }
  return TOTAL_CLOCK_STEPS * stepMsForMatch(matchId, source);
}

/** Une ligne virtuelle créée avant la persistance du plan n'a pas de chronologie. */
function isUnplannedLegacyVirtual(
  m: Pick<MatchRow, "source" | "scriptedEvents">,
): boolean {
  return m.source === "virtual" && !Array.isArray(m.scriptedEvents);
}

/**
 * Durée effective d'une ligne : durée persistée pour les virtuels planifiés, ancienne
 * durée (95 pas) uniquement pour les rares lignes de transition sans plan.
 */
function effectiveMatchDurationMs(
  m: Pick<MatchRow, "id" | "source" | "startsAt" | "scriptedEvents" | "virtualDurationSeconds">,
): number {
  if (isUnplannedLegacyVirtual(m)) {
    return TOTAL_CLOCK_STEPS * stepMsForMatch(m.id, "virtual");
  }
  return matchDurationMs(m.id, m.source, m.virtualDurationSeconds);
}

function expectedMatchEndMs(
  m: Pick<MatchRow, "id" | "source" | "startsAt" | "scriptedEvents" | "virtualDurationSeconds">,
  now: number,
): number {
  return Math.max(
    now + 2_000,
    m.startsAt.getTime() + effectiveMatchDurationMs(m),
  );
}

/**
 * Calcule une heure de coup d'envoi cohérente avec une minute de jeu cible
 * (en tenant compte du temps additionnel 1re MT + pause mi-temps).
 */
export function backdateStartsAtForMinute(
  targetMinute: number,
  now = Date.now(),
  source: string | null = "manual",
  matchId = 1,
): Date {
  const m = Math.max(1, Math.min(90, Math.floor(targetMinute)));
  const step = m <= 45 ? m : m + 3;
  const stepMs = stepMsForMatch(matchId, source);
  return new Date(now - (step - 1) * stepMs);
}

interface ClockState {
  minuteLabel: string;
  gameMinute: number;
  phase: "1H" | "1H_STOPPAGE" | "HT" | "2H" | "2H_STOPPAGE" | "FT";
}

export function computeClockState(
  startsAtMs: number,
  now: number,
  stepMs: number,
): ClockState {
  const elapsedMs = Math.max(0, now - startsAtMs);
  const step = Math.floor(elapsedMs / stepMs) + 1;

  // Grille horaire partagée avec les horloges clientes web + mobile : le libellé publié
  // par l'API et celui affiché sur le téléphone basculent au même pas.
  const grid = virtualClockFromStep(step);
  return {
    minuteLabel: grid.display,
    gameMinute: grid.gameMinute,
    phase: grid.phase,
  };
}

/**
 * Replace proprement un match `live` excédentaire dans la file d'attente `upcoming`
 * afin de garantir qu'un seul match soit en direct à la fois.
 */
async function demoteLiveMatchToUpcoming(
  m: MatchRow,
  targetStartsAt: Date,
): Promise<MatchRow> {
  const hasCustom = m.source === "manual" && m.markets && m.markets.length > 0;
  const preOdds = hasCustom
    ? { oddsHome: m.oddsHome, oddsDraw: m.oddsDraw, oddsAway: m.oddsAway }
    : oddsFor(m.homeTeam, m.awayTeam, {
        homeForm: m.homeForm ?? 1,
        awayForm: m.awayForm ?? 1,
      });

  const homeLogo = teamLogo(m.homeTeam) || m.homeLogo;
  const awayLogo = teamLogo(m.awayTeam) || m.awayLogo;

  const [updated] = await db
    .update(matches)
    .set({
      status: "upcoming",
      homeScore: null,
      awayScore: null,
      minute: null,
      redHome: 0,
      redAway: 0,
      events: [],
      tickHistory: [],
      suspended: false,
      lastGoalAt: null,
      startsAt: targetStartsAt,
      oddsHome: preOdds.oddsHome,
      oddsDraw: preOdds.oddsDraw,
      oddsAway: preOdds.oddsAway,
      homeLogo,
      awayLogo,
    })
    .where(eq(matches.id, m.id))
    .returning();

  return (
    updated ?? {
      ...m,
      status: "upcoming",
      homeScore: null,
      awayScore: null,
      minute: null,
      redHome: 0,
      redAway: 0,
      events: [],
      tickHistory: [],
      suspended: false,
      lastGoalAt: null,
      startsAt: targetStartsAt,
      oddsHome: preOdds.oddsHome,
      oddsDraw: preOdds.oddsDraw,
      oddsAway: preOdds.oddsAway,
      homeLogo,
      awayLogo,
    }
  );
}

/**
 * Utilisé par l'API Admin lorsqu'un match VIRTUEL est lancé ou rouvert en direct :
 * garantit un plafond propre de `concurrentLiveVirtual()` matchs virtuels simultanés.
 * Les matchs RÉELS (`source = "manual"`) sont 100 % indépendants.
 */
export async function demoteOtherLiveMatches(
  keepMatchId: number,
  now = Date.now(),
): Promise<void> {
  const [keepMatch] = await db
    .select(fullHydrationColumns)
    .from(matches)
    .where(eq(matches.id, keepMatchId));
  if (!keepMatch || keepMatch.source === "manual") return;

  const others = await db
    .select(fullHydrationColumns)
    .from(matches)
    .where(
      and(
        eq(matches.status, "live"),
        eq(matches.source, "virtual"),
        ne(matches.id, keepMatchId),
      ),
    );

  const maxOthers = Math.max(0, concurrentLiveVirtual() - 1);
  if (others.length <= maxOthers) return;

  others.sort(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id - b.id,
  );
  const toDemote = others.slice(maxOthers);
  let cursorMs = expectedMatchEndMs(keepMatch, now) + INTER_MATCH_GAP_MS;

  for (const extra of toDemote) {
    const demoted = await demoteLiveMatchToUpcoming(extra, new Date(cursorMs));
    upsertCachedMatches([demoted]);
    cursorMs += effectiveMatchDurationMs(extra) + INTER_MATCH_GAP_MS;
  }
}

let lastMilestoneDetected = false;
export function consumeRecentEngineMilestone(): boolean {
  const v = lastMilestoneDetected;
  lastMilestoneDetected = false;
  return v;
}

export async function runLiveEngine(): Promise<void> {
  await ensureSeeded();

  const now = Date.now();
  if (now - lastTick < TICK_THROTTLE_MS) {
    if (inFlight) await inFlight;
    return;
  }
  if (inFlight) {
    await inFlight;
    return;
  }

  lastTick = now;
  inFlight = executeTick(now).finally(() => {
    inFlight = null;
  });
  await inFlight;
}

export interface PendingMatchTicket {
  market: string;
  selection: string;
  stake: number;
  odds: number;
  riskWeight: number;
}

interface MatchBookPressure {
  tickets: PendingMatchTicket[];
  houseTightness: number;
}

/** Les mises et l'exposition ne modifient pas les probabilités de buts.
 * Les scénarios administrateur et le RNG nécessitent une revue distincte.
 */
export function computeDynamicStepTilts(
  _pressure: MatchBookPressure,
  _home: number,
  _away: number,
  _minute: number,
  _baseLambdaH: number,
  _baseLambdaA: number,
  _eventsSoFar?: Array<{ type: string; team: string; minute: number }>,
): { hTilt: number; aTilt: number } {
  // Découplage strict pour l'équité sportive et l'indépendance RNG :
  // La neutralité de cette fonction ne constitue pas une certification RNG.
  return { hTilt: 1, aTilt: 1 };
}

export function regimeFactors(
  regime: string | null | undefined,
  minute: number,
  lambdaHome: number,
  lambdaAway: number,
): { hMult: number; aMult: number } {
  const homeIsFav = lambdaHome >= lambdaAway;
  switch (regime) {
    case "tactical_lock":
      return { hMult: 0.85, aMult: 0.85 };
    case "high_tempo":
      return { hMult: 1.15, aMult: 1.15 };
    case "underdog_ambush":
      return homeIsFav
        ? { hMult: 0.89, aMult: 1.11 }
        : { hMult: 1.11, aMult: 0.89 };
    case "favorite_surge":
      return homeIsFav
        ? { hMult: 1.12, aMult: 0.88 }
        : { hMult: 0.88, aMult: 1.12 };
    case "late_drama":
      return minute >= 61
        ? { hMult: 1.21, aMult: 1.21 }
        : { hMult: 0.87, aMult: 0.87 };
    default:
      return { hMult: 1, aMult: 1 };
  }
}

let cachedLiveSim: { enabled: boolean; ts: number } | null = null;
const LIVE_SIM_CACHE_TTL_MS = 5 * 60_000;

export function invalidateLiveSimCache() {
  cachedLiveSim = null;
}

async function isLiveSimEnabled(): Promise<boolean> {
  const now = Date.now();
  if (cachedLiveSim && now - cachedLiveSim.ts < LIVE_SIM_CACHE_TTL_MS) {
    return cachedLiveSim.enabled;
  }
  const [user] = await db
    .select({ liveSim: appUser.liveSim })
    .from(appUser)
    .where(eq(appUser.id, 1))
    .limit(1);
  const enabled = user ? Boolean(user.liveSim) : true;
  cachedLiveSim = { enabled, ts: now };
  return enabled;
}

function isDbMilestoneTransition(
  prev: MatchRow,
  next: MatchRow,
  hasPendingTicketsOnMatch: boolean,
): boolean {
  if (prev.status !== next.status) return true; // Coup d'envoi ou fin du match
  if ((prev.homeScore ?? 0) !== (next.homeScore ?? 0)) return true; // But domicile
  if ((prev.awayScore ?? 0) !== (next.awayScore ?? 0)) return true; // But extérieur
  if ((prev.redHome ?? 0) !== (next.redHome ?? 0)) return true; // Carton rouge
  if ((prev.redAway ?? 0) !== (next.redAway ?? 0)) return true; // Carton rouge
  if ((prev.events?.length ?? 0) !== (next.events?.length ?? 0)) return true;
  if (hasPendingTicketsOnMatch) {
    // Règlement anticipé mi-temps : persiste le franchissement de la pause si des paris sont ouverts
    const prevHt = prev.minute === "MT" || minuteNumber(prev.minute) >= 46;
    const nextHt = next.minute === "MT" || minuteNumber(next.minute) >= 46;
    if (!prevHt && nextHt) return true;
  }
  return false;
}

async function executeTick(now: number): Promise<void> {
  if (!(await isLiveSimEnabled())) return;

  await ensureMlLoaded();
  await ensureMatchStoreHydrated();

  // `ensureActiveSchedule` lit directement le store mémoire (0 `SELECT` SQL à chaque tick)
  const openMatches = await ensureActiveSchedule(now);
  if (openMatches.length === 0) return;

  const openIds = openMatches.map((m) => m.id);
  const { sportTickets, comboTickets } =
    await getCachedPendingBookForMatches(openIds);
  const hasAnyExposure = sportTickets.length > 0 || comboTickets.length > 0;

  const betsByMatch = new Map<number, PendingMatchTicket[]>();
  for (const b of sportTickets) {
    const arr = betsByMatch.get(b.matchId) ?? [];
    arr.push({
      market: b.market,
      selection: b.selection,
      stake: b.stake,
      odds: b.odds,
      riskWeight: 1,
    });
    betsByMatch.set(b.matchId, arr);
  }
  for (const cb of comboTickets) {
    const arr = betsByMatch.get(cb.matchId) ?? [];
    arr.push({
      market: cb.market,
      selection: cb.selection,
      stake: cb.stake,
      odds: cb.odds,
      riskWeight: 1,
    });
    betsByMatch.set(cb.matchId, arr);
  }

  const pressureFor = (_m: MatchRow): MatchBookPressure => ({
    tickets: [],
    houseTightness: 1,
  });

  const liveMatches = openMatches.filter((m) => m.status === "live");
  const upcomingMatches = openMatches.filter((m) => m.status === "upcoming");
  let lastCompletedEndMs = 0;

  // Séparation stricte :
  // - `ramDirtyRows` : mis à jour immédiatement en RAM (horloge virtuelle continue, cotes contextuelles) -> 0 SQL
  // - `dbMilestoneRows` : persisté dans Neon UNIQUEMENT sur jalon réel (coup d'envoi, but, rouge, mi-temps avec pari, fin)
  const ramDirtyRows = new Map<number, MatchRow>();
  const dbMilestoneRows = new Map<number, MatchRow>();
  const finishedRows: MatchRow[] = [];

  const recordStepResult = (
    prevRow: MatchRow,
    res: { changed: boolean; finished: boolean; row: MatchRow },
  ) => {
    if (res.changed) {
      ramDirtyRows.set(res.row.id, res.row);
      const hasBetsOnMatch = (betsByMatch.get(res.row.id)?.length ?? 0) > 0;
      if (isDbMilestoneTransition(prevRow, res.row, hasBetsOnMatch)) {
        dbMilestoneRows.set(res.row.id, res.row);
      }
    }
    if (res.finished) {
      dbMilestoneRows.set(res.row.id, res.row);
      finishedRows.push(res.row);
      const dur = effectiveMatchDurationMs(res.row);
      lastCompletedEndMs = Math.max(
        lastCompletedEndMs,
        res.row.startsAt.getTime() + dur,
      );
    }
  };

  // 1. Clôture d'abord en mémoire tout match live dont le temps réglementaire est écoulé.
  //    - virtuel planifié : durée persistée, clôture par `stepVirtualMatchInMemory` ;
  //    - réel : horloge de match classique ;
  //    - lignes virtuelles de transition sans plan : ancien moteur, le temps qu'elles sortent.
  const stillLive: MatchRow[] = [];
  for (const m of liveMatches) {
    const legacyVirtual = isUnplannedLegacyVirtual(m);
    const matchVirtualDuration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
    const virtualOver =
      virtualElapsedSeconds(m.startsAt.getTime(), now, matchVirtualDuration) >=
      matchVirtualDuration;
    const clockOver =
      m.source === "virtual" && !legacyVirtual
        ? virtualOver
        : computeClockState(
            m.startsAt.getTime(),
            now,
            stepMsForMatch(m.id, m.source),
          ).phase === "FT";
    if (clockOver) {
      recordStepResult(
        m,
        m.source === "virtual" && !legacyVirtual
          ? stepVirtualMatchInMemory(m, now)
          : stepLiveInMemory(m, now, pressureFor(m)),
      );
    } else {
      stillLive.push(m);
    }
  }

  // 2. Plafond d'un direct virtuel : les extras sont repoussés sans perdre leurs paris.
  stillLive.sort((a, b) => {
    const betsDiff =
      (betsByMatch.get(b.id)?.length ?? 0) -
      (betsByMatch.get(a.id)?.length ?? 0);
    if (betsDiff !== 0) return betsDiff;
    return a.startsAt.getTime() - b.startsAt.getTime() || a.id - b.id;
  });

  const keptLive = stillLive.slice(0, concurrentLiveVirtual());
  if (stillLive.length > concurrentLiveVirtual()) {
    let deferCursor =
      Math.max(...keptLive.map((lm) => expectedMatchEndMs(lm, now))) +
      INTER_MATCH_GAP_MS;
    for (const extra of stillLive.slice(concurrentLiveVirtual())) {
      const demoted = await demoteLiveMatchToUpcoming(
        extra,
        new Date(deferCursor),
      );
      ramDirtyRows.set(demoted.id, demoted);
      upcomingMatches.push(demoted);
      deferCursor += effectiveMatchDurationMs(extra) + INTER_MATCH_GAP_MS;
    }
  }

  // 3. Fait progresser en mémoire tous les matchs virtuels actuellement en direct.
  let activeLives: MatchRow[] = [];
  for (const lm of keptLive) {
    const res = stepVirtualOrReal(lm, now);
    recordStepResult(lm, res);
    if (!res.finished) {
      activeLives.push(res.row);
    }
  }

  // 4. Coup d'envoi : le match du créneau part dans ce tick, et uniquement
  //    lorsque son heure prévue est atteinte. Un créneau dont la durée est déjà
  //    écoulée n'est jamais lancé avec du retard : il sera recyclé.
  let slotsToStart = concurrentLiveVirtual() - activeLives.length;
  const claimedRetry = new Set<number>();
  let staleUpcoming = false;
  while (slotsToStart > 0) {
    const due = upcomingMatches.filter(
      (m) => m.source === "virtual" && m.startsAt.getTime() <= now,
    );
    if (due.some(
      (m) =>
        m.startsAt.getTime() +
          resolveVirtualDurationSeconds(m.virtualDurationSeconds) * 1_000 <=
        now,
    )) {
      staleUpcoming = true;
    }
    const nextDue = due
      .filter(
        (m) =>
          m.startsAt.getTime() +
            resolveVirtualDurationSeconds(m.virtualDurationSeconds) * 1_000 >
          now,
      )
      .sort(
        (a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id - b.id,
      )[0];
    if (!nextDue) break;
    // Le plan est relu et écrit sous verrou avec le passage en direct :
    // un scénario verrouillé ne peut pas être remplacé par un tick périmé.
    let claimed: MatchRow | null = null;
    try {
      claimed = await claimVirtualKickoff(nextDue, now);
    } catch {
      claimed = null;
    }
    if (!claimed) {
      // Créneau bloqué (verrou, plafond de directs, revanche récente, créneau
      // expiré) : on passe au candidat suivant au lieu de geler le tick.
      claimedRetry.add(nextDue.id);
      const blocked = upcomingMatches.findIndex((u) => u.id === nextDue.id);
      if (blocked >= 0) upcomingMatches.splice(blocked, 1);
      if (upcomingMatches.every((u) => claimedRetry.has(u.id))) break;
      continue;
    }
    claimedRetry.delete(nextDue.id);
    const index = upcomingMatches.findIndex((u) => u.id === nextDue.id);
    if (index >= 0) upcomingMatches.splice(index, 1);
    const started = startVirtualMatch(claimed, virtualScenarioForMatch(claimed));
    recordStepResult(claimed, started);
    if (!started.finished) activeLives.push(started.row);
    slotsToStart--;
  }

  // Met à jour immédiatement la RAM pour tous les matchs ayant avancé
  if (ramDirtyRows.size > 0) {
    upsertCachedMatches([...ramDirtyRows.values()]);
  }

  // Écriture SQL unique groupée UNIQUEMENT pour les jalons réels (coup d'envoi, but, fin)
  if (dbMilestoneRows.size > 0 || finishedRows.length > 0) {
    lastMilestoneDetected = true;
    await flushMatchUpdatesBatch(
      [...dbMilestoneRows.values()],
      finishedRows,
      now,
    );
  }

  // 5. Grille : maintient 10 matchs à venir en réserve pour l'affichage joueur.
  const queuedVirtual = upcomingMatches.filter(
    (m) => m.source === "virtual",
  ).length;
  if (queuedVirtual < VIRTUAL_UPCOMING_DISPLAY_LIMIT || staleUpcoming) {
    await ensureActiveSchedule(now);
  }

  if ((finishedRows.length > 0 || lastCompletedEndMs > 0) && hasAnyExposure) {
    await settlePendingCombos();
  }
}

/**
 * Grille des matchs virtuels.
 *
 * Les nouveaux matchs durent 5 minutes ; un match part toutes les 28 min 48 s,
 * aligné sur la journée UTC. 50 créneaux × 28 min 48 s = exactement 24 h.
 * Dix places à venir sont préprogrammées (le créneau courant compte s'il est encore à venir).
 * Les lignes déjà engagées par un pari ne sont jamais recyclées : leur créneau,
 * durée et affiche restent intacts pendant la transition de cadence.
 */
const VIRTUAL_GRID_AHEAD_SLOTS = VIRTUAL_UPCOMING_DISPLAY_LIMIT;

export async function ensureActiveSchedule(now: number): Promise<MatchRow[]> {
  await ensureMatchStoreHydrated();
  const activeVirtual = getCachedActiveVirtualMatches();
  const nowSlot = virtualSlotIndex(now);

  const rowsBySlot = new Map<number, MatchRow[]>();
  const offGrid: MatchRow[] = [];
  for (const m of activeVirtual) {
    const startMs = m.startsAt.getTime();
    if (m.status === "live") {
      const slot =
        resolveVirtualDurationSeconds(m.virtualDurationSeconds) === VIRTUAL_MATCH_SECONDS &&
        isVirtualSlotStart(startMs)
          ? virtualSlotIndex(startMs)
          : -1;
      // Même une ligne live hors grille (ancien moteur) doit réserver ses deux
      // équipes : c'est cette omission qui a produit deux matchs simultanés avec
      // les mêmes équipes lors de la transition.
      rowsBySlot.set(slot, [...(rowsBySlot.get(slot) ?? []), m]);
      continue;
    }
    const durationSeconds = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
    // Recycle aussi les matchs planifiés avant le changement de cadence/durée,
    // même si leur ancien horaire tombe par hasard sur la nouvelle grille.
    // Un créneau déjà échu est également recyclé pour éviter un `upcoming` figé.
    // Un ancien scénario verrouillé déplacé sur la grille garde sa durée d'origine :
    // le considérer aligné évite de le déplacer à nouveau indéfiniment.
    if (
      (!isCurrentVirtualSchedule(startMs, durationSeconds) &&
        !(m.scenarioLocked && isVirtualSlotStart(startMs))) ||
      startMs + durationSeconds * 1_000 <= now
    ) {
      offGrid.push(m);
      // Historical-duration rows can start exactly on a new 50/day slot.
      // Reserve that slot too, rather than creating a duplicate kickoff.
      if (isVirtualSlotStart(startMs)) {
        const slot = virtualSlotIndex(startMs);
        rowsBySlot.set(slot, [...(rowsBySlot.get(slot) ?? []), m]);
      }
      continue;
    }
    const slot = virtualSlotIndex(startMs);
    rowsBySlot.set(slot, [...(rowsBySlot.get(slot) ?? []), m]);
  }

  // Ten upcoming rows total: the current slot counts if it is (or can still be)
  // upcoming; otherwise maintain ten future slots beyond the live/elapsed slot.
  const currentSlotStart = virtualSlotStart(nowSlot);
  const currentSlotRows = rowsBySlot.get(nowSlot) ?? [];
  const currentSlotHasUpcoming =
    currentSlotRows.some(
      (m) =>
        m.status === "upcoming" &&
        m.startsAt.getTime() +
          resolveVirtualDurationSeconds(m.virtualDurationSeconds) * 1_000 >
          now,
    ) ||
    (currentSlotRows.length === 0 &&
      currentSlotStart + VIRTUAL_MATCH_DURATION_MS > now);
  const aheadSlots = Math.max(
    0,
    VIRTUAL_GRID_AHEAD_SLOTS - (currentSlotHasUpcoming ? 1 : 0),
  );
  const lastSlot = nowSlot + aheadSlots;

  // Créneaux à compléter (le créneau courant compte tant que son match n'est pas fini).
  const needs: number[] = [];
  for (let slot = nowSlot; slot <= lastSlot; slot++) {
    const startMs = virtualSlotStart(slot);
    if (startMs + VIRTUAL_MATCH_DURATION_MS <= now) continue;
    const have = (rowsBySlot.get(slot) ?? []).length;
    for (let i = have; i < VIRTUAL_BATCH_SIZE; i++) needs.push(slot);
  }

  if (needs.length === 0 && offGrid.length === 0) return activeVirtual;

  // Les anciennes lignes mal alignées sont recyclées : toute ligne référencée par
  // un pari simple ou combiné reste intacte ; les autres rejoignent la grille.
  let reusable: MatchRow[] = [];
  if (offGrid.length > 0) {
    const ids = offGrid.map((m) => m.id);
    const withBets = new Set<number>();
    for (const row of await db
      .select({ matchId: bets.matchId })
      .from(bets)
      .where(inArray(bets.matchId, ids))) {
      if (row.matchId != null) withBets.add(row.matchId);
    }
    const comboRows = await db.execute(sql`
      SELECT DISTINCT (leg->>'matchId')::integer AS match_id
      FROM "combo_bets" cb
      CROSS JOIN LATERAL jsonb_array_elements(cb."legs") AS leg
      WHERE leg->>'kind' = 'sport'
        AND leg->>'matchId' IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
    `);
    for (const row of comboRows.rows as Array<{ match_id?: number | string | null }>) {
      if (row.match_id != null) withBets.add(Number(row.match_id));
    }
    reusable = offGrid.filter((m) => !withBets.has(m.id));
  }

  if (needs.length === 0 && reusable.length === 0) return activeVirtual;

  const busyTeams = new Set<string>();
  for (const list of rowsBySlot.values()) {
    for (const m of list) {
      busyTeams.add(virtualTeamIdentity(m.homeTeam));
      busyTeams.add(virtualTeamIdentity(m.awayTeam));
    }
  }
  // Ticketed legacy rows remain unchanged during rollout; reserve their teams too.
  for (const m of offGrid) {
    busyTeams.add(virtualTeamIdentity(m.homeTeam));
    busyTeams.add(virtualTeamIdentity(m.awayTeam));
  }
  const recentFixtures = await db
    .select({ homeTeam: matches.homeTeam, awayTeam: matches.awayTeam })
    .from(matches)
    .where(
      sql`${matches.source} = 'virtual' AND ${matches.status} = 'finished' AND COALESCE(${matches.finishedAt}, ${matches.startsAt} + (${matches.virtualDurationSeconds} * interval '1 second')) >= ${new Date(now - VIRTUAL_REMATCH_GAP_MS - 60 * 60_000)}`,
    );
  const excludedPairs = new Set(
    recentFixtures.map((m) => virtualPairKey(m.homeTeam, m.awayTeam)),
  );

  const pickFixture = (
    seedTag: string,
    net: number,
  ): FixtureTemplate | null => {
    const pool = FIXTURE_POOL;
    const offset = hmacUint32(`grid-offset|${seedTag}`) % pool.length;
    const stride = coprimeStride(
      pool.length,
      hmacUint32(`grid-step|${seedTag}`),
    );
    for (let i = 0; i < pool.length; i++) {
      const raw = pool[(offset + i * stride) % pool.length];
      if (
        busyTeams.has(virtualTeamIdentity(raw.home)) ||
        busyTeams.has(virtualTeamIdentity(raw.away)) ||
        excludedPairs.has(virtualPairKey(raw.home, raw.away))
      ) {
        continue;
      }
      busyTeams.add(virtualTeamIdentity(raw.home));
      busyTeams.add(virtualTeamIdentity(raw.away));
      return orientFixtureBalanced(raw, seedTag, net);
    }
    return null;
  };

  let netHomeStronger = 0;
  const insertRows: Array<typeof matches.$inferInsert> = [];
  const updates: Array<{
    id: number;
    previousStartsAtMs: number;
    fixture: FixtureTemplate;
    startsAtMs: number;
    regime: string;
    homeForm: number;
    awayForm: number;
    odds: { oddsHome: number; oddsDraw: number; oddsAway: number };
  }> = [];

  needs.forEach((slot, idx) => {
    const seedTag = `slot-${slot}-${idx}`;
    const fixture = pickFixture(seedTag, netHomeStronger);
    if (!fixture) return;
    const rng = createServerRng(
      `grid-v5|${slot}|${idx}|${fixture.home}|${fixture.away}`,
    );
    const regime = MATCH_REGIMES[Math.floor(rng() * MATCH_REGIMES.length)];
    const homeForm = Math.round((0.91 + rng() * 0.18) * 100) / 100;
    const awayForm = Math.round((0.91 + rng() * 0.18) * 100) / 100;
    const odds = virtualOpeningOdds(
      fixture.home,
      fixture.away,
      homeForm,
      awayForm,
    );
    const diff = teamStrength(fixture.home) - teamStrength(fixture.away);
    if (diff >= 1) netHomeStronger++;
    else if (diff <= -1) netHomeStronger--;

    const recycled = reusable.shift();
    if (recycled) {
      updates.push({
        id: recycled.id,
        previousStartsAtMs: recycled.startsAt.getTime(),
        fixture,
        startsAtMs: virtualSlotStart(slot),
        regime,
        homeForm,
        awayForm,
        odds,
      });
      return;
    }
    insertRows.push({
      sport: "football",
      league: fixture.league,
      homeTeam: fixture.home,
      awayTeam: fixture.away,
      homeLogo: teamLogo(fixture.home),
      awayLogo: teamLogo(fixture.away),
      homeScore: null,
      awayScore: null,
      status: "upcoming",
      minute: null,
      startsAt: new Date(virtualSlotStart(slot)),
      virtualDurationSeconds: VIRTUAL_MATCH_SECONDS,
      oddsHome: odds.oddsHome,
      oddsDraw: odds.oddsDraw,
      oddsAway: odds.oddsAway,
      openOddsHome: odds.oddsHome,
      openOddsDraw: odds.oddsDraw,
      openOddsAway: odds.oddsAway,
      closeOddsHome: odds.oddsHome,
      closeOddsDraw: odds.oddsDraw,
      closeOddsAway: odds.oddsAway,
      suspended: false,
      redHome: 0,
      redAway: 0,
      events: [],
      tickHistory: [],
      regime,
      homeForm,
      awayForm,
      markets: null,
      source: "virtual",
    });
  });

  // Anciennes lignes non réutilisées : suppression transactionnelle uniquement si
  // elles n'ont aucun pari. Le verrou de ligne empêche un pari simple/combiné de
  // s'attacher entre le contrôle et la suppression.
  const unused = reusable.filter((m) => !updates.some((u) => u.id === m.id));
  const removedIds = new Set<number>();
  for (const old of unused) {
    try {
      const removed = await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${VIRTUAL_SCHEDULE_LOCK})`);
        const [locked] = await tx
          .select({ id: matches.id, scenarioLocked: matches.scenarioLocked })
          .from(matches)
          .where(
            and(
              eq(matches.id, old.id),
              eq(matches.source, "virtual"),
              eq(matches.status, "upcoming"),
              eq(matches.startsAt, old.startsAt),
            ),
          )
          .for("update");
        if (!locked || locked.scenarioLocked) return false;
        const [singleBet] = await tx
          .select({ matchId: bets.matchId })
          .from(bets)
          .where(eq(bets.matchId, old.id))
          .limit(1);
        const comboRefs = await tx.execute(sql`
          SELECT 1
          FROM "combo_bets" cb
          CROSS JOIN LATERAL jsonb_array_elements(cb."legs") AS leg
          WHERE leg->>'kind' = 'sport' AND leg->>'matchId' = ${String(old.id)}
          LIMIT 1
        `);
        if (singleBet || comboRefs.rows.length > 0) return false;
        await tx
          .delete(matches)
          .where(
            and(
              eq(matches.id, old.id),
              eq(matches.source, "virtual"),
              eq(matches.status, "upcoming"),
              eq(matches.startsAt, old.startsAt),
            ),
          );
        return true;
      });
      if (removed) {
        removedIds.add(old.id);
        removeCachedMatch(old.id);
      }
    } catch {
      /* Réessayé au prochain tick ; aucune ligne référencée n'est supprimée. */
    }
  }

  let created: MatchRow[] = [];
  const touched: MatchRow[] = [];
  if (insertRows.length > 0) {
    const insertedRows = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${VIRTUAL_SCHEDULE_LOCK})`,
      );
      // Deux instances peuvent viser le même créneau : on recompte sous verrou pour
      // ne jamais dépasser 1 match par créneau (donc 50 par journée UTC).
      const slotStarts = [
        ...new Set(insertRows.map((r) => (r.startsAt as Date).getTime())),
      ];
      const taken = await tx
        .select({
          startsAt: matches.startsAt,
          count: sql<number>`count(*)::int`,
        })
        .from(matches)
        .where(
          sql`${matches.source} = 'virtual' AND ${matches.status} IN ('live','upcoming') AND ${matches.startsAt} IN (${sql.join(
            slotStarts.map((ms) => sql`${new Date(ms)}`),
            sql`, `,
          )})`,
        )
        .groupBy(matches.startsAt);
      const used = new Map<number, number>(
        taken.map((t) => [t.startsAt.getTime(), Number(t.count) || 0]),
      );
      const accepted = insertRows.filter((r) => {
        const ms = (r.startsAt as Date).getTime();
        const n = used.get(ms) ?? 0;
        if (n >= VIRTUAL_BATCH_SIZE) return false;
        used.set(ms, n + 1);
        return true;
      });
      if (accepted.length === 0) return [];
      const inserted = await tx.insert(matches).values(accepted).returning();
      const [setting] = await tx.select({ value: adminSettings.value }).from(adminSettings).where(eq(adminSettings.settingKey, "scenario_mode"));
      const modeLocked = (setting?.value as { mode?: string } | undefined)?.mode === "locked";
      const lockedRows: MatchRow[] = [];
      for (const row of inserted) {
        const scriptedEvents = virtualScenarioToScriptedEvents(virtualScenarioForMatch(row), resolveVirtualDurationSeconds(row.virtualDurationSeconds));
        const [locked] = await tx.update(matches).set({ scenarioLocked: modeLocked, scriptedEvents }).where(eq(matches.id, row.id)).returning();
        lockedRows.push(locked);
      }
      return lockedRows;
    });
    created = insertedRows;
  }
  for (const u of updates) {
    try {
      const row = await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${VIRTUAL_SCHEDULE_LOCK})`);
        const [locked] = await tx
          .select({ id: matches.id, scenarioLocked: matches.scenarioLocked })
          .from(matches)
          .where(
            and(
              eq(matches.id, u.id),
              eq(matches.source, "virtual"),
              eq(matches.status, "upcoming"),
              eq(matches.startsAt, new Date(u.previousStartsAtMs)),
            ),
          )
          .for("update");
        if (!locked) return null;

        // Another live/upcoming row may have claimed this slot since planning.
        const [slotTaken] = await tx
          .select({ id: matches.id })
          .from(matches)
          .where(
            and(
              eq(matches.source, "virtual"),
              ne(matches.id, u.id),
              ne(matches.status, "finished"),
              eq(matches.startsAt, new Date(u.startsAtMs)),
            ),
          )
          .limit(1);
        if (slotTaken) return null;

        // Betting endpoints take FOR SHARE on the match row before inserting a
        // ticket. With this FOR UPDATE lock, a just-committed ticket is visible
        // here and the programmed fixture is left completely untouched.
        const [singleBet] = await tx
          .select({ matchId: bets.matchId })
          .from(bets)
          .where(eq(bets.matchId, u.id))
          .limit(1);
        const comboRefs = await tx.execute(sql`
          SELECT 1
          FROM "combo_bets" cb
          CROSS JOIN LATERAL jsonb_array_elements(cb."legs") AS leg
          WHERE leg->>'kind' = 'sport' AND leg->>'matchId' = ${String(u.id)}
          LIMIT 1
        `);
        if (singleBet || comboRefs.rows.length > 0) return null;

        if (locked.scenarioLocked) {
          // Move an expired/off-grid locked fixture without replacing its teams or plan.
          const [moved] = await tx.update(matches).set({ startsAt: new Date(u.startsAtMs) })
            .where(and(eq(matches.id, u.id), eq(matches.status, "upcoming"))).returning();
          return moved ?? null;
        }
        const [updated] = await tx
          .update(matches)
          .set({
            league: u.fixture.league,
            homeTeam: u.fixture.home,
            awayTeam: u.fixture.away,
            homeLogo: teamLogo(u.fixture.home),
            awayLogo: teamLogo(u.fixture.away),
            startsAt: new Date(u.startsAtMs),
            virtualDurationSeconds: VIRTUAL_MATCH_SECONDS,
            scenarioLocked: false,
            scenarioNonce: sql`${matches.scenarioNonce} + 1`,
            scriptedEvents: null,
            oddsHome: u.odds.oddsHome,
            oddsDraw: u.odds.oddsDraw,
            oddsAway: u.odds.oddsAway,
            openOddsHome: u.odds.oddsHome,
            openOddsDraw: u.odds.oddsDraw,
            openOddsAway: u.odds.oddsAway,
            closeOddsHome: u.odds.oddsHome,
            closeOddsDraw: u.odds.oddsDraw,
            closeOddsAway: u.odds.oddsAway,
            regime: u.regime,
            homeForm: u.homeForm,
            awayForm: u.awayForm,
            suspended: false,
            redHome: 0,
            redAway: 0,
            events: [],
            tickHistory: [],
            markets: null,
          })
          .where(
            and(
              eq(matches.id, u.id),
              eq(matches.source, "virtual"),
              eq(matches.status, "upcoming"),
              eq(matches.startsAt, new Date(u.previousStartsAtMs)),
            ),
          )
          .returning();
        if (!updated) return null;
        const [setting] = await tx.select({ value: adminSettings.value }).from(adminSettings).where(eq(adminSettings.settingKey, "scenario_mode"));
        const modeLocked = (setting?.value as { mode?: string } | undefined)?.mode === "locked";
        const scriptedEvents = virtualScenarioToScriptedEvents(virtualScenarioForMatch(updated), resolveVirtualDurationSeconds(updated.virtualDurationSeconds));
        const [lockedRow] = await tx.update(matches).set({ scenarioLocked: modeLocked, scriptedEvents }).where(eq(matches.id, updated.id)).returning();
        return lockedRow;
      });
      if (row) touched.push(row);
    } catch {
      /* Réessayé au prochain tick ; une échéance déjà engagée reste inchangée. */
    }
  }

  const refreshed = [...created, ...touched];
  if (refreshed.length === 0 && removedIds.size === 0) return activeVirtual;
  if (refreshed.length > 0) upsertCachedMatches(refreshed);
  const replacedIds = new Set(touched.map((r) => r.id));
  return [
    ...activeVirtual.filter(
      (m) => !replacedIds.has(m.id) && !removedIds.has(m.id),
    ),
    ...refreshed,
  ];
}

/** Fait avancer un match réel (flux/admin) avec l'horloge de match classique. */
function stepLiveInMemory(
  m: MatchRow,
  now: number,
  pressure: MatchBookPressure,
): { changed: boolean; finished: boolean; row: MatchRow } {
  return stepLiveMatchInMemory(m, now, pressure, false);
}

/** Aiguillage : le direct virtuel et le direct réel n'utilisent pas le même moteur. */
function stepVirtualOrReal(
  m: MatchRow,
  now: number,
): { changed: boolean; finished: boolean; row: MatchRow } {
  if (m.source === "virtual") {
    if (isUnplannedLegacyVirtual(m)) {
      return stepLiveMatchInMemory(
        m,
        now,
        { tickets: [], houseTightness: 1 },
        false,
      );
    }
    return stepVirtualMatchInMemory(m, now);
  }
  return stepLiveMatchInMemory(
    m,
    now,
    { tickets: [], houseTightness: 1 },
    false,
  );
}

/**
 * Coup d'envoi d'un match virtuel : la chronologie complète de la minute est tirée
 * et figée tout de suite, le tick ne fera plus que la révéler.
 */
function startVirtualMatch(
  m: MatchRow,
  scenario: ReturnType<typeof buildVirtualScenario>,
): { changed: boolean; finished: boolean; row: MatchRow } {
  return {
    changed: true,
    finished: false,
    row: kickOffVirtualMatch(m, scenario),
  };
}

/**
 * Calcule en pure mémoire (0 requête SQL) le prochain état d'un match en direct,
 * avec hystérésis anti-clignotement des cotes et compactage de `tickHistory`.
 */
function stepLiveMatchInMemory(
  m: MatchRow,
  now: number,
  pressure: MatchBookPressure,
  forceWrite = false,
): { changed: boolean; finished: boolean; row: MatchRow } {
  const stepMs = stepMsForMatch(m.id, m.source);
  let effectiveStartsAt = m.startsAt;
  let clock = computeClockState(effectiveStartsAt.getTime(), now, stepMs);

  let home = m.homeScore ?? 0;
  let away = m.awayScore ?? 0;
  let redHome = m.redHome ?? 0;
  let redAway = m.redAway ?? 0;
  const prevHome = home;
  const prevAway = away;
  const prevRedHome = redHome;
  const prevRedAway = redAway;

  const events = Array.isArray(m.events) ? m.events.map((e) => ({ ...e })) : [];
  const rawHistory = Array.isArray(m.tickHistory) ? m.tickHistory : [];

  let prevSimMin = 0;
  const tickHistory: typeof rawHistory = [];
  for (const t of rawHistory) {
    if (t.market === "sim" && t.selection === "clock") {
      prevSimMin = Math.max(prevSimMin, Math.round(t.to));
    } else {
      tickHistory.push(t);
    }
  }
  if (prevSimMin === 0 && (home > 0 || away > 0 || events.length > 0)) {
    prevSimMin = minuteNumber(m.minute);
  }

  // Transition fluide sans retour d'horloge lorsqu'un match virtuel déjà en cours
  // passe à la cadence de 10 minutes : on réancre `startsAt` sur `prevSimMin`.
  if (m.source === "virtual" && prevSimMin > clock.gameMinute + 1) {
    effectiveStartsAt = backdateStartsAtForMinute(
      prevSimMin,
      now,
      "virtual",
      m.id,
    );
    clock = computeClockState(effectiveStartsAt.getTime(), now, stepMs);
  }

  const isOver = clock.phase === "FT";
  const targetSimMin = clock.gameMinute;
  let justScoredNow = false;

  const hasScripted = Boolean(
    m.scenarioLocked && Array.isArray(m.scriptedEvents),
  );
  const simulateEvents = m.source === "virtual" || hasScripted;

  if (simulateEvents && targetSimMin > prevSimMin) {
    const simOut = simulateMatchRange(
      m,
      prevSimMin,
      targetSimMin,
      home,
      away,
      redHome,
      redAway,
      events,
      pressure,
      hasScripted,
    );
    home = simOut.home;
    away = simOut.away;
    redHome = simOut.redHome;
    redAway = simOut.redAway;
    events.length = 0;
    events.push(...simOut.events);
    justScoredNow = simOut.justScoredNow;
  }

  const computedOdds = liveOddsFor(
    m.homeTeam,
    m.awayTeam,
    home,
    away,
    targetSimMin,
    {
      homeForm: m.homeForm ?? 1,
      awayForm: m.awayForm ?? 1,
      redHome,
      redAway,
      events,
      regime: m.regime,
      league: m.league,
    },
  );

  // Hystérésis anti-oscillation : sans but, carton rouge ni fin de match, on ignore les micro-écarts < 3 % / 0,06
  const incidentHappened =
    forceWrite ||
    isOver ||
    justScoredNow ||
    home !== prevHome ||
    away !== prevAway ||
    redHome !== prevRedHome ||
    redAway !== prevRedAway ||
    clock.minuteLabel === "MT";

  const prevDraw = m.oddsDraw ?? computedOdds.oddsDraw;
  const maxAbsShift = Math.max(
    Math.abs(computedOdds.oddsHome - m.oddsHome),
    Math.abs(computedOdds.oddsDraw - prevDraw),
    Math.abs(computedOdds.oddsAway - m.oddsAway),
  );
  const maxRelShift = Math.max(
    Math.abs(computedOdds.oddsHome - m.oddsHome) / Math.max(1.01, m.oddsHome),
    Math.abs(computedOdds.oddsDraw - prevDraw) / Math.max(1.01, prevDraw),
    Math.abs(computedOdds.oddsAway - m.oddsAway) / Math.max(1.01, m.oddsAway),
  );

  // Un match terminé conserve sa dernière cote live (cote de clôture) : plus aucun repricing
  // au-delà de 90', qui ne pouvait produire que des `1,01` / `100,00` figés dans la fiche.
  const shouldUpdateOdds =
    !isOver &&
    (incidentHappened ||
      targetSimMin >= 77 ||
      (maxAbsShift >= 0.06 && maxRelShift >= 0.028));

  const dynamicOdds = shouldUpdateOdds
    ? computedOdds
    : {
        oddsHome: m.oddsHome,
        oddsDraw: prevDraw,
        oddsAway: m.oddsAway,
      };

  if (Math.abs(dynamicOdds.oddsHome - m.oddsHome) >= 0.06) {
    tickHistory.push({
      minute: targetSimMin,
      market: "result",
      selection: "home",
      from: m.oddsHome,
      to: dynamicOdds.oddsHome,
    });
  }
  if (
    m.oddsDraw != null &&
    Math.abs(dynamicOdds.oddsDraw - m.oddsDraw) >= 0.06
  ) {
    tickHistory.push({
      minute: targetSimMin,
      market: "result",
      selection: "draw",
      from: m.oddsDraw,
      to: dynamicOdds.oddsDraw,
    });
  }
  if (Math.abs(dynamicOdds.oddsAway - m.oddsAway) >= 0.06) {
    tickHistory.push({
      minute: targetSimMin,
      market: "result",
      selection: "away",
      from: m.oddsAway,
      to: dynamicOdds.oddsAway,
    });
  }

  const cappedOddsHistory = isOver
    ? tickHistory.slice(-6)
    : tickHistory.slice(-14);
  const finalHistory = [
    ...cappedOddsHistory,
    {
      minute: Math.max(prevSimMin, targetSimMin),
      market: "sim",
      selection: "clock",
      from: prevSimMin,
      to: Math.max(prevSimMin, targetSimMin),
    },
  ];

  const lastGoalDate = justScoredNow ? new Date(now) : m.lastGoalAt;
  const recentGoal =
    lastGoalDate != null && now - lastGoalDate.getTime() < GOAL_SUSPEND_MS;
  const isLateLock = clock.gameMinute >= 85 || clock.phase === "2H_STOPPAGE";
  const suspended = isOver
    ? false
    : m.source === "manual"
      ? Boolean(m.suspended) || recentGoal
      : recentGoal || isLateLock;

  let customMarkets = m.markets;
  if (customMarkets && customMarkets.length > 0) {
    customMarkets = customMarkets.map((g) => {
      if (g.key !== "result" || g.rows) return g;
      return {
        ...g,
        outcomes: g.outcomes.map((o) => {
          if (o.key === "home") return { ...o, odds: dynamicOdds.oddsHome };
          if (o.key === "draw") return { ...o, odds: dynamicOdds.oddsDraw };
          if (o.key === "away") return { ...o, odds: dynamicOdds.oddsAway };
          return o;
        }),
      };
    });
  }

  const homeLogo = teamLogo(m.homeTeam) || m.homeLogo;
  const awayLogo = teamLogo(m.awayTeam) || m.awayLogo;
  const nextMinute = isOver ? "Terminé" : clock.minuteLabel;
  const nextStatus = isOver ? "finished" : "live";

  const startsAtChanged = effectiveStartsAt.getTime() !== m.startsAt.getTime();
  const changed =
    forceWrite ||
    isOver ||
    startsAtChanged ||
    m.status !== nextStatus ||
    m.minute !== nextMinute ||
    m.homeScore !== home ||
    m.awayScore !== away ||
    m.redHome !== redHome ||
    m.redAway !== redAway ||
    m.suspended !== suspended ||
    m.homeLogo !== homeLogo ||
    m.awayLogo !== awayLogo ||
    Math.abs(m.oddsHome - dynamicOdds.oddsHome) > 0.01 ||
    Math.abs((m.oddsDraw ?? 0) - dynamicOdds.oddsDraw) > 0.01 ||
    Math.abs(m.oddsAway - dynamicOdds.oddsAway) > 0.01 ||
    events.length !== (m.events ?? []).length ||
    targetSimMin !== prevSimMin;

  if (!changed) return { changed: false, finished: isOver, row: m };

  const naturalEndMs =
    effectiveStartsAt.getTime() + effectiveMatchDurationMs(m);

  // Archive « bookmaker » des cotes joueur :
  // - ouverture = prix au coup d'envoi ;
  // - clôture  = dernier prix PRÉ-MATCH (le seul que publient Bet365 / OddsPortal pour un
  //   match réglé), figé au coup d'envoi et jamais réécrit.
  // Les cotes in-play (jusqu'à 1,01 / 100,00) restent réservées aux écrans live : elles ne
  // doivent jamais devenir la « cote de clôture » d'un match terminé.
  const openOddsHome = m.openOddsHome ?? m.oddsHome;
  const openOddsDraw = m.openOddsDraw ?? m.oddsDraw;
  const openOddsAway = m.openOddsAway ?? m.oddsAway;
  const closeOddsHome = m.closeOddsHome ?? openOddsHome;
  const closeOddsDraw = m.closeOddsDraw ?? openOddsDraw;
  const closeOddsAway = m.closeOddsAway ?? openOddsAway;

  const nextRow: MatchRow = {
    ...m,
    startsAt: effectiveStartsAt,
    homeScore: home,
    awayScore: away,
    redHome,
    redAway,
    events,
    minute: nextMinute,
    status: nextStatus,
    oddsHome: dynamicOdds.oddsHome,
    oddsDraw: dynamicOdds.oddsDraw,
    oddsAway: dynamicOdds.oddsAway,
    openOddsHome,
    openOddsDraw,
    openOddsAway,
    closeOddsHome,
    closeOddsDraw,
    closeOddsAway,
    lastGoalAt: lastGoalDate ?? null,
    suspended,
    tickHistory: finalHistory,
    markets: customMarkets ?? null,
    homeLogo: homeLogo ?? null,
    awayLogo: awayLogo ?? null,
    scriptedEvents: isOver && m.source === "virtual" ? null : m.scriptedEvents,
    finishedAt: isOver ? new Date(Math.min(now, naturalEndMs)) : m.finishedAt,
  };

  return { changed: true, finished: isOver, row: nextRow };
}

/**
 * Persiste tous les matchs modifiés d'un tick en UNE SEULE requête SQL `UPDATE ... FROM (VALUES ...)`,
 * puis exécute en lot unique l'apprentissage Glicko-2 et le règlement des paris des matchs terminés.
 */
export async function flushMatchUpdatesBatch(
  rowsToFlush: MatchRow[],
  finishedRows: MatchRow[],
  now: number,
): Promise<void> {
  const appliedIds = new Set<number>();
  if (rowsToFlush.length > 0) {
    const tuples = sql.join(
      rowsToFlush.map((r) => {
        const startsAtIso = r.startsAt.toISOString();
        const lastGoalIso = r.lastGoalAt ? r.lastGoalAt.toISOString() : null;
        const finishedIso =
          r.status === "finished"
            ? (r.finishedAt ?? new Date(now)).toISOString()
            : r.finishedAt
              ? r.finishedAt.toISOString()
              : null;
        const eventsJson = JSON.stringify(r.events ?? []);
        // Compactage en base : un match terminé n'a plus besoin de `tick_history`, et un match live
        // ne persiste en base que son curseur d'horloge `sim/clock` (~55 octets au lieu de 1,5 Ko).
        const compactDbHistory =
          r.status === "finished"
            ? []
            : (r.tickHistory ?? []).filter(
                (t) => t.market === "sim" && t.selection === "clock",
              );
        const historyJson = JSON.stringify(compactDbHistory);
        const clearScripted = r.status === "finished" && r.source === "virtual";
        // Le plan du match virtuel doit être écrit dès le coup d'envoi. Sans
        // cette colonne, un redémarrage d'isolate ou une lecture API retombait
        // sur un scénario vide (0-0) alors que la RAM avait déjà des buts.
        const scriptedJson =
          r.scriptedEvents == null ? null : JSON.stringify(r.scriptedEvents);

        return sql`(
          ${r.id}::int,
          ${r.homeScore ?? 0}::int,
          ${r.awayScore ?? 0}::int,
          ${r.redHome ?? 0}::int,
          ${r.redAway ?? 0}::int,
          ${eventsJson}::jsonb,
          ${r.minute}::text,
          ${r.status}::text,
          ${r.oddsHome}::float8,
          ${r.oddsDraw}::float8,
          ${r.oddsAway}::float8,
          ${r.openOddsHome ?? null}::float8,
          ${r.openOddsDraw ?? null}::float8,
          ${r.openOddsAway ?? null}::float8,
          ${r.closeOddsHome ?? null}::float8,
          ${r.closeOddsDraw ?? null}::float8,
          ${r.closeOddsAway ?? null}::float8,
          ${lastGoalIso}::timestamptz::timestamp,
          ${Boolean(r.suspended)}::boolean,
          ${historyJson}::jsonb,
          ${r.homeLogo}::text,
          ${r.awayLogo}::text,
          ${startsAtIso}::timestamptz::timestamp,
          ${finishedIso}::timestamptz::timestamp,
          ${clearScripted}::boolean,
          ${scriptedJson}::jsonb,
          ${r.scenarioNonce ?? 0}::int
        )`;
      }),
      sql`, `,
    );

    const result = await db.execute(sql`
      UPDATE "matches" AS m
      SET
        "home_score" = v.home_score,
        "away_score" = v.away_score,
        "red_home" = v.red_home,
        "red_away" = v.red_away,
        "events" = v.events,
        "minute" = v.minute,
        "status" = v.status,
        "odds_home" = v.odds_home,
        "odds_draw" = v.odds_draw,
        "odds_away" = v.odds_away,
        "open_odds_home" = COALESCE(v.open_odds_home, m."open_odds_home"),
        "open_odds_draw" = COALESCE(v.open_odds_draw, m."open_odds_draw"),
        "open_odds_away" = COALESCE(v.open_odds_away, m."open_odds_away"),
        "close_odds_home" = COALESCE(v.close_odds_home, m."close_odds_home"),
        "close_odds_draw" = COALESCE(v.close_odds_draw, m."close_odds_draw"),
        "close_odds_away" = COALESCE(v.close_odds_away, m."close_odds_away"),
        "last_goal_at" = v.last_goal_at,
        "suspended" = v.suspended,
        "tick_history" = v.tick_history,
        "home_logo" = v.home_logo,
        "away_logo" = v.away_logo,
        "starts_at" = v.starts_at,
        "finished_at" = v.finished_at,
        "scripted_events" = CASE
          WHEN v.clear_scripted THEN NULL
          WHEN v.scripted_events IS NOT NULL THEN v.scripted_events
          ELSE m."scripted_events"
        END
      FROM (VALUES ${tuples}) AS v(
        id, home_score, away_score, red_home, red_away, events, minute, status,
        odds_home, odds_draw, odds_away, open_odds_home, open_odds_draw, open_odds_away,
        close_odds_home, close_odds_draw, close_odds_away,
        last_goal_at, suspended, tick_history,
        home_logo, away_logo, starts_at, finished_at, clear_scripted, scripted_events, scenario_nonce
      )
      WHERE m."id" = v.id
        AND (m."source" <> 'virtual' OR (
          m."status" <> 'finished'
          AND m."scenario_nonce" = v.scenario_nonce
          AND m."starts_at" = v.starts_at
          AND COALESCE(m."home_score", 0) <= v.home_score
          AND COALESCE(m."away_score", 0) <= v.away_score
          AND COALESCE(m."red_home", 0) <= v.red_home
          AND COALESCE(m."red_away", 0) <= v.red_away
          AND jsonb_array_length(COALESCE(m."events", '[]'::jsonb)) <= jsonb_array_length(v.events)
        ))
      RETURNING m."id"
    `);
    for (const row of result.rows) appliedIds.add(Number((row as { id: number }).id));
    if (rowsToFlush.some(r => r.source === "virtual" && !appliedIds.has(r.id))) invalidateAllActiveCaches();
  }

  const appliedFinishedRows = finishedRows.filter(r => appliedIds.has(r.id));
  if (appliedFinishedRows.length > 0) {
    try {
      await recordMatchesFinishedBatchMl(
        appliedFinishedRows.map((fr) => ({
          homeTeam: fr.homeTeam,
          awayTeam: fr.awayTeam,
          homeScore: fr.homeScore ?? 0,
          awayScore: fr.awayScore ?? 0,
        })),
      );
    } catch (mlErr) {
      console.error("[ml online match batch update]", mlErr);
    }

    await settleMatchesBetsBatch(
      appliedFinishedRows.map((fr) => fr.id),
      { skipCombos: true },
    );
  }
}

/**
 * Purge douce des anciens matchs virtuels terminés au-delà des 150 plus récents
 * lorsqu'aucun pari simple ni combiné n'y fait référence : maintient la table `matches`
 * légère (< 2 Mo) et protège le quota de transfert réseau PostgreSQL (Neon egress).
 */
export async function pruneOldFinishedVirtualMatches(): Promise<void> {
  await db.execute(sql`
    DELETE FROM "matches" m
    WHERE m."source" = 'virtual'
      AND m."status" = 'finished'
      AND COALESCE(m."finished_at", m."starts_at" + (m."virtual_duration_seconds" * interval '1 second')) < now() - interval '7 days 1 hour'
      AND m."id" NOT IN (
        SELECT "id"
        FROM "matches"
        WHERE "source" = 'virtual' AND "status" = 'finished'
        ORDER BY "finished_at" DESC NULLS LAST, "id" DESC
        LIMIT 150
      )
      AND NOT EXISTS (
        SELECT 1 FROM "bets" b WHERE b."match_id" = m."id"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "combo_bets" cb,
             jsonb_array_elements(cb."legs") AS leg
        WHERE (leg->>'matchId') = m."id"::text
      );
  `);
}

/**
 * Fenêtre de conservation de la chronologie détaillée d'un match terminé.
 * Au-delà, le score, les équipes, les cotes d'ouverture/clôture et la date sont
 * conservés (les pages « Résultats » restent exactes) mais les JSON lourds
 * (`events`, `tick_history`, `real_stats`, `scripted_events`) sont libérés.
 * C'est ce qui empêche la table `matches` — et donc les lectures d'historique —
 * de grossir indéfiniment au fil des mois.
 */
function matchEventsRetentionDays(): number {
  const raw = Number(process.env.MATCH_EVENTS_RETENTION_DAYS ?? "");
  if (!Number.isFinite(raw) || raw <= 0) return 120;
  return Math.min(3650, Math.max(30, Math.round(raw)));
}

/**
 * Purge des JSON lourds des matchs terminés anciens (idempotent, indexé sur
 * `status` + date). Exécuté par la maintenance de fond (toutes les 10 min) :
 * une seule requête, quasi toujours 0 ligne à mettre à jour.
 */
export async function compactOldFinishedMatches(): Promise<number> {
  const days = matchEventsRetentionDays();
  const res = await db.execute(sql`
    UPDATE "matches"
       SET "events" = '[]'::jsonb,
           "tick_history" = '[]'::jsonb,
           "real_stats" = NULL,
           "scripted_events" = NULL
     WHERE "status" = 'finished'
       AND COALESCE("finished_at", "starts_at") < now() - make_interval(days => ${days}::int)
       AND (
         COALESCE(jsonb_array_length("events"), 0) > 0
         OR COALESCE(jsonb_array_length("tick_history"), 0) > 0
         OR "real_stats" IS NOT NULL
         OR "scripted_events" IS NOT NULL
       )
  `);
  return res.rowCount ?? 0;
}

/* ============================================================================
 *  MOTEUR D'APERÇU & CONTRÔLE DES SCORES ANTICIPÉS (ADMIN UNIQUEMENT)
 *  - Mode 1 ("dynamic") : aperçu temps réel + bouclier actif, verrouillable/éditable par match
 *  - Mode 2 ("locked")  : scénario 100 % figé d'office dès la mise en file
 * ============================================================================ */

export type ScenarioMode = "dynamic" | "locked";

export interface ScriptedMatchEvent {
  type: string;
  team: string;
  minute: number;
  player?: string;
  atSecond?: number;
}

export interface AdminMatchForecast {
  matchId: number;
  finalHomeScore: number;
  finalAwayScore: number;
  htHomeScore: number;
  htAwayScore: number;
  isLocked: boolean;
  events: ScriptedMatchEvent[];
}

let cachedScenarioMode: { mode: ScenarioMode; ts: number } | null = null;

export async function getScenarioMode(): Promise<ScenarioMode> {
  const now = Date.now();
  if (cachedScenarioMode && now - cachedScenarioMode.ts < 2_000) {
    return cachedScenarioMode.mode;
  }
  try {
    const [row] = await db
      .select()
      .from(adminSettings)
      .where(eq(adminSettings.settingKey, "scenario_mode"));
    const raw = (row?.value as { mode?: string } | undefined)?.mode;
    const mode: ScenarioMode = raw === "locked" ? "locked" : "dynamic";
    cachedScenarioMode = { mode, ts: now };
    return mode;
  } catch {
    return "dynamic";
  }
}

function elapsedSimulatedMinute(m: MatchRow): number {
  if (m.status !== "live") return 0;
  const tickHistory = Array.isArray(m.tickHistory) ? m.tickHistory : [];
  const simEntries = tickHistory.filter(
    (t) => t.market === "sim" && t.selection === "clock",
  );
  if (simEntries.length > 0) {
    return Math.max(
      0,
      Math.min(90, Math.max(...simEntries.map((t) => Math.round(t.to)))),
    );
  }
  if (
    (m.homeScore ?? 0) > 0 ||
    (m.awayScore ?? 0) > 0 ||
    (m.events ?? []).length > 0
  ) {
    return Math.max(0, Math.min(90, minuteNumber(m.minute)));
  }
  return 0;
}

function simulateMatchRange(
  m: Pick<
    MatchRow,
    | "id"
    | "homeTeam"
    | "awayTeam"
    | "regime"
    | "homeForm"
    | "awayForm"
    | "scenarioNonce"
    | "scriptedEvents"
  >,
  fromMinExclusive: number,
  toMinInclusive: number,
  initHome: number,
  initAway: number,
  initRedHome: number,
  initRedAway: number,
  initEvents: ScriptedMatchEvent[],
  pressure: MatchBookPressure,
  useScripted: boolean,
): {
  home: number;
  away: number;
  redHome: number;
  redAway: number;
  events: ScriptedMatchEvent[];
  justScoredNow: boolean;
} {
  let home = initHome;
  let away = initAway;
  let redHome = initRedHome;
  let redAway = initRedAway;
  const events = initEvents.map((e) => ({ ...e }));
  let justScoredNow = false;

  if (toMinInclusive <= fromMinExclusive) {
    return { home, away, redHome, redAway, events, justScoredNow };
  }

  if (useScripted && Array.isArray(m.scriptedEvents)) {
    const ordered = [...m.scriptedEvents].sort((a, b) => a.minute - b.minute);
    for (const ev of ordered) {
      if (ev.minute <= fromMinExclusive || ev.minute > toMinInclusive) continue;
      if (ev.type === "goal") {
        if (ev.team === "home") home += 1;
        else away += 1;
        events.push({ ...ev });
        if (
          ev.minute >= toMinInclusive - 1 &&
          toMinInclusive - fromMinExclusive <= 4
        ) {
          justScoredNow = true;
        }
      } else if (ev.type === "red_card") {
        if (ev.team === "home") redHome += 1;
        else redAway += 1;
        events.push({ ...ev });
        if (
          ev.minute >= toMinInclusive - 1 &&
          toMinInclusive - fromMinExclusive <= 4
        ) {
          justScoredNow = true;
        }
      }
    }
    return { home, away, redHome, redAway, events, justScoredNow };
  }

  const { lambdaHome, lambdaAway } = expectedGoals(m.homeTeam, m.awayTeam);
  const baseEffH = lambdaHome * (m.homeForm ?? 1);
  const baseEffA = lambdaAway * (m.awayForm ?? 1);
  const nonce = m.scenarioNonce ?? 0;

  for (let min = fromMinExclusive + 1; min <= toMinInclusive; min++) {
    const share = minuteGoalShare(min);
    const reg = regimeFactors(m.regime, min, baseEffH, baseEffA);

    const scoreDiff = home - away;
    let tacH = 1.0;
    let tacA = 1.0;

    if (home === 0 && away === 0) {
      tacH = 0.97;
      tacA = 0.97;
    } else if (home === 1 && away === 0) {
      tacH = 0.98;
      tacA = 1.07;
    } else if (home === 0 && away === 1) {
      tacH = 1.07;
      tacA = 0.98;
    } else if (scoreDiff === 0 && home >= 1 && min >= 66) {
      tacH = 0.91;
      tacA = 0.91;
    } else if (Math.abs(scoreDiff) >= 2 && min >= 70) {
      tacH = 0.94;
      tacA = 0.94;
    }

    const shield = computeDynamicStepTilts(
      pressure,
      home,
      away,
      min,
      baseEffH,
      baseEffA,
      events,
    );

    const rateH =
      baseEffH *
      reg.hMult *
      tacH *
      shield.hTilt *
      share *
      Math.pow(0.68, redHome) *
      (1 + 0.18 * redAway);
    const rateA =
      baseEffA *
      reg.aMult *
      tacA *
      shield.aTilt *
      share *
      Math.pow(0.68, redAway) *
      (1 + 0.18 * redHome);

    const rng = createServerRng(
      `live-sim-v5|${m.id}|${m.homeTeam}|${m.awayTeam}|${nonce}|${min}`,
    );
    const uHome = rng();
    const uAway = rng();
    const scorerSeed = Math.floor(rng() * 100_000);
    const uRed = rng();
    const uRedSide = rng();

    if (uHome < 1 - Math.exp(-rateH) && home < 7) {
      home += 1;
      const player = pickScorerName(m.homeTeam, scorerSeed);
      events.push({
        type: "goal",
        team: "home",
        minute: min,
        ...(player ? { player } : {}),
      });
      if (min >= toMinInclusive - 1 && toMinInclusive - fromMinExclusive <= 4) {
        justScoredNow = true;
      }
    }

    if (uAway < 1 - Math.exp(-rateA) && away < 7) {
      away += 1;
      const player = pickScorerName(m.awayTeam, scorerSeed + 31);
      events.push({
        type: "goal",
        team: "away",
        minute: min,
        ...(player ? { player } : {}),
      });
      if (min >= toMinInclusive - 1 && toMinInclusive - fromMinExclusive <= 4) {
        justScoredNow = true;
      }
    }

    if (min >= 18 && redHome + redAway < 2 && uRed < 0.0019) {
      const side = uRedSide < 0.5 ? "home" : "away";
      if (side === "home") redHome += 1;
      else redAway += 1;
      events.push({ type: "red_card", team: side, minute: min });
      if (min >= toMinInclusive - 1 && toMinInclusive - fromMinExclusive <= 4) {
        justScoredNow = true;
      }
    }
  }

  return { home, away, redHome, redAway, events, justScoredNow };
}

function buildForecastForRow(
  m: MatchRow,
  pressure: MatchBookPressure,
): AdminMatchForecast {
  // Live fixtures with a persisted plan must never be re-simulated for the admin.
  // Upcoming forecasts use the same deterministic plan that kickoff will persist.
  if (m.source === "virtual" && (m.status !== "live" || Array.isArray(m.scriptedEvents))) {
    return virtualScenarioForecast(m);
  }
  const curMin = elapsedSimulatedMinute(m);
  const initHome = m.status === "live" ? (m.homeScore ?? 0) : 0;
  const initAway = m.status === "live" ? (m.awayScore ?? 0) : 0;
  const initRedH = m.status === "live" ? (m.redHome ?? 0) : 0;
  const initRedA = m.status === "live" ? (m.redAway ?? 0) : 0;
  const initEvents =
    m.status === "live" && Array.isArray(m.events)
      ? m.events.filter((e) => e.minute <= curMin)
      : [];

  const isLocked = Boolean(m.scenarioLocked && Array.isArray(m.scriptedEvents));
  const sim = simulateMatchRange(
    m,
    curMin,
    90,
    initHome,
    initAway,
    initRedH,
    initRedA,
    initEvents,
    pressure,
    isLocked,
  );

  let htHome = 0;
  let htAway = 0;
  for (const ev of sim.events) {
    if (ev.type === "goal" && ev.minute <= 45) {
      if (ev.team === "home") htHome += 1;
      else htAway += 1;
    }
  }

  return {
    matchId: m.id,
    finalHomeScore: sim.home,
    finalAwayScore: sim.away,
    htHomeScore: htHome,
    htAwayScore: htAway,
    isLocked,
    events: sim.events,
  };
}

/** Persist an unplanned upcoming preview before displaying it: isolates may have
 * different entropy configuration, so a preview must not depend on which one
 * later claims kickoff. Re-read under row locks to avoid overwriting admin edits. */
export async function ensureVirtualForecastPlans(matchRows: MatchRow[]): Promise<MatchRow[]> {
  const ids = matchRows.filter(m => m.source === "virtual" && (m.status === "upcoming" || m.status === "live")).map(m => m.id);
  if (ids.length === 0) return matchRows;
  const fresh = await db.transaction(async tx => {
    const rows = await tx.select(fullHydrationColumns).from(matches).where(inArray(matches.id, ids)).orderBy(matches.id).for("update");
    const result: MatchRow[] = [];
    for (const row of rows) {
      if (row.source === "virtual" && row.status === "upcoming" && !row.scenarioLocked && !Array.isArray(row.scriptedEvents)) {
        const scriptedEvents = virtualScenarioToScriptedEvents(virtualScenarioForMatch(row), resolveVirtualDurationSeconds(row.virtualDurationSeconds));
        const [updated] = await tx.update(matches).set({ scriptedEvents }).where(eq(matches.id, row.id)).returning();
        result.push(updated);
      } else result.push(row);
    }
    return result;
  });
  const byId = new Map(fresh.map(row => [row.id, row]));
  return matchRows.map(row => byId.get(row.id) ?? row);
}

export async function getAdminMatchForecasts(matchRows: MatchRow[]): Promise<{
  mode: ScenarioMode;
  forecasts: Record<number, AdminMatchForecast>;
}> {
  await ensureMlLoaded();
  const mode = await getScenarioMode();

  const freshMatches = await ensureVirtualForecastPlans(matchRows);
  const openMatches = freshMatches.filter(
    (m) => m.status === "upcoming" || m.status === "live",
  );
  if (openMatches.length === 0) {
    return { mode, forecasts: {} };
  }

  const openIds = openMatches.map((m) => m.id);
  const openIdSet = new Set(openIds);
  const [pendingBets, pendingCombos, houseHealth] = await Promise.all([
    db
      .select({
        userId: bets.userId,
        matchId: bets.matchId,
        market: bets.market,
        selection: bets.selection,
        stake: bets.stake,
        odds: bets.odds,
      })
      .from(bets)
      .where(and(inArray(bets.matchId, openIds), eq(bets.status, "pending"))),
    db
      .select({
        userId: comboBets.userId,
        stake: comboBets.stake,
        baseOdds: comboBets.baseOdds,
        legs: comboBets.legs,
      })
      .from(comboBets)
      .where(eq(comboBets.status, "pending")),
    getGlobalHouseHealth(),
  ]);

  const userIds: number[] = [];
  for (const b of pendingBets) userIds.push(b.userId);
  for (const cb of pendingCombos) userIds.push(cb.userId);
  const riskMap = await computeUserPatternRiskWeights(userIds);

  const betsByMatch = new Map<number, PendingMatchTicket[]>();
  for (const b of pendingBets) {
    if (b.matchId == null) continue;
    const arr = betsByMatch.get(b.matchId) ?? [];
    arr.push({
      market: b.market,
      selection: b.selection,
      stake: b.stake,
      odds: b.odds,
      riskWeight: riskMap.get(b.userId) ?? 1.0,
    });
    betsByMatch.set(b.matchId, arr);
  }
  for (const cb of pendingCombos) {
    const uWeight = riskMap.get(cb.userId) ?? 1.0;
    for (const leg of cb.legs ?? []) {
      if (leg.kind !== "sport" || !leg.matchId || leg.status !== "pending")
        continue;
      if (!openIdSet.has(leg.matchId)) continue;
      const arr = betsByMatch.get(leg.matchId) ?? [];
      const effectiveOdds = Math.min(
        25,
        leg.odds *
          Math.pow(Math.max(1, cb.baseOdds / Math.max(1.01, leg.odds)), 0.35),
      );
      arr.push({
        market: leg.market,
        selection: leg.selection,
        stake: cb.stake,
        odds: effectiveOdds,
        riskWeight: uWeight,
      });
      betsByMatch.set(leg.matchId, arr);
    }
  }

  const forecasts: Record<number, AdminMatchForecast> = {};
  for (const m of openMatches) {
    if (m.source !== "virtual") continue;
    const pressure: MatchBookPressure = {
      tickets: betsByMatch.get(m.id) ?? [],
      houseTightness: houseHealth.tightness,
    };
    forecasts[m.id] = buildForecastForRow(m, pressure);
  }

  return { mode, forecasts };
}

export async function setScenarioMode(nextMode: ScenarioMode): Promise<ScenarioMode> {
  await ensureSeeded();
  await db.transaction(async tx => {
    // Share the scheduling lock so a new upcoming match cannot miss mode 2.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${VIRTUAL_SCHEDULE_LOCK})`);
    await tx.insert(adminSettings).values({ settingKey: "scenario_mode", value: { mode: nextMode }, updatedAt: new Date() })
      .onConflictDoUpdate({ target: adminSettings.settingKey, set: { value: { mode: nextMode }, updatedAt: new Date() } });
    const open = await tx.select().from(matches).where(and(eq(matches.source, "virtual"), inArray(matches.status, ["upcoming", "live"]))).orderBy(matches.id).for("update");
    for (const m of open) {
      if (nextMode === "locked") {
        if (m.scenarioLocked && Array.isArray(m.scriptedEvents)) continue;
        // Never replace the runtime of a legacy live fixture whose plan is unavailable.
        if (m.status === "live" && !Array.isArray(m.scriptedEvents)) continue;
        const events = virtualScenarioForecast(m).events;
        await tx.update(matches).set({ scenarioLocked: true, scenarioNonce: (m.scenarioNonce ?? 0) + 1, scriptedEvents: events }).where(eq(matches.id, m.id));
      } else if (m.status === "upcoming" && m.scenarioLocked) {
        const nonce = (m.scenarioNonce ?? 0) + 1;
        const plan = virtualScenarioForMatch({ ...m, scenarioNonce: nonce, scriptedEvents: null });
        await tx.update(matches).set({ scenarioLocked: false, scenarioNonce: nonce, scriptedEvents: virtualScenarioToScriptedEvents(plan, resolveVirtualDurationSeconds(m.virtualDurationSeconds)) }).where(eq(matches.id, m.id));
      }
    }
  });
  cachedScenarioMode = { mode: nextMode, ts: Date.now() };
  invalidateAllActiveCaches();
  return nextMode;
}

export async function lockMatchScenario(matchId: number): Promise<AdminMatchForecast | null> {
  const forecast = await db.transaction(async tx => {
    const [m] = await tx.select(fullHydrationColumns).from(matches).where(eq(matches.id, matchId)).for("update");
    if (!m || m.source !== "virtual" || m.status === "finished" || (m.status === "live" && !Array.isArray(m.scriptedEvents))) return null;
    const events = virtualScenarioForecast(m).events;
    const [updated] = await tx.update(matches).set({ scenarioLocked: true, scenarioNonce: (m.scenarioNonce ?? 0) + 1, scriptedEvents: events }).where(eq(matches.id, m.id)).returning();
    return virtualScenarioForecast(updated);
  });
  if (forecast) invalidateAllActiveCaches();
  return forecast;
}

export async function unlockMatchScenario(matchId: number): Promise<void> {
  await db.transaction(async tx => {
    const [m] = await tx.select(fullHydrationColumns).from(matches).where(eq(matches.id, matchId)).for("update");
    if (!m || m.source !== "virtual" || m.status === "finished") return;
    const nonce = (m.scenarioNonce ?? 0) + 1;
    // An already-started match must keep its timeline even if the admin unlocks it.
    const scriptedEvents = m.status === "live" ? m.scriptedEvents : virtualScenarioToScriptedEvents(
      virtualScenarioForMatch({ ...m, scenarioNonce: nonce, scriptedEvents: null }),
      resolveVirtualDurationSeconds(m.virtualDurationSeconds),
    );
    await tx.update(matches).set({ scenarioLocked: false, scenarioNonce: nonce, scriptedEvents }).where(eq(matches.id, m.id));
  });
  invalidateAllActiveCaches();
}

export async function rerollMatchScenario(matchId: number): Promise<AdminMatchForecast | null> {
  const forecast = await db.transaction(async tx => {
    const [m] = await tx.select(fullHydrationColumns).from(matches).where(eq(matches.id, matchId)).for("update");
    if (!m || m.status === "finished" || m.source !== "virtual" || (m.status === "live" && !Array.isArray(m.scriptedEvents))) return null;
    const [setting] = await tx.select({ value: adminSettings.value }).from(adminSettings).where(eq(adminSettings.settingKey, "scenario_mode"));
    const modeLocked = (setting?.value as { mode?: string } | undefined)?.mode === "locked";
    const nonce = (m.scenarioNonce ?? 0) + 1;
    const locked = Boolean(m.scenarioLocked) || modeLocked;
    const duration = resolveVirtualDurationSeconds(m.virtualDurationSeconds);
    const next = virtualScenarioForMatch({ ...m, scenarioNonce: nonce, scriptedEvents: null });
    let events = next;
    if (m.status === "live") {
      const elapsed = virtualElapsedSeconds(m.startsAt.getTime(), Date.now(), duration);
      if (elapsed >= duration) return null;
      const past = plannedScenarioOf(m).filter(e => e.atSecond <= elapsed);
      const current = past.reduce((a, e) => { if (e.type === "goal") { if (e.team === "home") a.home++; else a.away++; } return a; }, { home: 0, away: 0 });
      if (current.home < (m.homeScore ?? 0) || current.away < (m.awayScore ?? 0)) return null;
      const futureCards = plannedScenarioOf(m).filter(e => e.type === "red_card" && e.atSecond > elapsed);
      events = [...past, ...futureCards, ...next.filter(e => e.atSecond > elapsed)].sort((a, b) => a.atSecond - b.atSecond);
    }
    const scriptedEvents = virtualScenarioToScriptedEvents(events, duration);
    const [updated] = await tx.update(matches).set({ scenarioNonce: nonce, scenarioLocked: locked, scriptedEvents }).where(eq(matches.id, m.id)).returning();
    return virtualScenarioForecast(updated);
  });
  if (forecast) invalidateAllActiveCaches();
  return forecast;
}

export async function forceMatchFinalScore(
  matchId: number,
  rawHome: number,
  rawAway: number,
): Promise<AdminMatchForecast | null> {
  const forecast = await db.transaction(async tx => {
    const [m] = await tx.select(fullHydrationColumns).from(matches)
      .where(eq(matches.id, matchId)).for("update");
    if (!m || m.status === "finished" || m.source !== "virtual") return null;
    const nonce = (m.scenarioNonce ?? 0) + 1;
    const plan = forcedVirtualScenario(m, rawHome, rawAway, Date.now(), nonce);
    if (!plan) return null;
    const scriptedEvents = virtualScenarioToScriptedEvents(plan, resolveVirtualDurationSeconds(m.virtualDurationSeconds));
    const [updated] = await tx.update(matches).set({ scenarioNonce: nonce, scenarioLocked: true, scriptedEvents })
      .where(eq(matches.id, m.id)).returning();
    return virtualScenarioForecast(updated);
  });
  if (forecast) invalidateAllActiveCaches();
  return forecast;
}

/**
 * Projette instantanément en mémoire (0 requête SQL) une ligne de match virtuel
 * à l'instant exact `nowMs` : garantit que `GET /api/bets`, `POST /api/bets/cashout`
 * et `GET /api/coupons` voient toujours la minute exacte (`>= 85'` verrouillé),
 * le score exact et les cotes live exactes même entre deux jalons PostgreSQL.
 */
const MAX_REAL_LIVE_PROJECTION_SEC = 75;

function toEpochMs(v: Date | string | null | undefined): number {
  if (!v) return 0;
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : 0;
}

function pickFresherManualRow(a: MatchRow, b: MatchRow | null): MatchRow {
  if (!b) return a;
  if (a.status === "finished" && b.status !== "finished") return a;
  if (b.status === "finished" && a.status !== "finished") return b;
  const aSync = Math.max(
    toEpochMs(a.feedSyncedAt),
    toEpochMs(a.realStats?.updatedAt),
  );
  const bSync = Math.max(
    toEpochMs(b.feedSyncedAt),
    toEpochMs(b.realStats?.updatedAt),
  );
  if (aSync !== bSync) return aSync >= bSync ? a : b;
  const aGoals = (a.homeScore ?? 0) + (a.awayScore ?? 0);
  const bGoals = (b.homeScore ?? 0) + (b.awayScore ?? 0);
  if (aGoals !== bGoals) return aGoals >= bGoals ? a : b;
  const aEvs = a.events?.length ?? 0;
  const bEvs = b.events?.length ?? 0;
  return aEvs >= bEvs ? a : b;
}

function projectLiveRealMatchRow(base: MatchRow, nowMs: number): MatchRow {
  if (base.source !== "manual" || base.status !== "live" || base.suspended) {
    return base;
  }
  const anchor = buildServerClockAnchor(base, nowMs);
  if (
    !anchor ||
    anchor.mode !== "real" ||
    anchor.phase === "HT" ||
    anchor.phase === "PAUSED" ||
    anchor.anchorSeconds == null ||
    anchor.syncedAtMs == null
  ) {
    return base;
  }

  const driftSec = Math.max(
    0,
    Math.min(
      MAX_REAL_LIVE_PROJECTION_SEC,
      Math.floor((nowMs - anchor.syncedAtMs) / 1_000),
    ),
  );
  if (driftSec <= 0 && base.realStats?.clockSeconds != null) {
    return base;
  }

  const is2H = anchor.phase === "2H" || anchor.phase === "2H_STOPPAGE";
  const rawProjSec = anchor.anchorSeconds + driftSec;
  const projSec = !is2H
    ? Math.max(0, rawProjSec)
    : Math.min(
        Math.max(5880, anchor.anchorSeconds),
        Math.max(2700, rawProjSec),
      );

  let projMinute = base.minute;
  if (!is2H) {
    projMinute =
      projSec < 2700
        ? `${Math.min(45, Math.max(1, Math.floor(projSec / 60) + 1))}’`
        : `45+${Math.max(1, Math.floor((projSec - 2700) / 60) + 1)}’`;
  } else {
    projMinute =
      projSec < 5400
        ? `${Math.min(90, Math.max(46, Math.floor(projSec / 60) + 1))}’`
        : `90+${Math.max(1, Math.floor((projSec - 5400) / 60) + 1)}’`;
  }

  const prevStats = base.realStats;
  return {
    ...base,
    minute: projMinute,
    realStats: {
      possessionHome: prevStats?.possessionHome ?? null,
      possessionAway: prevStats?.possessionAway ?? null,
      shotsTotalHome: prevStats?.shotsTotalHome ?? null,
      shotsTotalAway: prevStats?.shotsTotalAway ?? null,
      shotsOnTargetHome: prevStats?.shotsOnTargetHome ?? null,
      shotsOnTargetAway: prevStats?.shotsOnTargetAway ?? null,
      cornersHome: prevStats?.cornersHome ?? null,
      cornersAway: prevStats?.cornersAway ?? null,
      foulsHome: prevStats?.foulsHome ?? null,
      foulsAway: prevStats?.foulsAway ?? null,
      offsidesHome: prevStats?.offsidesHome ?? null,
      offsidesAway: prevStats?.offsidesAway ?? null,
      savesHome: prevStats?.savesHome ?? null,
      savesAway: prevStats?.savesAway ?? null,
      yellowCardsHome: prevStats?.yellowCardsHome ?? null,
      yellowCardsAway: prevStats?.yellowCardsAway ?? null,
      htHomeScore: prevStats?.htHomeScore ?? base.htHomeScore ?? null,
      htAwayScore: prevStats?.htAwayScore ?? base.htAwayScore ?? null,
      statSnapshots: prevStats?.statSnapshots,
      liveFeedProbs: prevStats?.liveFeedProbs ?? null,
      feedTotalGoalsExpected: prevStats?.feedTotalGoalsExpected ?? null,
      clockSeconds: projSec,
      clockPeriod: is2H ? 2 : 1,
      updatedAt: new Date(nowMs).toISOString(),
    },
  };
}

export function hydrateLiveMatchRow(
  match: MatchRow,
  nowMs = Date.now(),
): MatchRow {
  const cached = getCachedMatchById(match.id);
  if (match.source === "manual" || cached?.source === "manual") {
    const fresher = pickFresherManualRow(match, cached);
    return projectLiveRealMatchRow(fresher, nowMs);
  }

  if (match.status === "finished") return match;
  if (cached?.status === "finished") return cached;

  const base =
    cached &&
    cached.status === "live" &&
    (match.status !== "live" ||
      (cached.homeScore ?? 0) + (cached.awayScore ?? 0) >
        (match.homeScore ?? 0) + (match.awayScore ?? 0) ||
      (cached.events?.length ?? 0) > (match.events?.length ?? 0) ||
      minuteNumber(cached.minute) >= minuteNumber(match.minute))
      ? cached
      : match;

  // Un match virtuel dont l'heure prévue est atteinte est en direct,
  // même si le tick n'a pas encore persisté le passage `upcoming` → `live`. Sans
  // cette projection, la fiche match répondait « à venir » plusieurs secondes
  // après le coup d'envoi alors que /api/matches/slim le donnait déjà en direct.
  const virtualDuration = resolveVirtualDurationSeconds(base.virtualDurationSeconds);
  const virtualKickoffReached =
    base.source === "virtual" &&
    base.status === "upcoming" &&
    base.startsAt.getTime() <= nowMs &&
    nowMs < base.startsAt.getTime() + virtualDuration * 1_000;

  if (base.status !== "live" && !virtualKickoffReached) {
    return base;
  }
  // Le direct virtuel suit son moteur dédié (chronologie figée à son coup d'envoi).
  // Une ligne de transition sans plan conserve l'ancien moteur jusqu'à sa fin.
  if (base.source === "virtual") {
    return isUnplannedLegacyVirtual(base) && base.status === "live"
      ? stepLiveMatchInMemory(
          base,
          nowMs,
          { tickets: [], houseTightness: 1 },
          false,
        ).row
      : stepVirtualMatchInMemory(base, nowMs).row;
  }
  const stepped = stepLiveMatchInMemory(
    base,
    nowMs,
    { tickets: [], houseTightness: 1 },
    false,
  );
  return stepped.row;
}

/**
 * Point de contrôle sécurisé exécuté juste avant l'enregistrement d'un pari réel
 * (`POST /api/bets` et `POST /api/bets/combo`) :
 * - Relit les lignes cibles depuis PostgreSQL, applique la projection horaire exacte `nowMs`,
 * - Persiste le point de contrôle si le match virtuel est en direct,
 * - Retourne l'état 100 % cohérent et infalsifiable pour la tarification et le contrôle `>= 85'`.
 */
export async function checkpointVirtualMatchesForBet(
  rowsFromDb: MatchRow[],
  nowMs = Date.now(),
): Promise<Map<number, MatchRow>> {
  const out = new Map<number, MatchRow>();
  const toFlush: MatchRow[] = [];
  const finished: MatchRow[] = [];

  for (const raw of rowsFromDb) {
    if (raw.source === "manual") {
      out.set(raw.id, projectLiveRealMatchRow(raw, nowMs));
      continue;
    }
    if (raw.status !== "live") {
      out.set(raw.id, raw);
      continue;
    }
    const cached = getCachedMatchById(raw.id);
    // Privilégie la ligne la plus avancée entre PostgreSQL et le store mémoire.
    // Un match virtuel se compare au nombre de faits révélés (son chrono est du temps réel).
    const base =
      cached &&
      cached.status === "live" &&
      (cached.scenarioNonce ?? 0) === (raw.scenarioNonce ?? 0) &&
      cached.startsAt.getTime() === raw.startsAt.getTime() &&
      (raw.source === "virtual"
        ? (cached.events?.length ?? 0) >= (raw.events?.length ?? 0)
        : minuteNumber(cached.minute) >= minuteNumber(raw.minute) &&
          (cached.events?.length ?? 0) >= (raw.events?.length ?? 0))
        ? cached
        : raw;

    const stepped =
      base.source === "virtual" && !isUnplannedLegacyVirtual(base)
        ? stepVirtualMatchInMemory(base, nowMs)
        : stepLiveMatchInMemory(
            base,
            nowMs,
            { tickets: [], houseTightness: 1 },
            false,
          );
    out.set(raw.id, stepped.row);
    if (
      stepped.finished ||
      stepped.row.minute !== raw.minute ||
      stepped.row.homeScore !== raw.homeScore ||
      stepped.row.awayScore !== raw.awayScore ||
      stepped.row.suspended !== raw.suspended
    ) {
      toFlush.push(stepped.row);
      if (stepped.finished) finished.push(stepped.row);
    }
  }

  if (toFlush.length > 0) {
    upsertCachedMatches(toFlush);
    await flushMatchUpdatesBatch(toFlush, finished, nowMs);
  }

  return out;
}
