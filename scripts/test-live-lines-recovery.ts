import assert from "node:assert/strict";
import { ensureGameLinesForMatch, getGameLines } from "../src/lib/odds-1xbet";

const g = globalThis as unknown as Record<string, unknown>;
const keys = ["__pulse1xbetLiveFeed", "__pulse1xbetGameLines"];
const prior = keys.map(k => g[k]);
const oldFetch = globalThis.fetch;
const now = Date.now();
const quote = {
  isLive: true, gameId: 123456, homeKey: "rayo", awayKey: "malaga",
  homeName: "Rayo", awayName: "Malaga", homeScore: 1, awayScore: 1,
  blocked: false, fetchedAt: now,
};
const context = { status: "live", homeScore: 1, awayScore: 1, startsAt: new Date(now - 3600000) };
const valid = { id: 123456, eventGroups: [{ groupId: 17, events: [[
  { type: 9, parameter: 2.5, cf: 1.9 }, { type: 10, parameter: 2.5, cf: 1.9 },
]] }] };
async function run() {
  const calls: string[] = [];
  g[keys[0]] = { at: now, quotes: [quote], inFlight: null, lastError: null };
  g[keys[1]] = new Map();
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return calls.length === 1 ? new Response(null, { status: 204 }) : Response.json(valid);
  };
  // Team aliases use the same conservative matching as the actual live quote.
  await ensureGameLinesForMatch("Rayo", "Malaga", 1000, context);
  assert.equal(calls.length, 2, "HTTP 204 triggers live fallback");
  assert.match(calls[1], /main-live-feed/);
  assert.deepEqual(getGameLines(123456)?.totals, [{ line: 2.5, over: 1.9, under: 1.9 }]);
  quote.homeScore = 2;
  assert.equal(getGameLines(123456), null, "old live lines are not reused after a goal");
  quote.homeScore = 1;
  quote.blocked = true;
  assert.equal(getGameLines(123456), null, "blocked reference disables cached lines");
  quote.blocked = false;
  quote.fetchedAt = Date.now() - 31_000;
  assert.equal(getGameLines(123456), null, "expired reference disables cached lines");
  // A score change while the fallback request is in flight must not publish its result.
  quote.fetchedAt = Date.now();
  g[keys[1]] = new Map();
  globalThis.fetch = async (url) => {
    if (String(url).includes("main-line-feed")) return new Response(null, { status: 204 });
    quote.homeScore = 2;
    return Response.json(valid);
  };
  await ensureGameLinesForMatch("Rayo", "Malaga", 1000, context);
  assert.equal(getGameLines(123456), null, "no late catalogue after a score change");
  quote.homeScore = 1;
  for (const [label, response] of [
    ["wrong event id", { ...valid, id: 123457 }],
    ["mismatched score", { ...valid, scores: { scoreOpp1: 2, scoreOpp2: 1 } }],
  ] as const) {
    quote.fetchedAt = Date.now();
    g[keys[1]] = new Map();
    globalThis.fetch = async (url) => String(url).includes("main-line-feed")
      ? new Response(null, {status: 204}) : Response.json(response);
    await ensureGameLinesForMatch("Rayo", "Malaga", 1000, context);
    assert.equal(getGameLines(123456), null, label);
  }
  // Même après plusieurs échecs, une nouvelle tentative live est permise après 60 s.
  quote.fetchedAt = Date.now();
  const entries = g[keys[1]] as Map<number, {at: number; fails: number}>;
  const failed = entries.get(123456)!;
  failed.at = Date.now() - 61_000;
  failed.fails = 10;
  let retryCalls = 0;
  globalThis.fetch = async () => { retryCalls++; return Response.json(valid); };
  await ensureGameLinesForMatch("Rayo", "Malaga", 1000, context);
  assert.equal(retryCalls, 1, "retry live after at most 60 seconds");
  assert(getGameLines(123456));
  console.log("Live lines: empty response fallback and score/availability guards OK");
}
run().finally(() => { globalThis.fetch = oldFetch; keys.forEach((k,i) => {g[k] = prior[i];}); }).catch(e => { console.error(e); process.exitCode = 1; });
