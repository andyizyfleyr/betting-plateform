import assert from "node:assert/strict";
import { buildRealMatchMarkets, buildRealMatchResultMarket, realMatchOddsFor } from "../src/lib/markets";
import { getLiveQuote } from "../src/lib/odds-1xbet";
import { serializeSlimPublicMatch } from "../src/lib/match-serializer";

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
