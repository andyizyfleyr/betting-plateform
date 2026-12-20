import assert from "node:assert/strict";
import { nextDepositStep, previousDepositStep } from "../src/lib/deposit-wizard";
import { nextDepositStep as nextMobile, previousDepositStep as previousMobile } from "../mobile/src/lib/deposit-wizard";

for (const [next, previous] of [[nextDepositStep, previousDepositStep], [nextMobile, previousMobile]] as const) {
  assert.equal(next(1, false, false), 1, "invalid amount stays on step 1");
  assert.equal(next(1, true, false), 2, "valid amount advances to methods");
  assert.equal(next(2, true, false), 2, "no usable method stays on step 2");
  assert.equal(next(2, false, true), 2, "method-specific invalid amount cannot advance");
  assert.equal(next(2, true, true), 3, "valid amount and method advance to summary");
  assert.equal(next(3, true, true), 3, "summary cannot advance or create a payment itself");
  assert.equal(previous(3), 2);
  assert.equal(previous(2), 1);
  assert.equal(previous(1), 1);
}
console.log("Étapes de dépôt web et Android : OK");
