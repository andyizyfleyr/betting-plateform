import assert from "node:assert/strict";
import { resolveEarlyLiveMatchBet } from "../src/lib/settle";
import { resolveComboLegStatus } from "../src/lib/combo";
import type { ComboLeg, MatchRow } from "../src/db/schema";

// Exercise the actual single-bet and accumulator callers, without database I/O.
for (const source of ["manual", "virtual"] as const) {
  for (const [market, selection, homeScore, awayScore] of [
    ["result_btts", "home_no", 2, 1],
    ["dc_btts", "1X_no", 2, 1],
    ["score_exact", "other", 4, 0],
    ["score_exact", "other", 5, 0],
  ] as const) {
    const match = { id: 1, source, status:"live", minute:"70’", homeScore, awayScore,
      suspended:false, lastGoalAt:null, events:[], feedStatusNote:null,
      startsAt:new Date(Date.now() - 70*60_000), realStats:null } as unknown as MatchRow;
    const bet = { market, selection };
    const leg = { kind:"sport", status:"pending", matchId:1, market, selection } as ComboLeg;
    assert.equal(resolveEarlyLiveMatchBet(bet, match, "auto"), null, `single ${source}/${market}/${selection}`);
    assert.equal(resolveComboLegStatus(leg, new Map([[1, match]]), new Map(), {realSettlementMode:"auto"}), "pending",
      `combo ${source}/${market}/${selection}`);
  }
}
// Missing/invalid scores must not be treated as zero in either caller.
for (const source of ["manual", "virtual"] as const) for (const bad of [null, -1, 1.5, NaN]) {
  const match = { id:1, source, status:"live", minute:"70’", homeScore:1, awayScore:bad,
    suspended:false, lastGoalAt:null, events:[], feedStatusNote:null,
    startsAt:new Date(Date.now()-70*60_000), realStats:null } as unknown as MatchRow;
  const bet = {market:"first_team_to_score", selection:"home"};
  const leg = {kind:"sport",status:"pending",matchId:1,...bet} as ComboLeg;
  assert.equal(resolveEarlyLiveMatchBet(bet,match,"auto"),null);
  assert.equal(resolveComboLegStatus(leg,new Map([[1,match]]),new Map()),"pending");
  match.status = "finished";
  assert.equal(resolveComboLegStatus(leg,new Map([[1,match]]),new Map()),"pending");
  match.feedStatusNote = "VOIDED";
  assert.equal(resolveComboLegStatus(leg,new Map([[1,match]]),new Map()),"void");
}
console.log("Early settlement audit: actual single and combo callers preserve reversible outcomes");
