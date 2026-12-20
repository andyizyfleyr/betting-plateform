import assert from "node:assert/strict";
import { marketCatalog, marketSettle, realMatchSettle, tryEarlyLiveSettle } from "../src/lib/markets";

// An early result may only be issued if every score still reachable can lead
// to the same final settlement. This does not assume a maximum goals-per-minute.
const families = new Set([
  "result_btts", "dc_btts", "score_exact", "total_exact", "goal_range",
  "btts", "total_ou", "home_total", "away_total", "home_clean_sheet",
  "away_clean_sheet", "home_to_nil", "away_to_nil", "result_total",
]);
let checks = 0;
for (const source of ["manual", "virtual"] as const) {
  for (const group of marketCatalog().filter(g => families.has(g.key))) {
    for (const outcome of group.outcomes) {
      for (let h = 0; h <= 6; h++) for (let a = 0; a <= 6; a++) {
        const early = tryEarlyLiveSettle(group.key, outcome.key, {
          source, status:"live", minute:"70’", homeScore:h, awayScore:a,
        });
        if (!early) continue;
        for (let finalH = h; finalH <= 7; finalH++) for (let finalA = a; finalA <= 7; finalA++) {
          const settled = source === "manual"
            ? realMatchSettle(group.key, outcome.key, finalH, finalA)
            : marketSettle(group.key, outcome.key, finalH, finalA);
          assert.deepEqual({won:early.won,voided:early.voided}, settled,
            `${source} ${group.key}/${outcome.key}: ${h}-${a} early differs from reachable ${finalH}-${finalA}`);
          checks++;
        }
      }
    }
  }
}
console.log(`Early settlement audit: ${checks} reachable final-score comparisons OK`);
