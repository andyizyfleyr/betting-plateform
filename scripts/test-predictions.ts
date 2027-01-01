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

  console.log("over45 / win2 / any_team_2 / cages inviolées :");
  check("over45 3–2 → yes", evaluateEspnMatchOutcome("over45", 3, 2) === "yes");
  check("over45 2–2 → no", evaluateEspnMatchOutcome("over45", 2, 2) === "no");
  check("win2_home 2–0 → yes", evaluateEspnMatchOutcome("win2_home", 2, 0) === "yes");
  check("win2_home 2–1 → no", evaluateEspnMatchOutcome("win2_home", 2, 1) === "no");
  check("win2_away 0–3 → yes", evaluateEspnMatchOutcome("win2_away", 0, 3) === "yes");
  check("win2_away 1–1 → no", evaluateEspnMatchOutcome("win2_away", 1, 1) === "no");
  check("any_team_2 2–0 → yes", evaluateEspnMatchOutcome("any_team_2", 2, 0) === "yes");
  check("any_team_2 1–1 → no", evaluateEspnMatchOutcome("any_team_2", 1, 1) === "no");
  check("home_clean_sheet 2–0 → yes", evaluateEspnMatchOutcome("home_clean_sheet", 2, 0) === "yes");
  check("home_clean_sheet 2–1 → no", evaluateEspnMatchOutcome("home_clean_sheet", 2, 1) === "no");
  check("away_clean_sheet 0–1 → yes", evaluateEspnMatchOutcome("away_clean_sheet", 0, 1) === "yes");
  check("away_clean_sheet 1–1 → no", evaluateEspnMatchOutcome("away_clean_sheet", 1, 1) === "no");

  console.log("marchés temporels (mi-temps / premier but) :");
  check("first_half_goal ht 1–0 → yes", evaluateEspnMatchOutcome("first_half_goal", 2, 1, { htHomeScore: 1, htAwayScore: 0 }) === "yes");
  check("first_half_goal ht 0–0 → no", evaluateEspnMatchOutcome("first_half_goal", 2, 1, { htHomeScore: 0, htAwayScore: 0 }) === "no");
  check("first_half_goal sans ht → null", evaluateEspnMatchOutcome("first_half_goal", 2, 1) === null);
  check("second_half_goal ht 0–0, ft 2–1 → yes", evaluateEspnMatchOutcome("second_half_goal", 2, 1, { htHomeScore: 0, htAwayScore: 0 }) === "yes");
  check("second_half_goal ht 2–1, ft 2–1 → no", evaluateEspnMatchOutcome("second_half_goal", 2, 1, { htHomeScore: 2, htAwayScore: 1 }) === "no");
  check("second_half_goal sans ht → null", evaluateEspnMatchOutcome("second_half_goal", 2, 1) === null);
  check("first_goal_home scorer home → yes", evaluateEspnMatchOutcome("first_goal_home", 2, 1, { firstGoalScorer: "home" }) === "yes");
  check("first_goal_home scorer away → no", evaluateEspnMatchOutcome("first_goal_home", 1, 2, { firstGoalScorer: "away" }) === "no");
  check("first_goal_away scorer away → yes", evaluateEspnMatchOutcome("first_goal_away", 1, 2, { firstGoalScorer: "away" }) === "yes");
  check("first_goal_home 0–0 sans scorer → no", evaluateEspnMatchOutcome("first_goal_home", 0, 0) === "no");
  check("first_goal_home buts sans chrono → null", evaluateEspnMatchOutcome("first_goal_home", 2, 1) === null);
  check("first_goal_away scorer none → no", evaluateEspnMatchOutcome("first_goal_away", 0, 0, { firstGoalScorer: "none" }) === "no");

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
