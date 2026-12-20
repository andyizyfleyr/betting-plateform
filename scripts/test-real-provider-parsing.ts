import assert from "node:assert/strict";
import { getLiveQuote, parseFeed, parseFlatFeed, parseGameLines, parseGameEvents, teamKey } from "../src/lib/odds-1xbet";

const now = Date.now();
const game = {
  id: 123, sport: { id: 1 }, opponent1: { fullName: "Alpha" }, opponent2: { fullName: "Beta" },
  scores: { scoreOpp1: null as unknown, scoreOpp2: "0" },
  eventGroups: [
    { groupId: 1, events: [[{ type: 1, cf: 2 }, { type: 2, cf: 3 }, { type: 3, cf: 4 }]] },
    { groupId: 2, events: [[
      { type: 7, cf: 2, parameter: null }, { type: 8, cf: 2, parameter: null },
      { type: 7, cf: 2, parameter: 0 }, { type: 8, cf: 2, parameter: 0 },
    ]] },
  ],
};
const g = globalThis as unknown as Record<string, unknown>;
const key = "__pulse1xbetLiveFeed";
const previous = g[key];
try {
  for (const invalid of [null, "", "  ", false, [], {}]) {
    game.scores.scoreOpp1 = invalid;
    const parsed = parseFeed([game], true, now);
    assert.equal(parsed[0]?.homeScore, null, `missing home score ${String(invalid)}`);
    g[key] = { at: now, quotes: parsed, inFlight: null, lastError: null };
    assert.equal(getLiveQuote("Alpha", "Beta", 0, 0), null, "missing score is not 0-0");
    assert.deepEqual(parsed[0]?.handicaps, [{line:0, home:2, away:2}], "missing handicap parameter must not become 0");
  }
  game.scores.scoreOpp1 = "0";
  const parsed = parseFeed([game], true, now);
  g[key] = { at: now, quotes: parsed, inFlight: null, lastError: null };
  assert.equal(getLiveQuote("Alpha", "Beta", 0, 0)?.homeScore, 0, "explicit zero remains valid");
  const flat = parseFlatFeed([{
    ...game, startTs: now / 1000, events: [
      { groupId: 1, type: 1, cf: 2 }, { groupId: 1, type: 2, cf: 3 }, { groupId: 1, type: 3, cf: 4 },
      { groupId: 2, type: 7, cf: 2, parameter: null }, { groupId: 2, type: 8, cf: 2, parameter: null },
    ],
  }]);
  assert.deepEqual(flat[0]?.handicaps, [], "flat feed must not invent a zero handicap");
  const detailed = parseGameLines({ id:123, eventGroups: [{ groupId:2, events: [[
    { type:7, cf:2, parameter:null }, { type:8, cf:2, parameter:null },
    { type:7, cf:2, parameter:0 }, { type:8, cf:2, parameter:0 },
  ]] }] }, 123, now);
  assert.deepEqual(detailed?.handicaps, [{line:0,home:2,away:2}], "detailed feed requires an explicit line");
  const pair = [[{ type:9, parameter:2.5, cf:1.9 }, { type:10, parameter:2.5, cf:1.9 }]];
  const suspended = { ...game, eventGroups:[...game.eventGroups, {groupId:17, events:pair}],
    centralBlockEventGroups:[{groupId:17, blocked:true, events:pair}] };
  assert.deepEqual(parseFeed([suspended], true, now)[0]?.totals, [], "blocked central group must not fall back to open list");
  assert.equal(parseFeed([{...game, blocked:true}], true, now).length, 0, "blocked event");
  assert.equal(parseFeed([{...game, eventGroups:[{...game.eventGroups[0], blocked:true}]}], true, now).length, 0, "blocked 1X2");
  const oneBlocked = { ...game,
    eventGroups:[...game.eventGroups,{groupId:17,events:[[{type:9,parameter:2.5,cf:1.9,blocked:true}]]}],
    centralBlockEventGroups:[{groupId:17,events:[...pair,[{type:9,parameter:3.5,cf:2},{type:10,parameter:3.5,cf:1.8}]]}],
  };
  const one = parseFeed([oneBlocked],true,now)[0];
  assert.deepEqual(one.totals.map(t=>t.line),[3.5], "blocked line must not be revived from central list");
  assert.deepEqual(one.blockedLines,[{groupId:17,line:2.5}]);
  const blockedDetails = { id:123, eventGroups:[
    {groupId:17, blocked:true, events:pair},
    {groupId:136, blocked:true, events:[[{type:731, cf:4, eventParams:{params:[0,0]}}]]},
  ] };
  assert.deepEqual(parseGameLines(blockedDetails, 123, now)?.totals, []);
  assert.deepEqual(parseGameLines(blockedDetails, 123, now)?.exactScore, []);
  assert.deepEqual(parseGameEvents(blockedDetails, 123, now).exactScore, []);
  assert.equal(parseGameLines({...blockedDetails, blocked:true}, 123, now), null);
  assert.equal(teamKey("TSV 1860 Munich"), "tsv 1860 munich", "numeric team name is meaningful");
  const baseQuote = {...parsed[0], homeScore:0, awayScore:0, fetchedAt:Date.now(), gameId:123};
  const setQuotes = (quotes: typeof baseQuote[]) => { g[key] = {at:Date.now(),quotes,inFlight:null,lastError:null}; };
  for (const suffix of ["women", "w", "u19", "b", "ii", "2"]) {
    setQuotes([{...baseQuote,homeKey:`alpha ${suffix}`}]);
    assert.equal(getLiveQuote("Alpha", "Beta", 0, 0), null, `must distinguish qualifier ${suffix}`);
  }
  setQuotes([{...baseQuote,homeKey:"alpha women"}]);
  assert(getLiveQuote("Alpha W", "Beta", 0, 0), "common women's notation matches");
  setQuotes([baseQuote, {...baseQuote,gameId:456}]);
  assert.equal(getLiveQuote("Alpha", "Beta", 0, 0), null, "ambiguous simultaneous fixtures must not be guessed");
  setQuotes([baseQuote, {...baseQuote,gameId:456,homeScore:1}]);
  assert.equal(getLiveQuote("Alpha", "Beta", 0, 0)?.gameId, 123, "a unique matching score remains usable");
  console.log("Real provider parsing: missing scores and missing handicap lines fail closed");
} finally { g[key] = previous; }
