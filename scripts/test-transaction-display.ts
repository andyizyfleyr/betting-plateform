import assert from "node:assert/strict";
import * as web from "../src/lib/transaction-display";
import * as mobile from "../mobile/src/lib/transaction-display";

for (const lib of [web, mobile]) {
  const entries = [
    { type: "deposit", status: "credited", amount: 5, createdAt: "2026-03-10T10:00:00Z" },
    { type: "withdrawal", status: "pending", amount: -4, createdAt: "2026-03-08T10:00:00Z" },
    { type: "stake", status: "pending", amount: -1, createdAt: "2026-03-11T10:00:00Z" },
    { type: "withdrawal", status: "cancelled", amount: 0, createdAt: "2026-03-07T10:00:00Z" },
    { type: "deposit", status: "pending_review", amount: 9, createdAt: "2026-03-09T10:00:00Z" },
    { type: "win", status: "won", amount: 2, createdAt: "invalid" },
  ];
  assert.deepEqual(lib.filterTransactions(entries, "all").map(t => t.status), ["pending_review", "pending", "pending", "credited", "cancelled", "won"]);
  assert.equal(lib.filterTransactions(entries, "credits").length, 3);
  assert.equal(lib.filterTransactions(entries, "debits").length, 2);
  assert.equal(lib.filterTransactions(entries, "stakes").length, 1);
  assert.equal(lib.filterTransactions(entries, "wins").length, 1);
  assert.equal(lib.filterTransactions(entries, "withdrawals").length, 2);
  assert.equal(lib.filterTransactions(entries, "deposits").length, 2);
  assert.equal(lib.isPendingPayment(entries[2]), false);
  assert.equal(lib.paymentStatus(entries[3]), "Annulé");
  assert.equal(lib.paymentStatus({ ...entries[0], status: "rejected" }), "Refusé");
  assert.equal(lib.transactionGroup(entries[1], Date.now()), "En attente");
  assert.equal(lib.transactionGroup(entries[5], Date.now()), "Date inconnue");
  assert.equal(entries[0].status, "credited", "le tableau initial ne change pas");
}
console.log("Filtres et statuts des mouvements web et Android : OK");
