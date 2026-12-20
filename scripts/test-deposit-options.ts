import assert from "node:assert/strict";
import { buildDepositOptions, smsPaymentStatusLabel, smsDestination } from "../src/lib/deposit-options";
import { buildDepositOptions as buildMobile, smsPaymentStatusLabel as mobileStatus, smsDestination as mobileDestination } from "../mobile/src/lib/deposit-options";

const base = {
  countryCode: "BJ",
  manualMethods: { mobile_money: true, sepa: false, gift_card: false, sms: true },
  providers: [{ id: "stripe", enabled: true }, { id: "paypal", enabled: false }],
  mobileMoneyAccounts: [
    { country: "BJ", label: "Compte Bénin", number: "12345678" },
    { country: "FR", label: "Compte France", number: "87654321" },
  ],
  smsEnabled: true,
  smsAccounts: [
    { operator: "mtn" as const, label: "MTN", number: "1111" },
    { operator: "moov" as const, label: "Moov", number: "2222" },
    { operator: "celtiis" as const, label: "Celtiis", number: " " },
  ],
};
for (const build of [buildDepositOptions, buildMobile]) {
  const options = build(base);
  assert.deepEqual(options.map((option) => option.key), ["sms:mtn", "sms:moov", "manual:0", "stripe"]);
  assert.equal(options.find((option) => option.key === "manual:0")?.account?.number, "12345678");
  assert.equal(build({ ...base, countryCode: "FR" }).some((o) => o.method === "sms"), false);
  assert.equal(build({ ...base, smsEnabled: false }).some((o) => o.method === "sms"), false);
  assert.equal(build({ ...base, manualMethods: { ...base.manualMethods, sms: false } }).some((o) => o.method === "sms"), false);
  assert.equal(build({ ...base, manualMethods: null, providers: [] }).length, 0);
  assert.equal(build({ ...base, manualMethods: { ...base.manualMethods, mobile_money: false } }).some((o) => o.method === "mobile_money"), false);
  assert.match(build({ ...base, mobileMoneyAccounts: [] }).find((o) => o.method === "mobile_money")?.description ?? "", /support/);
  assert.equal(build({ ...base, manualMethods: { ...base.manualMethods, gift_card: true, sepa: true } }).filter((o) => o.method === "gift_card" || o.method === "sepa").length, 2);
}
for (const status of ["awaiting_transfer", "submitted", "credited", "rejected", "expired", "other"]) {
  assert.equal(smsPaymentStatusLabel(status), mobileStatus(status));
}
assert.equal(smsPaymentStatusLabel("submitted"), "Vérification en cours");
assert.equal(smsPaymentStatusLabel("other"), "Statut indisponible");
for (const resolve of [smsDestination, mobileDestination]) {
  const selected = { operator: "moov" };
  const accounts = [{ operator: "moov", label: "Moov" }, { operator: "mtn", label: "MTN" }];
  assert.deepEqual(resolve(selected, accounts, null), { operator: "moov", label: "Moov", number: "", reusedDifferentOperator: false });
  assert.deepEqual(resolve(selected, accounts, { operator: "mtn", payToNumber: "ancien-numero-enregistre" }), { operator: "mtn", label: "MTN", number: "ancien-numero-enregistre", reusedDifferentOperator: true });
  assert.equal(resolve(selected, accounts, { operator: "moov", payToNumber: "numero-enregistre" }).reusedDifferentOperator, false);
}
console.log("Options de dépôt web et mobile : OK");
