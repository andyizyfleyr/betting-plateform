import assert from "node:assert/strict";
import * as web from "../src/lib/countries";
import * as mobile from "../mobile/src/lib/countries";

for (const [name, lib] of [["web", web], ["mobile", mobile]] as const) {
  const xofBalance = lib.localToEur(1000, "XOF");
  assert.equal(xofBalance, 1.52449);
  assert.equal(lib.eurToLocal(xofBalance, "XOF"), 1000);
  assert.equal(lib.maxSpendableLocalFromEur(xofBalance, "XOF"), 1000, `${name}: MAX XOF`);
  assert.equal(lib.maxSpendableLocalFromEur(xofBalance - 0.000001, "XOF"), 999, `${name}: pas de dépassement`);
  assert.equal(lib.localToEur(1000, "XOF"), xofBalance, `${name}: mise inchangée`);
  assert.equal(lib.maxSpendableLocalFromEur(0.995, "EUR"), 0.99, `${name}: centime insuffisant`);
  assert.equal(lib.localToEur(1, "EUR"), 1, `${name}: ne pas réduire une saisie insuffisamment couverte`);
  assert.equal(lib.maxSpendableLocalFromEur(0, "XOF"), 0);
  assert.equal(lib.maxSpendableLocalFromEur(NaN, "XOF"), 0);

  // Une somme issue d'un gain EUR peut être comprise entre deux francs entiers.
  // L'ancien affichage arrondissait à 81 049 alors que 81 048 seulement sont dépensables.
  const fractionalBalance = 123.557947;
  assert.equal(lib.formatEurAsCurrency(fractionalBalance, "XOF"), "81\u202f049 ₣");
  assert.equal(lib.maxSpendableLocalFromEur(fractionalBalance, "XOF"), 81048);
  assert.equal(lib.formatSpendableBalance(fractionalBalance, "XOF"), "81\u202f048 ₣");
  assert.ok(lib.localToEur(81048, "XOF") <= fractionalBalance);
  assert.ok(lib.localToEur(81049, "XOF") > fractionalBalance);
  const fullBalance = lib.localToEur(81049, "XOF");
  assert.equal(lib.maxSpendableLocalFromEur(fullBalance, "XOF"), 81049);
  assert.equal(lib.formatSpendableBalance(fullBalance, "XOF"), "81\u202f049 ₣");
  assert.equal(lib.formatSpendableBalance(0.995, "EUR"), "0,99 €");
  assert.equal(lib.formatSpendableBalance(0, "XOF"), "0 ₣");

  for (const code of Object.keys(lib.CURRENCIES) as Array<keyof typeof lib.CURRENCIES>) {
    const cfg = lib.getCurrencyConfig(code);
    const step = cfg.decimals === 0 ? 1 : 0.01;
    for (const amount of [step, 1, 10, 100, 999, 1000, 5000, 100000]) {
      const pivot = lib.localToEur(amount, code);
      assert.equal(lib.eurToLocal(pivot, code), amount, `${name}: aller-retour ${code} ${amount}`);
      const max = lib.maxSpendableLocalFromEur(pivot, code);
      assert.equal(max, amount, `${name}: MAX ${code} ${amount}`);
      assert.ok(lib.localToEur(max, code) <= pivot, `${name}: MAX couvert ${code}`);
      assert.ok(lib.localToEur(Math.round((max + step) * 100) / 100, code) > pivot, `${name}: unité suivante non couverte ${code}`);
    }
  }
}

// Les taux configurés côté web doivent suivre la même règle.
web.setCurrencyRateOverrides({ XOF: 700 });
assert.equal(web.maxSpendableLocalFromEur(web.localToEur(1000, "XOF"), "XOF"), 1000);
web.setCurrencyRateOverrides({});
console.log("Conversions et montants maximum web/mobile : OK");
