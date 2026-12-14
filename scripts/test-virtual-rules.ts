import assert from "node:assert/strict";
import {
  LEGACY_VIRTUAL_MATCH_SECONDS,
  VIRTUAL_MATCH_SECONDS,
  VIRTUAL_MATCH_DURATION_MS,
  VIRTUAL_MATCHES_PER_DAY,
  VIRTUAL_SLOT_MS,
  VIRTUAL_UPCOMING_DISPLAY_LIMIT,
  formatVirtualClock,
  isVirtualSlotStart,
  isCurrentVirtualSchedule,
  virtualElapsedSeconds,
  virtualGameMinute,
  virtualSlotStart,
} from "@/lib/virtual-match";
import { buildVirtualMarkets, VIRTUAL_OVERROUND } from "@/lib/virtual-markets";
import { buildVirtualScenario } from "@/db/virtual-sim";
import { isWithinDisplayWindow } from "@/lib/match-visibility";

assert.equal(VIRTUAL_MATCH_SECONDS, 300);
assert.equal(LEGACY_VIRTUAL_MATCH_SECONDS, 60);
assert.equal(VIRTUAL_MATCH_DURATION_MS, 300_000);
assert.equal(VIRTUAL_MATCHES_PER_DAY, 50);
assert.equal(VIRTUAL_SLOT_MS, 1_728_000);
assert.equal(VIRTUAL_SLOT_MS * VIRTUAL_MATCHES_PER_DAY, 86_400_000);
assert.equal(VIRTUAL_UPCOMING_DISPLAY_LIMIT, 10);
const alignedScheduledStart = virtualSlotStart(42);
assert.equal(isCurrentVirtualSchedule(alignedScheduledStart, VIRTUAL_MATCH_SECONDS), true);
assert.equal(isCurrentVirtualSchedule(alignedScheduledStart, LEGACY_VIRTUAL_MATCH_SECONDS), false);
assert.equal(isCurrentVirtualSchedule(alignedScheduledStart + 1_000, VIRTUAL_MATCH_SECONDS), false);

const visibilityNow = Date.UTC(2026, 0, 1);
assert.equal(isWithinDisplayWindow({ status: "upcoming", startsAt: new Date(visibilityNow).toISOString() }, visibilityNow), true);
assert.equal(isWithinDisplayWindow({ status: "upcoming", startsAt: new Date(visibilityNow + 7 * 86_400_000 - 1).toISOString() }, visibilityNow), true);
assert.equal(isWithinDisplayWindow({ status: "upcoming", startsAt: new Date(visibilityNow + 7 * 86_400_000).toISOString() }, visibilityNow), false);
assert.equal(isWithinDisplayWindow({ status: "upcoming", startsAt: new Date(visibilityNow - 1).toISOString() }, visibilityNow), false);
assert.equal(isWithinDisplayWindow({ status: "live", startsAt: new Date(visibilityNow + 30 * 86_400_000).toISOString() }, visibilityNow), true);

const utcDayMs = 86_400_000;
for (let day = 0; day < 4; day++) {
  const midnight = day * utcDayMs;
  for (let index = 0; index < VIRTUAL_MATCHES_PER_DAY; index++) {
    const start = virtualSlotStart(midnight / VIRTUAL_SLOT_MS + index);
    assert.equal(start, midnight + index * VIRTUAL_SLOT_MS);
    assert(isVirtualSlotStart(start));
  }
}

const start = 1_800_000_000_000;
assert.equal(virtualElapsedSeconds(start, start + 299_999), 299.999);
assert.equal(virtualElapsedSeconds(start, start + 300_000), 300);
assert.equal(virtualElapsedSeconds(start, start + 90_000, 60), 60);
assert.equal(formatVirtualClock(299.9), "4:59");
assert.equal(formatVirtualClock(300), "5:00");
assert.equal(virtualGameMinute(150), 45);
assert.equal(virtualGameMinute(30, 60), 45);

for (const durationSeconds of [60, 300]) {
  const scenario = buildVirtualScenario("virtual-rules-test", "Paris SG", "Marseille", durationSeconds);
  assert(scenario.every((event) => event.atSecond >= 4 && event.atSecond < durationSeconds - 5));
  assert.equal(new Set(scenario.map((event) => event.atSecond)).size, scenario.length);
}

assert.equal(VIRTUAL_OVERROUND, 1.2);
const result = buildVirtualMarkets({
  home: "Paris SG",
  away: "Marseille",
  homeScore: 0,
  awayScore: 0,
  elapsedSeconds: 0,
  durationSeconds: 300,
}).find((group) => group.key === "result");
assert(result, "virtual result market exists");
const resultOverround = result.outcomes.reduce((sum, outcome) => sum + 1 / outcome.odds, 0);
assert(Math.abs(resultOverround - 1.2) < 0.03, `expected 20% overround, got ${resultOverround}`);

console.log("Matchs virtuels : durée, 50 créneaux UTC, affichage limité à 10, fenêtre réelle 7 j, horloge, scénario et marge OK");
