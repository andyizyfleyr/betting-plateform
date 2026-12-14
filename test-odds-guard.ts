/**
 * Test du garde-fou « faille cotes » : sur un match live couvert par le book, les familles
 * BTTS/totaux/handicaps ne doivent jamais afficher de cotes modèle/stockées quand le prix
 * book live est absent (scénario Kairat–Craiova0-3,84e min : BTTS Oui1,17 au lieu de6,10).
 * Lancement : PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx test-odds-guard.ts
 */
import type { RealMatchInput } from "@/lib/markets";

async function main() {
  process.env.PARTYKIT_HOST ??= "x";
  process.env.PARTYKIT_SECRET ??= "x";
  delete process.env.ODDS_PROVIDER; // provider ON par défaut

  const { buildRealMatchMarkets, oddsProviderDebug } = await import(
    "@/lib/markets"
  );
  const { teamKey } = await import("@/lib/odds-1xbet");

  const HOME = "Kairat Almaty";
  const AWAY = "Universitatea Craiova";

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const baseQuote = (over: Record<string, unknown>): any => ({
    isLive: true,
    gameId: null,
    homeKey: teamKey(HOME),
    awayKey: teamKey(AWAY),
    homeName: HOME,
    awayName: AWAY,
    league: "Conference League",
    startTs: Math.floor(Date.parse("2026-12-10T15:30:00Z") / 1000),
    homeScore: 0,
    awayScore: 3,
    timeSec: 84 * 60,
    oddsHome: 3.42,
    oddsDraw: 3.27,
    oddsAway: 2.18,
    doubleChance: { "1X": 1.7, "12": 1.35, X2: 1.24 },
    totals: [
      { line: 2.5, over: 2.02, under: 1.81 },
      { line: 3.5, over: 4.08, under: 1.235 },
    ],
    teamTotals: { home: [], away: [] },
    handicaps: [{ line: -0.5, home: 2.26, away: 1.72 }],
    blocked: false,
    fetchedAt: Date.now(),
    ...over,
  });

  const m: RealMatchInput = {
    id: 244,
    homeTeam: HOME,
    awayTeam: AWAY,
    status: "live",
    startsAt: new Date("2026-12-10T15:30:00Z"),
    minute: null,
    homeScore: 0,
    awayScore: 3,
    htHomeScore: 0,
    htAwayScore: 2,
    redHome: 0,
    redAway: 0,
    oddsHome: 3.42,
    oddsDraw: 3.27,
    oddsAway: 2.18,
    externalId: "401915737",
    autoSync: true,
    events: [],
    realStats: { clockSeconds: 84 * 60 + 4, clockPeriod: "2" } as any,
    markets: null,
  };

  const STATE = ["btts", "total_ou", "home_total", "away_total", "handicap_asian"];
  let failures = 0;
  const check = (cond: boolean, label: string): void => {
    console.log(`${cond ? "OK  " : "ÉCHEC"} ${label}`);
    if (!cond) failures++;
  };
  const keys = (g: { key: string }[]): string[] => g.map((x) => x.key);
  const seedCache = (name: string, quotes: unknown[]): void => {
    (globalThis as any)[name] = {
      at: Date.now(),
      lastError: null,
      quotes,
    };
  };
  const seedLine = (quotes: unknown[]): void =>
    seedCache("__pulse1xbetLineFeed", quotes);
  const seedLive = (quotes: unknown[]): void =>
    seedCache("__pulse1xbetLiveFeed", quotes);

  // 1. Quote live inexploitable (score nul sur la ligne) mais affiche couverte par le
  //    book (détection via le flux de ligne) : familles d'état entièrement masquées.
  seedLine([baseQuote({ homeScore: null, awayScore: null })]);
  seedLive([]);
  let groups = buildRealMatchMarkets(m);
  let ks = keys(groups);
  check(
    !STATE.some((k) => ks.includes(k)),
    `1. quote absente + affiche couverte → marchés d'état masqués (présents : ${ks.join(",") || "aucun"})`,
  );
  check(oddsProviderDebug(m).bookDomain === true, "1b. oddsDebug.bookDomain = true");
  check(oddsProviderDebug(m).quote === false, "1c. oddsDebug.quote = false");
  // À0-3 la84e, les issues1x2 sont acquises (aucune issue ouverte) : absence normale.
  check(!ks.includes("result"), "1d. 1x2 absent (issues acquises à0-3/84e)");

  // 1e. Fenêtre « isolate frais » (aucun cache n'a jamais rafraîchi) + match tracé :
  //     repli prudentiel — les marchés d'état masqués tant que le book n'a pas donné son avis.
  delete (globalThis as any).__pulse1xbetLineFeed;
  delete (globalThis as any).__pulse1xbetLineFeedExtra;
  delete (globalThis as any).__pulse1xbetLiveFeed;
  groups = buildRealMatchMarkets(m);
  ks = keys(groups);
  check(
    !STATE.some((k) => ks.includes(k)),
    `1e. isolate frais + externalId → marchés d'état masqués (${ks.join(",") || "aucun"})`,
  );
  const dbgFresh = oddsProviderDebug(m);
  check(dbgFresh.coverage === "unknown", `1f. coverage = unknown (${dbgFresh.coverage})`);
  check(dbgFresh.bookDomain === true, "1g. bookDomain prudentiel = true");

  // 2. Provider OFF → repli modèle complet (comportement d'avant la faille).
  process.env.ODDS_PROVIDER = "off";
  groups = buildRealMatchMarkets(m);
  ks = keys(groups);
  check(
    ks.includes("btts") && ks.includes("total_ou"),
    `2. provider off → modèle complet (présents : ${ks.join(",") || "aucun"})`,
  );
  delete process.env.ODDS_PROVIDER;

  // 3. Quote live avec prix book mais catalogue gameLines indisponible :
  //    BTTS masqué (pas de prix book), totaux/handicap aux cotes book.
  seedLive([baseQuote({})]);
  groups = buildRealMatchMarkets(m);
  ks = keys(groups);
  check(!ks.includes("btts"), `3. quote sans catalogue → BTTS masqué (${ks.join(",")})`);
  const tot: any = groups.find((g) => g.key === "total_ou");
  const o35 = tot?.outcomes?.find((o: any) => o.key === "ou_3_5_over");
  check(o35?.odds === 4.08, `3b. Total +3,5 aux cotes book (4,08) → ${o35?.odds}`);
  check(oddsProviderDebug(m).quote === true, "3c. oddsDebug.quote = true");
  check(ks.includes("handicap_asian"), "3d. handicap book présent");

  // 4. Flux chargés avec succès mais sans cette affiche (hors book) → modèle autorisé.
  const other: any = baseQuote({});
  other.homeKey = teamKey("FC Basel");
  other.awayKey = teamKey("FC Thun");
  seedLine([other]);
  seedLive([other]);
  groups = buildRealMatchMarkets(m);
  ks = keys(groups);
  check(oddsProviderDebug(m).coverage === "uncovered", "4b. coverage = uncovered");
  check(
    ks.includes("btts") && ks.includes("total_ou"),
    `4. affiche hors book → modèle autorisé (${ks.join(",") || "aucun"})`,
  );

  if (failures > 0) {
    console.error(`\n${failures} échec(s)`);
    process.exit(1);
  }
  console.log("\nTOUS LES TESTS OK");
}

void main();
