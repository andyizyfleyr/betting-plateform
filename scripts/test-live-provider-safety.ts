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
  // Provider totals and double chance survive the 90-minute clock, but a
  // threshold already crossed is removed rather than becoming a bettable quote.
  install({ doubleChance:{"1X":1.1,"12":1.4,"X2":2.8}, totals:[
    {line:0.5,over:1.2,under:4}, {line:2.5,over:1.64,under:2.34},
  ] });
  const injury = {...match, minute:"90+5’", startsAt:new Date(now - 110*60_000),
    realStats:{clockPeriod:2, clockSeconds:5700, updatedAt:new Date(now).toISOString()} };
  const lateGroups = buildRealMatchMarkets(injury, now);
  assert.equal(lateGroups.find(g=>g.key==="double_chance")?.outcomes.length,3);
  const lateTotal = lateGroups.find(g=>g.key==="total_ou")!;
  assert(lateTotal.outcomes.some(o=>o.key==="ou_2_5_over" && o.odds===1.64));
  assert(!lateTotal.outcomes.some(o=>o.key.startsWith("ou_0_5_")), "already crossed total is not offered");
  assert.equal(realMatchOddsFor(injury,"total_ou","ou_2_5_over",now)?.odds,1.64);
  assert.equal(betOutcomeAlreadyDecided("manual","total_ou","ou_2_5_over",1,0,"90+5’"),false);
  assert.equal(betOutcomeAlreadyDecided("manual","total_ou","ou_0_5_under",1,0,"90+5’"),true);
  assert.equal(betOutcomeAlreadyDecided("manual","btts","oui",1,1,"75’"),true);
  assert.equal(betOutcomeAlreadyDecided("manual","btts","oui",1,0,"90+5’"),false);

  // Half-time and first-half stoppage are distinct at both the displayed market
  // and bet validation. A cached half market is hidden once the half ends.
  const linesKey = "__pulse1xbetGameLines", oldLines = globalCache[linesKey], gameId=876543;
  try {
    install({gameId, homeScore:0, awayScore:0, fetchedAt:Date.now()});
    const lines: import("../src/lib/odds-1xbet").GameLinesQuote = {gameId,at:now,preMatch:false,totals:[],handicaps:[],teamTotals:{home:[],away:[]},
      exactScore:[],otherScoreOdds:null,btts:null,resultBtts:{home:null,draw:null,away:null},
      dcBtts:{"1X":null,"12":null,"X2":null},subGames:[{kind:"h1",name:"1ère mi-temps",
        result:{home:2,draw:3,away:4},totals:[{line:0.5,over:1.9,under:1.9}],handicaps:[]}]};
    globalCache[linesKey] = new Map([[gameId,{at:now,quote:lines,inFlight:null,lastError:null,
      liveContext:{home:"Alpha",away:"Beta",homeScore:0,awayScore:0}}]]);
    const first = {...match,homeScore:0,awayScore:0,minute:"45+2’",startsAt:new Date(now-50*60_000),
      realStats:{clockPeriod:1,clockSeconds:2820,updatedAt:new Date(now).toISOString()}};
    const groups = buildRealMatchMarkets(first, now);
    assert(groups.some(g=>g.key==="ht_result"),"first half remains in play during added time");
    assert(groups.some(g=>g.key==="ht_total_ou"),"first half total remains in play during added time");
    assert.equal(realMatchOddsFor(first,"ht_result","home",now)?.odds,2);
    assert.equal(betOutcomeAlreadyDecided("manual","ht_result","home",0,0,"45+2’"),false);
    assert.equal(betOutcomeAlreadyDecided("manual","ht_total_ou","ht_ou_0_5_over",0,0,"45+2’"),false);
    assert.equal(betOutcomeAlreadyDecided("manual","ht_total_ou","ht_ou_0_5_over",1,0,"45+2’"),true);
    assert.equal(betOutcomeAlreadyDecided("manual","ht_result","home",0,0,"MT"),true);
    const half = {...first,minute:"MT",realStats:{...first.realStats,clockPeriod:1,clockSeconds:2700}};
    assert(!buildRealMatchMarkets(half, now).some(g=>g.key==="ht_result" || g.key==="ht_total_ou"));
    assert.equal(realMatchOddsFor(half,"ht_result","home",now),null);
    // Exact-score quotes are taken only from score-checked detailed lines;
    // a score that the match has already exceeded cannot be selected.
    lines.exactScore = [{home:0,away:0,odds:8},{home:1,away:0,odds:3}];
    const context = (globalCache[linesKey] as Map<number,{liveContext:{home:string;away:string;homeScore:number;awayScore:number}}>).get(gameId)!;
    context.liveContext.homeScore = 1;
    install({gameId,homeScore:1,awayScore:0,totals:[],fetchedAt:Date.now()});
    const finalMinutes = {...injury,gameId,homeScore:1,awayScore:0};
    const exact = buildRealMatchMarkets(finalMinutes, now).find(g=>g.key==="score_exact");
    assert(exact?.outcomes.some(o=>o.key==="1_0" && o.odds===3));
    assert(!exact?.outcomes.some(o=>o.key==="0_0"));
    assert.equal(realMatchOddsFor(finalMinutes,"score_exact","0_0",now),null);
    assert.equal(realMatchOddsFor(finalMinutes,"score_exact","1_0",now)?.odds,3);
    assert.equal(betOutcomeAlreadyDecided("manual","score_exact","0_0",1,0,"90+5’"),true);
    assert.equal(betOutcomeAlreadyDecided("manual","score_exact","1_0",1,0,"90+5’"),false);
    context.liveContext.homeScore = 0;
    // New list-level suspension must override older detailed quotes, without
    // globally suppressing unrelated first-half submarkets.
    lines.totals = [{line:2.5,over:1.9,under:1.9}];
    lines.btts = {yes:1.8,no:2};
    lines.exactScore = [{home:0,away:0,odds:5}];
    install({gameId,homeScore:0,awayScore:0,totals:[],blockedGroupIds:[17,19,136],fetchedAt:Date.now()});
    const blocked = buildRealMatchMarkets(first, now);
    assert(!blocked.some(g=>["total_ou","btts","score_exact"].includes(g.key)),"blocked groups cannot be resurrected by cached detail");
    assert(blocked.some(g=>g.key==="ht_result"),"unrelated submarket remains available");
    lines.totals = [{line:2.5,over:1.9,under:1.9},{line:3.5,over:2,under:1.8}];
    install({gameId,homeScore:0,awayScore:0,totals:[{line:3.5,over:2,under:1.8}],
      blockedLines:[{groupId:17,line:2.5}],fetchedAt:Date.now()});
    const selective = buildRealMatchMarkets(first,now).find(g=>g.key==="total_ou");
    assert(selective?.outcomes.some(o=>o.key==="ou_3_5_over"));
    assert(!selective?.outcomes.some(o=>o.key.startsWith("ou_2_5_")),"blocked line must not return from detailed cache");
  } finally { globalCache[linesKey]=oldLines; }
  install();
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
