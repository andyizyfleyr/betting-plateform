import { AppState, type AppStateStatus } from "react-native";

export type LiveClockPhase =
  "1H" | "1H_STOPPAGE" | "HT" | "2H" | "2H_STOPPAGE" | "PAUSED";

export interface LiveClockAnchor {
  mode: "virtual" | "real";
  startsAt: string;
  stepMs: number;
  anchorSeconds?: number | null;
  syncedAtMs?: number | null;
  exactSync?: boolean;
  phase: LiveClockPhase;
  durationSeconds?: number;
  stoppageAdded?: number | null;
}

export interface LiveClockSource {
  id?: number | null;
  matchId?: number | null;
  status?: string | null;
  minute?: string | null;
  startsAt?: string | Date | null;
  source?: "virtual" | "manual" | string | null;
  virtualDurationSeconds?: number | null;
  clockAnchor?: LiveClockAnchor | null;
  htHomeScore?: number | null;
  htAwayScore?: number | null;
  realStats?: {
    clockSeconds?: number | null;
    clockPeriod?: number | null;
    htHomeScore?: number | null;
    htAwayScore?: number | null;
  } | null;
}

export interface LiveClockSnapshot {
  display: string;
  badgeLabel: string;
  isHalfTime: boolean;
  isPaused: boolean;
  progressPct: number;
  gameMinute: number;
  /** Secondes réellement écoulées depuis le coup d'envoi (horloge serveur). */
  elapsedSeconds: number;
}

/** Durée par défaut des anciennes lignes virtuelles sans durée enregistrée. */
const VIRTUAL_MATCH_SECONDS = 60;
const VIRTUAL_ENDED_LABEL = "Terminé";
const VIRTUAL_STEP_MIN_MS = 6_240;
const VIRTUAL_STEP_MAX_MS = 6_400;

function hashDjb2(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

export function stepMsForVirtualMatch(matchId: number): number {
  const h = hashDjb2(`virt-tempo|${matchId}`);
  const span = VIRTUAL_STEP_MAX_MS - VIRTUAL_STEP_MIN_MS;
  return VIRTUAL_STEP_MIN_MS + (h % (span + 1));
}

/** Nombre total de pas d'horloge d'un match virtuel (95 pas ≈ 10 min 08 s). */
export const VIRTUAL_TOTAL_CLOCK_STEPS = 95;

export interface VirtualStepClock {
  display: string;
  gameMinute: number;
  isHalfTime: boolean;
  isFinished: boolean;
  phase: "1H" | "1H_STOPPAGE" | "HT" | "2H" | "2H_STOPPAGE" | "FT";
}

/**
 * Grille horaire UNIQUE du match virtuel, indexée sur le numéro de pas écoulé.
 *
 * Source de vérité partagée par le moteur serveur (`computeClockState`) et par les
 * horloges clientes web + mobile : le libellé affiché (`88’`, `45+2’`, `MT`, `90+3’`,
 * `Terminé`) bascule donc exactement au même instant partout, et non plus une minute
 * plus tôt ou plus tard sur le téléphone.
 */
export function virtualClockFromStep(rawStep: number): VirtualStepClock {
  const step = Math.max(1, Math.floor(Number.isFinite(rawStep) ? rawStep : 1));
  if (step <= 45) {
    return {
      display: `${step}’`,
      gameMinute: step,
      isHalfTime: false,
      isFinished: false,
      phase: "1H",
    };
  }
  if (step === 46) {
    return {
      display: "45+2’",
      gameMinute: 45,
      isHalfTime: false,
      isFinished: false,
      phase: "1H_STOPPAGE",
    };
  }
  if (step <= 48) {
    return {
      display: "MT",
      gameMinute: 45,
      isHalfTime: true,
      isFinished: false,
      phase: "HT",
    };
  }
  if (step <= 93) {
    return {
      display: `${step - 3}’`,
      gameMinute: step - 3,
      isHalfTime: false,
      isFinished: false,
      phase: "2H",
    };
  }
  if (step === 94) {
    return {
      display: "90+2’",
      gameMinute: 90,
      isHalfTime: false,
      isFinished: false,
      phase: "2H_STOPPAGE",
    };
  }
  if (step === VIRTUAL_TOTAL_CLOCK_STEPS) {
    return {
      display: "90+3’",
      gameMinute: 90,
      isHalfTime: false,
      isFinished: false,
      phase: "2H_STOPPAGE",
    };
  }
  return {
    display: "Terminé",
    gameMinute: 90,
    isHalfTime: false,
    isFinished: true,
    phase: "FT",
  };
}

export function formatMinuteOnlyLabel(
  raw: string | null | undefined,
  periodHint?: 1 | 2 | null,
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return periodHint === 2 ? "46’" : "LIVE";
  if (isHalfTimeLabel(trimmed)) return "MT";
  if (isStaticStatusLabel(trimmed)) return trimmed;

  const stopMatch =
    /^(\d{1,3})\s*['’]?\s*\+\s*(\d{1,2})(?:[:.]\d{1,2})?\s*['’"]?$/.exec(
      trimmed,
    );
  if (stopMatch) {
    const baseRaw = Number(stopMatch[1]);
    const base = baseRaw;
    const added = Math.max(1, Number(stopMatch[2]));
    return `${base}+${added}’`;
  }

  const regMatch = /^(\d{1,3})(?:([:.])(\d{1,2}))?\s*['’"]?$/.exec(trimmed);
  if (regMatch) {
    const rawMin = Number(regMatch[1]);
    const sep = regMatch[2];
    if (periodHint === 1 && (rawMin > 45 || (rawMin === 45 && sep === ":"))) {
      return `45+${Math.max(1, rawMin - 45 + (sep === ":" ? 1 : 0))}’`;
    }
    if (periodHint === 2 && rawMin <= 45) {
      if (rawMin < 45) {
        const eff =
          sep === ":" ? 45 + rawMin + 1 : rawMin === 0 ? 46 : 45 + rawMin;
        return `${Math.min(90, eff)}’`;
      }
      return "46’";
    }
    const min = Math.max(1, sep === ":" ? rawMin + 1 : rawMin);
    return `${min}’`;
  }

  return trimmed.replace(/'/g, "’");
}

function isHalfTimeLabel(raw: string): boolean {
  const u = raw.trim().toUpperCase();
  return u === "MT" || u === "HT" || u === "MI-TEMPS";
}

function isStaticStatusLabel(raw: string): boolean {
  const t = raw.trim();
  if (!t) return false;
  if (isHalfTimeLabel(t)) return true;
  const lower = t.toLowerCase();
  return (
    lower.startsWith("fin") ||
    lower.startsWith("termin") ||
    lower.startsWith("report") ||
    lower.startsWith("interromp") ||
    lower.startsWith("annul") ||
    lower.startsWith("suspend")
  );
}

interface ParsedMinuteInfo {
  baseMin: number;
  addedMin: number | null;
  half: 1 | 2;
  phase: LiveClockPhase;
  expectedFloorSeconds: number;
}

export function parseMatchMinuteLabel(
  minute: string | null | undefined,
  periodHint?: 1 | 2 | null,
): ParsedMinuteInfo | null {
  if (!minute) return null;
  const trimmed = minute.trim();
  if (!trimmed || isStaticStatusLabel(trimmed)) return null;

  const stopMatch =
    /^(\d{1,3})\s*['’]?\s*\+\s*(\d{1,2})(?:[:.]\d{1,2})?\s*['’"]?$/.exec(
      trimmed,
    );
  if (stopMatch) {
    const baseMin = Number(stopMatch[1]);
    const addedMin = Math.max(1, Number(stopMatch[2]));
    // « 45+N » est TOUJOURS du temps additionnel de 1re période : un arrêt de jeu
    // de 2e période s'écrit « 90+N ». Aucun indice de période ne doit le changer.
    if (baseMin <= 45) {
      return {
        baseMin: 45,
        addedMin,
        half: 1,
        phase: "1H_STOPPAGE",
        expectedFloorSeconds: 2700 + (addedMin - 1) * 60,
      };
    }
    return {
      baseMin: 90,
      addedMin,
      half: 2,
      phase: "2H_STOPPAGE",
      expectedFloorSeconds: 5400 + (addedMin - 1) * 60,
    };
  }

  const regMatch = /^(\d{1,3})(?:([:.])(\d{1,2}))?\s*['’"]?$/.exec(trimmed);
  if (regMatch) {
    const rawMin = Number(regMatch[1]);
    const sep = regMatch[2];
    const secInt =
      sep === ":" && regMatch[3] != null
        ? Math.min(59, Number(regMatch[3]))
        : null;

    // Une horloge cumulée peut dépasser 45:00 avant le sifflet de la pause.
    if (periodHint === 1 && (rawMin > 45 || (rawMin === 45 && sep === ":"))) {
      const addedMin = Math.max(1, rawMin - 45 + (sep === ":" ? 1 : 0));
      return {
        baseMin: 45,
        addedMin,
        half: 1,
        phase: "1H_STOPPAGE",
        expectedFloorSeconds:
          secInt == null ? 2700 + (addedMin - 1) * 60 : rawMin * 60 + secInt,
      };
    }

    if (periodHint === 2 && rawMin <= 45) {
      if (rawMin < 45) {
        if (secInt != null) {
          const exactSec = 2700 + rawMin * 60 + secInt;
          return {
            baseMin: Math.min(90, 46 + rawMin),
            addedMin: null,
            half: 2,
            phase: "2H",
            expectedFloorSeconds: exactSec,
          };
        }
        const effMin = Math.min(90, rawMin === 0 ? 46 : 45 + rawMin);
        return {
          baseMin: effMin,
          addedMin: null,
          half: 2,
          phase: "2H",
          expectedFloorSeconds: (effMin - 1) * 60,
        };
      }
      // « 45:30 » reste du temps additionnel de 1re période même si le flux a
      // déjà basculé sa période : la 2e mi-temps redémarre à 46:00.
      const exactAt45 = 2700 + (secInt ?? 0);
      return {
        baseMin: 45,
        addedMin: Math.max(1, (secInt ?? 0) > 0 ? 1 : 1),
        half: 1,
        phase: "1H_STOPPAGE",
        expectedFloorSeconds: exactAt45,
      };
    }

    if (secInt != null) {
      const exactSec = rawMin * 60 + secInt;
      // Une horloge cumulée ne peut pas être « 45:xx » en 2e mi-temps :
      // le second acte redémarre à 46:00.
      const half: 1 | 2 = rawMin > 45 ? 2 : 1;
      return {
        baseMin: Math.min(90, Math.max(1, rawMin + 1)),
        addedMin: null,
        half,
        phase: rawMin === 45 ? "1H_STOPPAGE" : half === 1 ? "1H" : "2H",
        expectedFloorSeconds: exactSec,
      };
    }
    const minInt = Math.max(1, rawMin);
    const half: 1 | 2 = minInt > 45 ? 2 : 1;
    return {
      baseMin: Math.min(90, minInt),
      addedMin: null,
      half,
      phase: minInt > 90 ? "2H_STOPPAGE" : half === 1 ? "1H" : "2H",
      expectedFloorSeconds: Math.max(0, (minInt - 1) * 60),
    };
  }

  return null;
}

let serverOffsetMs = 0;
let hasCalibratedOffset = false;
let monotonicAlignedNow = 0;

export function calibrateServerClockOffset(params: {
  serverTimeIso?: string | null;
  ageHeader?: string | null;
  dateHeader?: string | null;
  rttMs?: number;
}): void {
  const now = Date.now();
  const halfRtt = Math.min(1_500, Math.max(0, (params.rttMs ?? 0) / 2));
  const ageSec = params.ageHeader ? Number(params.ageHeader) : 0;
  const ageMs = Number.isFinite(ageSec) && ageSec > 0 ? ageSec * 1_000 : 0;

  let estimatedServerNow = NaN;
  if (params.serverTimeIso) {
    const parsed = Date.parse(params.serverTimeIso);
    if (Number.isFinite(parsed)) {
      estimatedServerNow = parsed + ageMs + halfRtt;
    }
  }
  if (!Number.isFinite(estimatedServerNow) && params.dateHeader) {
    const parsedDate = Date.parse(params.dateHeader);
    if (Number.isFinite(parsedDate)) {
      estimatedServerNow = parsedDate + ageMs + halfRtt;
    }
  }
  if (!Number.isFinite(estimatedServerNow)) return;

  const candidateOffset = estimatedServerNow - now;
  if (!hasCalibratedOffset) {
    if (ageMs === 0 || Math.abs(candidateOffset) > 4_000) {
      serverOffsetMs = candidateOffset;
      hasCalibratedOffset = true;
    }
    return;
  }

  if (ageMs === 0) {
    const delta = candidateOffset - serverOffsetMs;
    if (Math.abs(delta) > 5_000) {
      serverOffsetMs = candidateOffset;
    } else {
      serverOffsetMs = Math.round(serverOffsetMs * 0.8 + candidateOffset * 0.2);
    }
  }
}

export function getAlignedServerNow(): number {
  const raw = Date.now() + serverOffsetMs;
  if (raw > monotonicAlignedNow) {
    monotonicAlignedNow = raw;
  } else if (monotonicAlignedNow - raw > 10_000) {
    monotonicAlignedNow = raw;
  }
  return monotonicAlignedNow;
}

interface StoredClockEntry {
  id: number;
  status: string;
  minute: string | null;
  startsAt: string | null;
  source: "virtual" | "manual";
  clockAnchor: LiveClockAnchor | null;
}

interface RealMonotonicTracker {
  baseSec: number;
  baseNowMs: number;
  half: 1 | 2;
}

const clockRegistry = new Map<number, StoredClockEntry>();
const realTrackers = new Map<number, RealMonotonicTracker>();

export function registerLiveClockMatch(
  match: LiveClockSource | null | undefined,
): void {
  if (!match) return;
  const id = Number(match.id ?? match.matchId ?? 0);
  if (!Number.isFinite(id) || id <= 0) return;

  if (match.status && match.status !== "live") {
    clockRegistry.delete(id);
    realTrackers.delete(id);
    return;
  }

  const prev = clockRegistry.get(id);
  const startsAt =
    match.startsAt instanceof Date
      ? match.startsAt.toISOString()
      : typeof match.startsAt === "string" && match.startsAt.length > 0
        ? match.startsAt
        : (prev?.startsAt ?? null);
  const source: "virtual" | "manual" =
    match.source === "manual" || match.clockAnchor?.mode === "real"
      ? "manual"
      : prev?.source === "manual" && !match.source
        ? "manual"
        : "virtual";

  clockRegistry.set(id, {
    id,
    status: match.status ?? prev?.status ?? "live",
    minute:
      match.minute !== undefined
        ? (match.minute ?? null)
        : (prev?.minute ?? null),
    startsAt,
    source,
    clockAnchor:
      match.clockAnchor !== undefined
        ? (match.clockAnchor ?? null)
        : (prev?.clockAnchor ?? null),
  });
}

export function registerLiveClockMatches(
  list: ReadonlyArray<LiveClockSource> | null | undefined,
): void {
  if (!Array.isArray(list)) return;
  for (const m of list) {
    registerLiveClockMatch(m);
  }
}

function computeVirtualLiveSnapshot(
  matchId: number,
  startsAtIso: string | null,
  fallbackMinute: string | null,
  durationSeconds?: number | null,
  nowMs = getAlignedServerNow(),
): LiveClockSnapshot {
  // Le temps affiché est une horloge réelle mm:ss sur la durée persistée du match.
  const startsAtMs = startsAtIso ? Date.parse(startsAtIso) : NaN;
  if (!Number.isFinite(startsAtMs)) {
    const label = formatMinuteOnlyLabel(fallbackMinute);
    return {
      display: label,
      badgeLabel: label,
      isHalfTime: false,
      elapsedSeconds: 0,
      isPaused: false,
      progressPct: 0,
      gameMinute: 1,
    };
  }
  const duration = Number.isFinite(durationSeconds) && Number(durationSeconds) > 0
    ? Math.floor(Number(durationSeconds))
    : VIRTUAL_MATCH_SECONDS;
  const elapsed = Math.max(0, Math.min(duration, (nowMs - startsAtMs) / 1000));
  const finished = elapsed >= duration;
  const label = finished
    ? VIRTUAL_ENDED_LABEL
    : `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, "0")}`;
  return {
    display: label,
    badgeLabel: label,
    isHalfTime: false,
    elapsedSeconds: Math.floor(elapsed),
    isPaused: finished,
    progressPct: Math.min(100, (elapsed / duration) * 100),
    gameMinute: Math.max(1, Math.min(90, Math.ceil((elapsed / duration) * 90))),
  };
}
function parsedSecondsOf(minute: string | null): number {
  const parsed = parseMatchMinuteLabel(minute ?? "");
  const floor = parsed?.expectedFloorSeconds;
  return typeof floor === "number" && Number.isFinite(floor)
    ? Math.max(0, floor)
    : 0;
}

function computeRealLiveSnapshot(
  matchId: number,
  minute: string | null,
  anchor: LiveClockAnchor | null,
  secondHalfHint = false,
  nowMs = getAlignedServerNow(),
): LiveClockSnapshot {
  const rawMin = (minute ?? "").trim();

  if (anchor?.phase === "HT" || isHalfTimeLabel(rawMin)) {
    if (matchId > 0) realTrackers.delete(matchId);
    return {
      display: "MT",
      badgeLabel: "Mi-temps",
      isHalfTime: true,
      elapsedSeconds: 2700,
      isPaused: true,
      progressPct: 50,
      gameMinute: 45,
    };
  }

  // Temps additionnel de 1re période : « 45+N » ne doit jamais devenir « 90+N »,
  // même si le flux a déjà basculé sa période en 2.
  const firstHalfStoppage = /^45\s*['’]?\s*\+\s*(\d{1,2})/.exec(rawMin);
  if (firstHalfStoppage) {
    const added = Math.min(
      20,
      Math.max(1, Number(firstHalfStoppage[1]), anchor?.stoppageAdded ?? 0),
    );
    return {
      display: `45+${added}’`,
      badgeLabel: `45+${added}’`,
      isHalfTime: false,
      elapsedSeconds: 2700 + added * 60,
      isPaused: false,
      progressPct: 50,
      gameMinute: 45,
    };
  }

  // La phase explicite prime : 2700 secondes peuvent être du temps additionnel de première période.
  const is2HAnchor =
    anchor?.phase === "1H" || anchor?.phase === "1H_STOPPAGE"
      ? false
      : anchor?.phase === "2H" || anchor?.phase === "2H_STOPPAGE"
        ? true
        : secondHalfHint;
  const periodHint: 1 | 2 = is2HAnchor ? 2 : 1;

  if (anchor?.phase === "PAUSED" || isStaticStatusLabel(rawMin)) {
    const label = formatMinuteOnlyLabel(rawMin, periodHint);
    return {
      display: label,
      badgeLabel: label,
      isHalfTime: false,
      elapsedSeconds: parsedSecondsOf(rawMin),
      isPaused: true,
      progressPct: label.toLowerCase().startsWith("fin") ? 100 : 50,
      gameMinute: label.toLowerCase().startsWith("fin") ? 90 : 45,
    };
  }

  const parsed = parseMatchMinuteLabel(rawMin, periodHint);
  const labelFirstHalfStoppage =
    parsed?.phase === "1H_STOPPAGE" || /^45\s*['’]?\s*\+/.test(rawMin);
  const half: 1 | 2 = labelFirstHalfStoppage
    ? 1
    : is2HAnchor || parsed?.half === 2
      ? 2
      : 1;

  let serverTargetSec: number;
  if (anchor?.anchorSeconds != null && Number.isFinite(anchor.anchorSeconds)) {
    const baseAnchorSec =
      half === 2 && anchor.anchorSeconds < 2700
        ? 2700 + anchor.anchorSeconds
        : anchor.anchorSeconds;
    const elapsedSec =
      anchor.syncedAtMs != null && Number.isFinite(anchor.syncedAtMs)
        ? Math.min(
            180,
            Math.max(0, Math.floor((nowMs - anchor.syncedAtMs) / 1000)),
          )
        : 0;
    serverTargetSec = baseAnchorSec + elapsedSec;
  } else if (parsed) {
    serverTargetSec =
      half === 2
        ? Math.max(2700, parsed.expectedFloorSeconds)
        : parsed.expectedFloorSeconds;
  } else {
    const label = formatMinuteOnlyLabel(rawMin, periodHint);
    return {
      display: label === "LIVE" && half === 2 ? "46’" : label,
      badgeLabel: label === "LIVE" && half === 2 ? "46’" : label,
      isHalfTime: false,
      elapsedSeconds: half === 2 ? 2700 : 0,
      isPaused: true,
      progressPct: half === 2 ? 52 : 2,
      gameMinute: half === 2 ? 46 : 1,
    };
  }

  let currentSec = serverTargetSec;
  if (matchId > 0) {
    const existing = realTrackers.get(matchId);
    if (!existing || existing.half !== half) {
      realTrackers.set(matchId, {
        baseSec: serverTargetSec,
        baseNowMs: nowMs,
        half,
      });
      currentSec = serverTargetSec;
    } else {
      const localSec =
        existing.baseSec +
        Math.max(0, Math.floor((nowMs - existing.baseNowMs) / 1000));
      const drift = serverTargetSec - localSec;
      const maxSilentDrift = anchor?.exactSync ? 22 : 70;
      // Resynchronisation uniquement en avant : un flux silencieux (plafond 180 s)
      // ne doit ni geler le chrono ni le faire sauter en arrière en boucle.
      if (drift > maxSilentDrift) {
        realTrackers.set(matchId, {
          baseSec: serverTargetSec,
          baseNowMs: nowMs,
          half,
        });
        currentSec = serverTargetSec;
      } else {
        currentSec = localSec;
      }
    }
  }

  const forceFirstHalfStoppage =
    anchor?.phase === "1H_STOPPAGE" || parsed?.phase === "1H_STOPPAGE";
  const forceSecondHalfStoppage =
    anchor?.phase === "2H_STOPPAGE" || parsed?.phase === "2H_STOPPAGE";

  if (half === 1) {
    if (currentSec >= 2700 || forceFirstHalfStoppage) {
      const stopSec = Math.max(0, currentSec - 2700);
      const stopM = Math.max(
        // N officiel du libellé (« 45+N ») : il prime sur le décompte d'horloge,
        // qui sous-estime le temps additionnel réellement accordé.
        parsed?.phase === "1H_STOPPAGE" ? parsed.addedMin ?? 0 : 0,
        anchor?.stoppageAdded ?? 0,
        Math.floor(stopSec / 60) + 1,
      );
      const display = `45+${stopM}’`;
      return {
        display,
        badgeLabel: display,
        isHalfTime: false,
        elapsedSeconds: currentSec,
        isPaused: false,
        progressPct: 50,
        gameMinute: 45,
      };
    }
    const gameMinute = Math.min(
      45,
      Math.max(1, Math.floor(currentSec / 60) + 1),
    );
    const display = `${gameMinute}’`;
    return {
      display,
      badgeLabel: display,
      isHalfTime: false,
      elapsedSeconds: currentSec,
      isPaused: false,
      progressPct: Math.min(50, Math.max(1.5, (currentSec / 5400) * 100)),
      gameMinute,
    };
  }

  const sec2H = Math.max(2700, currentSec);
  if (sec2H >= 5400 || forceSecondHalfStoppage) {
    const stopSec = Math.max(0, sec2H - 5400);
    const stopM = Math.max(
      // N officiel du libellé (« 90+N ») : il prime sur le décompte d'horloge
      // (sinon « 90+3 » affichait « 90+1' » tant que l'horloge n'a pas dépassé).
      parsed?.phase === "2H_STOPPAGE" ? parsed.addedMin ?? 0 : 0,
      anchor?.stoppageAdded ?? 0,
      Math.floor(stopSec / 60) + 1,
    );
    const display = `90+${stopM}’`;
    return {
      display,
      badgeLabel: display,
      isHalfTime: false,
      elapsedSeconds: sec2H,
      isPaused: false,
      progressPct: 100,
      gameMinute: 90,
    };
  }

  const gameMinute = Math.min(90, Math.max(46, Math.floor(sec2H / 60) + 1));
  const display = `${gameMinute}’`;
  return {
    display,
    badgeLabel: display,
    isHalfTime: false,
    elapsedSeconds: sec2H,
    isPaused: false,
    progressPct: Math.min(99.5, Math.max(50, (sec2H / 5400) * 100)),
    gameMinute,
  };
}

export function computeLiveClockSnapshot(
  input: LiveClockSource | null | undefined,
  fallbackMinute?: string | null,
  nowMs = getAlignedServerNow(),
): LiveClockSnapshot {
  const id = Number(input?.id ?? input?.matchId ?? 0);
  const reg = id > 0 ? clockRegistry.get(id) : undefined;

  const status = input?.status ?? reg?.status ?? "live";
  const minute = input?.minute ?? fallbackMinute ?? reg?.minute ?? null;

  if (status !== "live") {
    const label = minute?.trim() ? formatMinuteOnlyLabel(minute) : "Terminé";
    // « En pause » ne concerne qu'un match **terminé**. Un match à venir n'est pas en pause :
    // sinon l'écran match verrouille tous ses marchés (cadenas) et il devient impossible de parier.
    const finished = status === "finished";
    // Un match virtuel terminé a duré VIRTUAL_MATCH_SECONDS (1:00), pas 90 minutes.
    const virtualEnded =
      finished &&
      (input?.source === "virtual" ||
        input?.clockAnchor?.mode === "virtual" ||
        reg?.source === "virtual");
    const elapsedSeconds = !finished
      ? 0
      : virtualEnded
        ? (input?.virtualDurationSeconds ?? input?.clockAnchor?.durationSeconds ?? reg?.clockAnchor?.durationSeconds ?? VIRTUAL_MATCH_SECONDS)
        : 5400;
    return {
      display: label,
      badgeLabel: label,
      isHalfTime: false,
      elapsedSeconds,
      isPaused: finished,
      progressPct: finished ? 100 : 0,
      gameMinute: finished ? 90 : 0,
    };
  }

  const anchor = input?.clockAnchor ?? reg?.clockAnchor ?? null;
  const source =
    input?.source ??
    (anchor?.mode === "real"
      ? "manual"
      : anchor?.mode === "virtual"
        ? "virtual"
        : undefined) ??
    reg?.source ??
    (minute && isStaticStatusLabel(minute) ? "manual" : undefined);

  const startsAt =
    input?.startsAt instanceof Date
      ? input.startsAt.toISOString()
      : typeof input?.startsAt === "string" && input.startsAt.length > 0
        ? input.startsAt
        : (anchor?.startsAt ?? reg?.startsAt ?? null);

  if (source === "virtual" && id > 0 && startsAt) {
    return computeVirtualLiveSnapshot(
      id,
      startsAt,
      minute,
      input?.virtualDurationSeconds ?? anchor?.durationSeconds ?? null,
      nowMs,
    );
  }

  const period = input?.realStats?.clockPeriod;
  const firstHalfStoppage = /^45\s*['’]?\s*\+/.test((minute ?? "").trim());
  const secondHalfHint = firstHalfStoppage
    ? false
    : period === 1
      ? false
      : period != null && period >= 2
        ? true
        : parseMatchMinuteLabel(minute)?.half === 2 ||
          input?.htHomeScore != null ||
          input?.htAwayScore != null ||
          input?.realStats?.htHomeScore != null ||
          input?.realStats?.htAwayScore != null;

  if (source === "manual" || !startsAt || id <= 0) {
    return computeRealLiveSnapshot(id, minute, anchor, secondHalfHint, nowMs);
  }

  return computeVirtualLiveSnapshot(
    id,
    startsAt,
    minute,
    input?.virtualDurationSeconds ?? anchor?.durationSeconds ?? null,
    nowMs,
  );
}

export function isVirtualClockInput(
  input: LiveClockSource | null | undefined,
): boolean {
  if (!input) return false;
  if (input.clockAnchor?.mode === "virtual") return true;
  if (input.clockAnchor?.mode === "real") return false;
  if (input.source === "virtual") return true;
  if (input.source === "manual") return false;
  const id = Number(input.id ?? input.matchId ?? 0);
  if (id > 0) {
    const reg = clockRegistry.get(id);
    if (reg) return reg.source === "virtual";
  }
  return false;
}

const fastListeners = new Set<() => void>();
const realListeners = new Set<() => void>();
let fastTimer: ReturnType<typeof setInterval> | null = null;
let realTimer: ReturnType<typeof setInterval> | null = null;
let appStateBound = false;
let currentAppState: AppStateStatus = AppState.currentState || "active";

function notifySet(set: Set<() => void>) {
  for (const fn of set) {
    fn();
  }
}

function syncSchedulerTimers() {
  if (!appStateBound) {
    appStateBound = true;
    AppState.addEventListener("change", (nextState) => {
      currentAppState = nextState;
      syncSchedulerTimers();
      if (nextState === "active") {
        notifySet(fastListeners);
        notifySet(realListeners);
      }
    });
  }

  const active = currentAppState === "active";

  // Le chrono mm:ss virtuel est recalculé toutes les 100 ms pour rester fluide
  // autour des changements de seconde.
  if (fastListeners.size > 0 && active) {
    if (!fastTimer) {
      fastTimer = setInterval(() => {
        notifySet(fastListeners);
      }, 100);
    }
  } else if (fastTimer) {
    clearInterval(fastTimer);
    fastTimer = null;
  }

  if (realListeners.size > 0 && active) {
    if (!realTimer) {
      realTimer = setInterval(() => {
        notifySet(realListeners);
      }, 1_000);
    }
  } else if (realTimer) {
    clearInterval(realTimer);
    realTimer = null;
  }
}

export function subscribeLiveClock(
  mode: "fast" | "real",
  listener: () => void,
): () => void {
  const bucket = mode === "fast" ? fastListeners : realListeners;
  bucket.add(listener);
  syncSchedulerTimers();
  return () => {
    bucket.delete(listener);
    syncSchedulerTimers();
  };
}
