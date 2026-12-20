import assert from "node:assert/strict";
import { getLiveQuote, parseFeed, parseFlatFeed, parseGameLines } from "../src/lib/odds-1xbet";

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
  console.log("Real provider parsing: missing scores and missing handicap lines fail closed");
} finally { g[key] = previous; }
