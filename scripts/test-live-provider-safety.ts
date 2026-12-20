import assert from "node:assert/strict";
import { betOutcomeAlreadyDecided, buildRealMatchMarkets, buildRealMatchResultMarket, realMatchOddsFor } from "../src/lib/markets";
import { getLiveQuote } from "../src/lib/odds-1xbet";
import { serializePublicMatch, serializeSlimPublicMatch } from "../src/lib/match-serializer";

const now = Date.now();
const match = {
  id: 8729, source: "manual", sport: "football", homeTeam: "Alpha", awayTeam: "Beta",
  status: "live", startsAt: new Date(now - 60 * 60_000), minute: "60'",
  homeScore: 1, awayScore: 0, oddsHome: 2.1, oddsDraw: 3.4, oddsAway: 3.5,
  externalId: "test-8729", autoSync: true, suspended: false, redHome: 0, redAway: 0,
  events: [], realStats: null, feedSyncedAt: new Date(now),
};
const quote = {
  isLive: true, gameId: null, homeKey: "alpha", awayKey: "beta", homeName: "Alpha", awayName: "Beta",
  league: null, startTs: null, homeScore: 1, awayScore: 0, timeSec: 3600,
  oddsHome: 1.41, oddsDraw: 4.8, oddsAway: 12, doubleChance: null,
  totals: [{ line: 2.5, over: 1.64, under: 2.34 }],
  teamTotals: { home: [], away: [] }, handicaps: [], blocked: false, fetchedAt: now,
};
const globalCache = globalThis as unknown as Record<string, unknown>;
const key = "__pulse1xbetLiveFeed";
const previous = globalCache[key];
const install = (overrides: Record<string, unknown> = {}, cacheOverrides: Record<string, unknown> = {}) => {
  globalCache[key] = { at: now, quotes: [{ ...quote, ...overrides }], inFlight: null, lastError: null, count: 50, countError: null, ...cacheOverrides };
};
try {
  install();
  assert(getLiveQuote("Alpha", "Beta", 1, 0));
  const slim = buildRealMatchResultMarket(match, now);
  const full = buildRealMatchMarkets(match, now);
  assert.deepEqual(slim.result?.outcomes.map((o) => o.odds), [1.41, 4.8, 12]);
  assert.deepEqual(full.find((g) => g.key === "result")?.outcomes, slim.result?.outcomes);
  const total = full.find((g) => g.key === "total_ou");
  assert(total?.rows?.length);
  for (const row of total.rows) for (const outcome of row.outcomes) {
    assert.equal(outcome.odds, total.outcomes.find((o) => o.key === outcome.key)?.odds);
    assert.equal(realMatchOddsFor(match, "total_ou", outcome.key, now)?.odds, outcome.odds);
  }
  assert.equal(total.rows[0].outcomes[0].odds, 1.64);
  assert(!full.some((g) => g.key === "result_total"), "no model-only live market");
  assert.equal(realMatchOddsFor(match, "result", "home", now)?.odds, 1.41);
  const updated = { ...quote, oddsHome: 1.42, fetchedAt: Date.now() };
  install(updated);
  assert.equal(buildRealMatchResultMarket(match, Date.now()).result?.outcomes[0].odds, 1.42, "new provider prices are immediate");
  // Les marchés réels restent ouverts en fin de match si le fournisseur et le flux sont fiables.
  for (const minute of ["87'", "88'", "90'", "90+5'"]) {
    install({ fetchedAt: Date.now() });
    const late = { ...match, minute, startsAt: new Date(now - 100 * 60_000) };
    const lateSlim = buildRealMatchResultMarket(late, now);
    const lateFull = buildRealMatchMarkets(late, now);
    assert.deepEqual(lateSlim.result?.outcomes.map((o) => o.odds), [1.41, 4.8, 12], minute);
    assert.deepEqual(lateFull.find((g) => g.key === "result")?.outcomes, lateSlim.result?.outcomes, minute);
    assert.equal(realMatchOddsFor(late, "result", "home", now)?.odds, 1.41, minute);
    for (const outcome of ["home", "draw", "away"]) {
      assert.equal(betOutcomeAlreadyDecided("manual", "result", outcome, 1, 0, minute), false, `${minute} ${outcome}`);
    }
    for (const serialized of [serializePublicMatch(late as never, now), serializeSlimPublicMatch(late as never, now)]) {
      assert.equal(serialized.suspended, false, minute);
      assert.equal(serialized.suspendReason, null, minute);
      assert.equal(serialized.markets.find((g) => g.key === "result")?.outcomes[0]?.odds, 1.41, minute);
    }
    assert.equal(serializeSlimPublicMatch({ ...late, suspended: true } as never, now).suspended, true, "operator suspension remains active");
    assert.equal(serializeSlimPublicMatch({ ...late, lastGoalAt: new Date(now - 1_000) } as never, now).suspendReason, "post_incident");
    assert.equal(serializeSlimPublicMatch({ ...late, feedSyncedAt: new Date(now - 91_000) } as never, now).suspendReason, "feed_stale");
    install({ blocked: true });
    assert.equal(serializeSlimPublicMatch(late as never, now).suspendReason, "provider_unavailable");
    assert.equal(realMatchOddsFor(late, "result", "home", now), null, "blocked provider remains unavailable");
    install();
    assert.equal(buildRealMatchMarkets({ ...late, status: "finished" }, now).length, 0, "finished match remains closed");
    assert.equal(realMatchOddsFor({ ...late, status: "finished" }, "result", "home", now), null);
  }
  // No artificial cap on the number of possible future goals in a real 1X2.
  assert.equal(betOutcomeAlreadyDecided("manual", "result", "away", 20, 0, 89), false);
  // Virtual markets retain their previous lock and unknown selections still fail lookup.
  assert.equal(betOutcomeAlreadyDecided("virtual", "result", "home", 1, 0, 90), true);
  assert.equal(realMatchOddsFor(match, "result", "unknown", now), null);
  assert.equal(betOutcomeAlreadyDecided("manual", "first_team_to_score", "home", 1, 0, 60), true);

  // Provider quarter handicaps cannot be settled by the existing win/loss/push engine.
  install({ handicaps: [
    { line: -1.25, home: 1.8, away: 2.0 },
    { line: -1.5, home: 2.2, away: 1.7 },
  ] });
  const handicap = buildRealMatchMarkets(match, now).find((g) => g.key === "handicap_asian");
  assert(handicap?.outcomes.some((o) => o.key === "ha_m1_5_home"));
  assert(!handicap?.outcomes.some((o) => o.key.includes("1_25")), "quarter lines are not offered");
  assert.equal(realMatchOddsFor(match, "handicap_asian", "ha_m1_25_home", now), null);
  install({ handicaps: [{ line: -1.25, home: 1.8, away: 2.0 }] });
  assert(!buildRealMatchMarkets(match, now).some((g) => g.key === "handicap_asian"));
  install();
  // The same quarter-line guard applies before kickoff; it must not alter the
  // provider's supported full/half lines or create a model price for the quarter.
  const lineKey = "__pulse1xbetLineFeed";
  const oldLine = globalCache[lineKey];
  try {
    const startsAt = new Date(now + 60 * 60_000);
    globalCache[lineKey] = { at: now, quotes: [{ ...quote, isLive:false, startTs:startsAt.getTime()/1000,
      homeScore:null, awayScore:null, handicaps:[
        {line: -1.25, home:1.8, away:2}, {line:-1.5, home:2.2, away:1.7},
      ], fetchedAt:now }], inFlight:null, lastError:null };
    const prematch = { ...match, status:"upcoming", startsAt };
    const preHandicap = buildRealMatchMarkets(prematch, now).find(g => g.key === "handicap_asian");
    assert(preHandicap?.outcomes.some(o => o.key === "ha_m1_5_home"));
    assert(!preHandicap?.outcomes.some(o => o.key.includes("1_25")));
    assert.equal(realMatchOddsFor(prematch, "handicap_asian", "ha_m1_25_home", now), null);
  } finally { globalCache[lineKey] = oldLine; }
  // A local missing/invalid score cannot be guessed as 0-0 even if the provider is at 0-0.
  install({ homeScore: 0, awayScore: 0 });
  for (const invalid of [null, undefined, -1, 1.5, NaN]) {
    const missing = { ...match, homeScore: invalid, awayScore: 0 };
    assert.deepEqual(buildRealMatchMarkets(missing, now), []);
    assert.equal(buildRealMatchResultMarket(missing, now).marketCount, 0);
    assert.equal(realMatchOddsFor(missing, "result", "home", now), null);
    assert.equal(serializeSlimPublicMatch(missing as never, now).suspendReason, "provider_unavailable");
  }
  install();
  install({ oddsAway: 48 });
  const large = serializeSlimPublicMatch(match as never, now);
  assert.equal(large.oddsAway, 48, "live quotes are not silently clamped");
  assert.equal(realMatchOddsFor(match, "result", "away", now)?.odds, 48);
  for (const [description, overrides, cache] of [
    ["expired quote despite new attempt", { fetchedAt: now - 31_000 }, {}],
    ["provider error", {}, { lastError: "timeout" }],
    ["blocked", { blocked: true }, {}],
    ["different score", { homeScore: 0 }, {}],
    ["unknown score", { homeScore: null }, {}],
    ["future timestamp", { fetchedAt: now + 100_000 }, {}],
  ] as const) {
    install(overrides, cache);
    assert.equal(getLiveQuote("Alpha", "Beta", 1, 0), null, description);
    assert.deepEqual(buildRealMatchMarkets(match, now), [], description);
    assert.equal(buildRealMatchResultMarket(match, now).marketCount, 0, description);
    assert.equal(realMatchOddsFor(match, "result", "home", now), null, description);
    const serialized = serializeSlimPublicMatch(match as never, now);
    assert.equal(serialized.suspended, true, description);
    assert.equal(serialized.suspendReason, "provider_unavailable", description);
  }
  console.log("Live provider safety: availability, score, age, suspension, 1x2 and row pricing OK");
} finally { globalCache[key] = previous; }
