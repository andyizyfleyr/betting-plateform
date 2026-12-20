import type { MatchRow } from "@/db/schema";
import type { ClientMatch } from "@/lib/api";
import {
  buildServerClockAnchor,
  normalizeRealLiveMinuteLabel,
} from "@/lib/live-clock";
import { computeMatchTelemetry } from "@/lib/live-telemetry";
import {
  buildLiveMarkets,
  buildMarkets,
  buildRealMatchMarkets,
  buildRealMatchResultMarket,
  BOOK_ONLY_MARKETS,
  computeRealLiveHeadline1x2Odds,
  isRealMatchKickoffReached,
  isRealMatchPostIncidentSuspended,
  type MarketGroup,
} from "@/lib/markets";
import { clampDisplayOdds } from "@/db/fixtures";
import {
  reconcileRedCardCounts,
  sanitizeMatchEvents,
} from "@/lib/match-events";
import { isRealMatchFeedStale } from "@/lib/real-sports-feed";
import { getLiveQuote } from "@/lib/odds-1xbet";
import { teamLogo } from "@/lib/team-logos";
import {
  VIRTUAL_ENDED_LABEL,
  formatVirtualClock,
  virtualElapsedSeconds,
  resolveVirtualDurationSeconds,
} from "@/lib/virtual-match";
import { buildVirtualMarkets, buildVirtualResultMarket } from "@/lib/virtual-markets";

function toIsoString(v: Date | string | null | undefined): string {
  if (!v) return new Date().toISOString();
  return typeof v === "string" ? v : v.toISOString();
}

function toNullableIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return typeof v === "string" ? v : v.toISOString();
}

/**
 * Sérialise une ligne `MatchRow` (réelle ou virtuelle) en contrat public `ClientMatch`,
 * en masquant strictement tous les champs internes serveur (`tickHistory`, `scriptedEvents`, `regime`, etc.).
 */
/** Pays de la compétition, déduit du code ligue officiel (ex. « esp.1 » → Espagne). */
const LEAGUE_COUNTRIES: Record<string, string> = {
  esp: "Espagne",
  eng: "Angleterre",
  fra: "France",
  ger: "Allemagne",
  ita: "Italie",
  por: "Portugal",
  ned: "Pays-Bas",
  bel: "Belgique",
  tur: "Turquie",
  gre: "Grèce",
  sco: "Écosse",
  rus: "Russie",
  ukr: "Ukraine",
  mex: "Mexique",
  usa: "États-Unis",
  bra: "Brésil",
  arg: "Argentine",
  mar: "Maroc",
  egy: "Égypte",
  sau: "Arabie saoudite",
  qat: "Qatar",
  uefa: "Europe",
  conmebol: "Amérique du Sud",
  caf: "Afrique",
  afc: "Asie",
  fifa: "International",
  aut: "Autriche",
  sui: "Suisse",
  cro: "Croatie",
  srb: "Serbie",
  pol: "Pologne",
  den: "Danemark",
  swe: "Suède",
  nor: "Norvège",
  irl: "Irlande",
  wal: "Pays de Galles",
  jpn: "Japon",
  kor: "Corée du Sud",
  chn: "Chine",
  aus: "Australie",
  ind: "Inde",
  rsa: "Afrique du Sud",
  nga: "Nigéria",
  cmr: "Cameroun",
  civ: "Côte d'Ivoire",
  sen: "Sénégal",
  alg: "Algérie",
  tun: "Tunisie",
  col: "Colombie",
  chi: "Chili",
  per: "Pérou",
  uru: "Uruguay",
  par: "Paraguay",
  ecu: "Équateur",
  ven: "Venezuela",
  bol: "Bolivie",
};
const LEAGUE_NAMES: Record<string, string> = {
  laliga: "Espagne",
  "la liga": "Espagne",
  "serie a": "Italie",
  bundesliga: "Allemagne",
  "ligue 1": "France",
  "premier league": "Angleterre",
  "champions league": "Europe",
  "europa league": "Europe",
  "ligue des champions": "Europe",
  eredivisie: "Pays-Bas",
  "primeira liga": "Portugal",
  "super lig": "Turquie",
  mls: "États-Unis",
  "ligue 1 mobile": "Maroc",
  botola: "Maroc",
};

function matchCountry(m: {
  externalLeague?: string | null;
  league?: string | null;
}): string | null {
  const code = (m.externalLeague ?? "").trim().toLowerCase();
  const prefix = code.split(".")[0];
  if (prefix && LEAGUE_COUNTRIES[prefix]) return LEAGUE_COUNTRIES[prefix];
  const name = (m.league ?? "").trim().toLowerCase();
  if (!name) return null;
  if (LEAGUE_NAMES[name]) return LEAGUE_NAMES[name];
  const compact = name.replace(/\s+/g, "");
  for (const [key, value] of Object.entries(LEAGUE_NAMES)) {
    if (compact.includes(key.replace(/\s+/g, ""))) return value;
  }
  return null;
}

/** Score à la mi-temps déduit des buts marqués jusqu'à la 45e (matchs virtuels). */
function halfTimeScoreFromEvents(
  events:
    | ReadonlyArray<{ type?: string; team?: string; minute?: number }>
    | null
    | undefined,
): { home: number; away: number } | null {
  if (!Array.isArray(events) || events.length === 0) return null;
  let home = 0;
  let away = 0;
  let seen = false;
  for (const ev of events) {
    if (!ev || ev.type !== "goal") continue;
    const minute = Number(ev.minute);
    if (!Number.isFinite(minute) || minute > 45) continue;
    if (ev.team === "home") home += 1;
    else if (ev.team === "away") away += 1;
    else continue;
    seen = true;
  }
  return seen ? { home, away } : null;
}

/**
 * Fenêtre d'affichage des cotes : aucune sélection n'est publiée hors de
 * [1,02 ; 34,00], quelle que soit la grille d'origine (avant-match, live, archive).
 * Le calcul de pricing n'est pas touché, seulement la valeur affichée.
 */
function clampMarketOdds(groups: MarketGroup[]): MarketGroup[] {
  return groups.map((g) => {
    // Familles « book uniquement » : la cote affichée doit être exactement celle du bookmaker,
    // sans recalibrage (sinon on afficherait une cote qui n'existe pas chez le book).
    if (BOOK_ONLY_MARKETS.has(g.key)) return g;
    return {
    ...g,
    outcomes: g.outcomes.map((o) => ({
      ...o,
      odds: clampDisplayOdds(o.odds) ?? o.odds,
    })),
    ...(Array.isArray(g.rows)
      ? {
          rows: g.rows.map((r) => ({
            ...r,
            outcomes: r.outcomes.map((o) => ({
              ...o,
              odds: clampDisplayOdds(o.odds) ?? o.odds,
            })),
          })),
        }
      : {}),
    };
  });
}

/** Score déduit des buts d'une chronologie (score officiel absent). */
function deriveScoreFromEvents(
  events: ReadonlyArray<{ type?: string; team?: string }> | null | undefined,
): { home: number; away: number } {
  let home = 0;
  let away = 0;
  if (!Array.isArray(events)) return { home, away };
  for (const ev of events) {
    if (!ev || ev.type !== "goal") continue;
    if (ev.team === "home") home += 1;
    else if (ev.team === "away") away += 1;
  }
  return { home, away };
}

function serializePublicMatchInternal(
  rawRow: MatchRow,
  now: number,
  slim: boolean,
): ClientMatch {
  // Score jamais persisté (NULL) mais chronologie présente : on sert le score
  // déduit des buts — un « 0:0 » ne doit jamais contredire la timeline des buteurs.
  const derived = deriveScoreFromEvents(rawRow.events);
  const scoredRow: MatchRow =
    rawRow.homeScore == null || rawRow.awayScore == null
      ? {
          ...rawRow,
          homeScore: rawRow.homeScore ?? derived.home,
          awayScore: rawRow.awayScore ?? derived.away,
        }
      : rawRow;
  const cleanEvents = sanitizeMatchEvents(
    scoredRow.events,
    scoredRow.homeScore,
    scoredRow.awayScore,
  );
  const { redHome: cleanRedHome, redAway: cleanRedAway } =
    reconcileRedCardCounts(
      scoredRow.events,
      cleanEvents,
      scoredRow.redHome,
      scoredRow.redAway,
    );
  // Un match virtuel n'a pas de mi-temps : pas de score à la pause à afficher.
  const virtualHt = null as { home: number; away: number } | null;

  const m: MatchRow = {
    ...scoredRow,
    ...(virtualHt
      ? {
          htHomeScore: scoredRow.htHomeScore ?? virtualHt.home,
          htAwayScore: scoredRow.htAwayScore ?? virtualHt.away,
        }
      : {}),
    minute:
      scoredRow.source === "manual" && scoredRow.status === "live"
        ? normalizeRealLiveMinuteLabel(scoredRow, now)
        : scoredRow.source === "virtual" && scoredRow.status === "live"
          ? formatVirtualClock(
              virtualElapsedSeconds(
                scoredRow.startsAt.getTime(),
                now,
                resolveVirtualDurationSeconds(scoredRow.virtualDurationSeconds),
              ),
              resolveVirtualDurationSeconds(scoredRow.virtualDurationSeconds),
            )
          : scoredRow.status === "finished" && scoredRow.source === "virtual"
            ? VIRTUAL_ENDED_LABEL
            : scoredRow.minute,
    events: cleanEvents,
    redHome: cleanRedHome,
    redAway: cleanRedAway,
  };
  const isReal = m.source === "manual";

  const {
    regime: _regime,
    homeForm: _homeForm,
    awayForm: _awayForm,
    scenarioLocked: _scenarioLocked,
    scenarioNonce: _scenarioNonce,
    tickHistory: _tickHistory,
    scriptedEvents: _scriptedEvents,
    ...publicMatch
  } = m;
  void _regime;
  void _homeForm;
  void _awayForm;
  void _scenarioLocked;
  void _scenarioNonce;
  void _tickHistory;
  void _scriptedEvents;

  const normalizedStatus: ClientMatch["status"] =
    m.status === "live" || m.status === "finished" ? m.status : "upcoming";

  if (isReal) {
    // Match officiellement reporté / interrompu : le coup d'envoi peut être dépassé depuis
    // des heures, il ne doit jamais être présenté comme « coup d'envoi atteint ».
    const postponed =
      m.status !== "finished" &&
      (m.minute === "Reporté" ||
        Boolean(m.feedStatusNote?.startsWith("POSTPONED")));
    const kickoffReached = !postponed && isRealMatchKickoffReached(m, now);
    const postIncidentSuspended = isRealMatchPostIncidentSuspended(m, now);
    const feedStale = isRealMatchFeedStale(m, now);
    // A derived display score is not proof of a complete match timeline. Price
    // live markets only against the actual persisted scores, never the fallback.
    const pricingMatch = m.status === "live"
      ? { ...m, homeScore: rawRow.homeScore, awayScore: rawRow.awayScore }
      : m;
    const providerUnavailable = m.status === "live" && !getLiveQuote(
      m.homeTeam, m.awayTeam, pricingMatch.homeScore, pricingMatch.awayScore,
    );
    const effectiveSuspended =
      Boolean(m.suspended) ||
      kickoffReached ||
      postIncidentSuspended ||
      feedStale ||
      providerUnavailable;
    // Motif exposé au client (diagnostic « marchés grisés ») : une seule raison, la première
    // rencontrée dans l'ordre de priorité ci-dessus.
    const suspendReason = !effectiveSuspended
      ? null
      : m.suspended
        ? "admin"
        : kickoffReached
          ? "kickoff_reached"
          : postIncidentSuspended
            ? "post_incident"
            : feedStale
              ? "feed_stale"
              : "provider_unavailable";
    let markets: MarketGroup[];
    let marketCount: number;
    if (slim) {
      const built = buildRealMatchResultMarket(pricingMatch, now);
      const groups = built.result ? [built.result] : [];
      markets = m.status === "live" ? groups : clampMarketOdds(groups);
      marketCount = built.marketCount;
    } else {
      const groups = buildRealMatchMarkets(pricingMatch, now);
      markets = m.status === "live" ? groups : clampMarketOdds(groups);
      marketCount = markets.length;
    }
    const resGroup = markets.find((g) => g.key === "result");
    const missingResultOdds =
      !resGroup ||
      !resGroup.outcomes.some((o) => o.key === "home") ||
      !resGroup.outcomes.some((o) => o.key === "away") ||
      (m.oddsDraw != null &&
        !resGroup.outcomes.some((o) => o.key === "draw"));
    const liveHeadline = missingResultOdds
      ? m.status === "live" && !providerUnavailable
        ? computeRealLiveHeadline1x2Odds(m)
        : {
            oddsHome: m.oddsHome,
            oddsDraw: m.oddsDraw,
            oddsAway: m.oddsAway,
          }
      : null;
    const oddsHome =
      resGroup?.outcomes.find((o) => o.key === "home")?.odds ??
      liveHeadline!.oddsHome;
    const oddsDraw =
      resGroup?.outcomes.find((o) => o.key === "draw")?.odds ??
      liveHeadline!.oddsDraw;
    const oddsAway =
      resGroup?.outcomes.find((o) => o.key === "away")?.odds ??
      liveHeadline!.oddsAway;

    const {
      feedSyncedAt: _feedSyncedAt,
      feedFinishedAt: _feedFinishedAt,
      feedStatusNote: _feedStatusNote,
      ...cleanRealMatch
    } = publicMatch;
    void _feedSyncedAt;
    void _feedFinishedAt;
    void _feedStatusNote;

    const clockAnchor = buildServerClockAnchor(m, now);

    return {
      ...cleanRealMatch,
      status: normalizedStatus,
      startsAt: toIsoString(m.startsAt),
      finishedAt: toNullableIso(m.finishedAt),
      source: "manual" as const,
      homeLogo: teamLogo(m.homeTeam, m.homeLogo),
      awayLogo: teamLogo(m.awayTeam, m.awayLogo),
      oddsHome: m.status === "live" ? oddsHome : (clampDisplayOdds(oddsHome) ?? oddsHome),
      oddsDraw: m.status === "live" ? oddsDraw : (clampDisplayOdds(oddsDraw) ?? oddsDraw),
      oddsAway: m.status === "live" ? oddsAway : (clampDisplayOdds(oddsAway) ?? oddsAway),
      kickoffReached,
      postponed,
      suspended: effectiveSuspended,
      suspendReason,
      redHome: m.redHome ?? 0,
      redAway: m.redAway ?? 0,
      events: m.events ?? [],
      country: matchCountry(m),
      realStats: slim ? null : (m.realStats ?? null),
      htHomeScore: m.htHomeScore ?? m.realStats?.htHomeScore ?? null,
      htAwayScore: m.htAwayScore ?? m.realStats?.htAwayScore ?? null,
      externalId: m.externalId ?? null,
      autoSync: Boolean(m.autoSync ?? true),
      ...(clockAnchor ? { clockAnchor } : {}),
      markets,
      marketCount,
    };
  }

  const formOpts = {
    homeForm: m.homeForm ?? 1,
    awayForm: m.awayForm ?? 1,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? [],
    regime: m.regime ?? null,
    league: m.league ?? null,
    matchId: m.id,
  };

  // Match terminé : on sert ses marchés d'archive (grille d'ouverture, verrouillée côté UI)
  // au lieu d'une fiche vide. Les cotes live finales (`1,01` / `100,00`) n'ont aucune raison
  // d'apparaître ici.
  // Deux familles de marchés, comme deux moteurs :
  // - virtuel : grille courte et pricing propre, recalculés sur le temps réel restant ;
  // - réel : grille complète historique.
  const virtualInput =
    m.status === "finished" || (m.status !== "live" && m.source === "virtual")
      ? {
          home: m.homeTeam,
          away: m.awayTeam,
          homeScore: 0,
          awayScore: 0,
          elapsedSeconds: 0,
          homeForm: formOpts.homeForm,
          awayForm: formOpts.awayForm,
          durationSeconds: resolveVirtualDurationSeconds(m.virtualDurationSeconds),
        }
      : m.status === "live"
        ? {
            home: m.homeTeam,
            away: m.awayTeam,
            homeScore: m.homeScore ?? 0,
            awayScore: m.awayScore ?? 0,
            elapsedSeconds: virtualElapsedSeconds(
              m.startsAt.getTime(),
              now,
              resolveVirtualDurationSeconds(m.virtualDurationSeconds),
            ),
            homeForm: formOpts.homeForm,
            awayForm: formOpts.awayForm,
            durationSeconds: resolveVirtualDurationSeconds(m.virtualDurationSeconds),
          }
        : {
            home: m.homeTeam,
            away: m.awayTeam,
            homeScore: 0,
            awayScore: 0,
            elapsedSeconds: 0,
            homeForm: formOpts.homeForm,
            awayForm: formOpts.awayForm,
            durationSeconds: resolveVirtualDurationSeconds(m.virtualDurationSeconds),
          };
  let markets: MarketGroup[];
  let marketCount: number;
  if (slim) {
    const built = buildVirtualResultMarket(virtualInput);
    markets = clampMarketOdds(built.result ? [built.result] : []);
    marketCount = built.marketCount;
  } else {
    markets = clampMarketOdds(buildVirtualMarkets(virtualInput));
    marketCount = markets.length;
  }

  const resGroup = markets.find((g) => g.key === "result");
  const oddsHome =
    resGroup?.outcomes.find((o) => o.key === "home")?.odds ?? m.oddsHome;
  const oddsDraw = resGroup
    ? (resGroup.outcomes.find((o) => o.key === "draw")?.odds ?? m.oddsDraw)
    : m.oddsDraw;
  const oddsAway =
    resGroup?.outcomes.find((o) => o.key === "away")?.odds ?? m.oddsAway;

  // Statistiques live (possession, tirs…) : réservées au direct réel.
  const telemetry =
    m.status === "live" && m.source === "manual"
      ? computeMatchTelemetry(m)
      : undefined;
  const clockAnchor = buildServerClockAnchor(m, now);

  return {
    ...publicMatch,
    status: normalizedStatus,
    startsAt: toIsoString(m.startsAt),
    finishedAt: toNullableIso(m.finishedAt),
    source: "virtual" as const,
    virtualDurationSeconds: resolveVirtualDurationSeconds(m.virtualDurationSeconds),
    homeLogo: teamLogo(m.homeTeam, m.homeLogo),
    awayLogo: teamLogo(m.awayTeam, m.awayLogo),
    oddsHome: clampDisplayOdds(oddsHome) ?? oddsHome,
    oddsDraw: clampDisplayOdds(oddsDraw) ?? oddsDraw,
    oddsAway: clampDisplayOdds(oddsAway) ?? oddsAway,
    suspended: Boolean(m.suspended),
    suspendReason: m.suspended ? "admin" : null,
    redHome: m.redHome ?? 0,
    redAway: m.redAway ?? 0,
    events: m.events ?? [],
    country: matchCountry(m),
    ...(slim ? { realStats: null } : {}),
    ...(telemetry && !slim ? { telemetry } : {}),
    ...(clockAnchor ? { clockAnchor } : {}),
    markets,
    marketCount,
  };
}

export function serializePublicMatch(
  rawRow: MatchRow,
  now = Date.now(),
): ClientMatch {
  return serializePublicMatchInternal(rawRow, now, false);
}

/**
 * Version ultra-légère (~88 % d'octets en moins) pour le polling 5 s mobile (`GET /api/matches/slim`).
 * Construit réellement le seul groupe `result` (sans pricer les ~100 autres marchés), tout en
 * conservant le `marketCount` exact, les scores, la minute, les cartons rouges et les logos.
 * `GET /api/matches/[id]` sert les marchés complets + `realStats` + `telemetry` à la demande.
 */
export function serializeSlimPublicMatch(
  rawRow: MatchRow,
  now = Date.now(),
): ClientMatch {
  return serializePublicMatchInternal(rawRow, now, true);
}
