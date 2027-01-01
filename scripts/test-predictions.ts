/**
 * Tests hors-ligne des évaluateurs purs de résolution des prédictions réelles
 * (`src/lib/prediction-sources.ts`) — aucun accès BDD/réseau requis.
 * Lancer : npm run test:predictions
 */
import {
  evaluateEspnMatchOutcome,
  evaluatePriceUp,
  pickMostGoalsWinner,
} from "../src/lib/prediction-sources";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    console.log(`  OK  ${name}`);
  } else {
    failures++;
    console.error(`  ÉCHEC ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("over25 (plus de 2,5 buts) :");
  check("2–1 → yes", evaluateEspnMatchOutcome("over25", 2, 1) === "yes");
  check("1–1 → no", evaluateEspnMatchOutcome("over25", 1, 1) === "no");
  check("0–0 → no", evaluateEspnMatchOutcome("over25", 0, 0) === "no");
  check("4–2 → yes", evaluateEspnMatchOutcome("over25", 4, 2) === "yes");
  check("règle inconnue → repli over25 (3 buts → yes)", evaluateEspnMatchOutcome("x", 3, 0) === "yes");

  console.log("home_win (victoire domicile) :");
  check("2–1 → yes", evaluateEspnMatchOutcome("home_win", 2, 1) === "yes");
  check("1–1 (nul) → no", evaluateEspnMatchOutcome("home_win", 1, 1) === "no");
  check("0–2 → no", evaluateEspnMatchOutcome("home_win", 0, 2) === "no");

  console.log("btts / away_win / draw / over35 :");
  check("btts 2–1 → yes", evaluateEspnMatchOutcome("btts", 2, 1) === "yes");
  check("btts 2–0 → no", evaluateEspnMatchOutcome("btts", 2, 0) === "no");
  check("btts 0–0 → no", evaluateEspnMatchOutcome("btts", 0, 0) === "no");
  check("away_win 1–2 → yes", evaluateEspnMatchOutcome("away_win", 1, 2) === "yes");
  check("away_win 2–1 → no", evaluateEspnMatchOutcome("away_win", 2, 1) === "no");
  check("away_win 1–1 → no", evaluateEspnMatchOutcome("away_win", 1, 1) === "no");
  check("draw 1–1 → yes", evaluateEspnMatchOutcome("draw", 1, 1) === "yes");
  check("draw 0–0 → yes", evaluateEspnMatchOutcome("draw", 0, 0) === "yes");
  check("draw 2–1 → no", evaluateEspnMatchOutcome("draw", 2, 1) === "no");
  check("over35 2–2 → yes", evaluateEspnMatchOutcome("over35", 2, 2) === "yes");
  check("over35 2–1 → no", evaluateEspnMatchOutcome("over35", 2, 1) === "no");
  check("over35 3–0 → no", evaluateEspnMatchOutcome("over35", 3, 0) === "no");

  console.log("price_up (clôture en hausse) :");
  check("réf 100 → 101 : yes", evaluatePriceUp(100, 101) === "yes");
  check("réf 100 → 99 : no", evaluatePriceUp(100, 99) === "no");
  check("réf 100 → 100 (inchangé) : no", evaluatePriceUp(100, 100) === "no");
  check("prix décimaux 0,55 → 0,56 : yes", evaluatePriceUp(0.55, 0.56) === "yes");

  console.log("most_goals (ligue la plus prolifique) :");
  const keys = ["eng.1", "ger.1", "esp.1", "fra.1"];
  const sums = new Map([
    ["eng.1", 30],
    ["ger.1", 34],
    ["esp.1", 28],
    ["fra.1", 25],
  ]);
  check("maximum → ger.1", pickMostGoalsWinner(keys, sums) === "ger.1");
  const tie = new Map([
    ["eng.1", 30],
    ["ger.1", 30],
    ["esp.1", 28],
  ]);
  check("égalité → 1re option dans l'ordre (eng.1)", pickMostGoalsWinner(keys, tie) === "eng.1");
  check("aucun total → null", pickMostGoalsWinner(keys, new Map()) === null);
  check("ligue absente des totaux ignorée", pickMostGoalsWinner(keys, new Map([["esp.1", 5]])) === "esp.1");

  if (failures > 0) {
    console.error(`\n${failures} échec(s).`);
    process.exit(1);
  }
  console.log("\nPrédictions réelles : tous les tests passent.");
}

void main();
