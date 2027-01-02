/**
 * Tests hors-ligne des évaluateurs purs de résolution des prédictions réelles
 * (`src/lib/prediction-sources.ts`) — aucun accès BDD/réseau requis.
 * Lancer : npm run test:predictions
 */
import {
  evaluateEspnMatchOutcome,
  evaluatePriceUp,
  isRealEspnFixtureRef,
  parsePlayerMarketRule,
  pickMostGoalsWinner,
  playerGoalsInCounts,
} from "../src/lib/prediction-sources";
import {
  bookmakerYesProbability,
  fitMatchPricing,
  pickCentralTotalLine,
  priceDirectOdds,
  priceRuleOdds,
  ruleYesProbability,
} from "../src/lib/prediction-odds";
import {
  isBettingClosed,
  isLiveQuestion,
  isPredictionBettingClosed,
  isPredictionLive,
  matchKickoffAt,
} from "../src/lib/prediction-live";
import { frenchTeamName } from "../src/lib/team-names-fr";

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

  console.log("marchés résultat + BTTS / mi-temps 1X2 :");
  check("result_btts_home 2–1 → yes", evaluateEspnMatchOutcome("result_btts_home", 2, 1) === "yes");
  check("result_btts_home 2–0 → no (clean sheet)", evaluateEspnMatchOutcome("result_btts_home", 2, 0) === "no");
  check("result_btts_home 1–2 → no", evaluateEspnMatchOutcome("result_btts_home", 1, 2) === "no");
  check("result_btts_away 1–2 → yes", evaluateEspnMatchOutcome("result_btts_away", 1, 2) === "yes");
  check("result_btts_away 1–1 → no", evaluateEspnMatchOutcome("result_btts_away", 1, 1) === "no");
  check("result_btts_draw 1–1 → yes", evaluateEspnMatchOutcome("result_btts_draw", 1, 1) === "yes");
  check("result_btts_draw 0–0 → no", evaluateEspnMatchOutcome("result_btts_draw", 0, 0) === "no");
  check("result_btts_draw 2–1 → no", evaluateEspnMatchOutcome("result_btts_draw", 2, 1) === "no");
  check("ht_home_win ht 1–0 → yes", evaluateEspnMatchOutcome("ht_home_win", 2, 1, { htHomeScore: 1, htAwayScore: 0 }) === "yes");
  check("ht_home_win ht 0–0 → no", evaluateEspnMatchOutcome("ht_home_win", 2, 1, { htHomeScore: 0, htAwayScore: 0 }) === "no");
  check("ht_away_win ht 0–1 → yes", evaluateEspnMatchOutcome("ht_away_win", 1, 2, { htHomeScore: 0, htAwayScore: 1 }) === "yes");
  check("ht_draw ht 1–1 → yes", evaluateEspnMatchOutcome("ht_draw", 3, 1, { htHomeScore: 1, htAwayScore: 1 }) === "yes");
  check("ht_draw ht 1–0 → no", evaluateEspnMatchOutcome("ht_draw", 3, 1, { htHomeScore: 1, htAwayScore: 0 }) === "no");
  check("ht_home_win sans ht → null", evaluateEspnMatchOutcome("ht_home_win", 2, 1) === null);

  console.log("marchés statistiques (corners / cartons) :");
  check("corners_over 7+5=12 > 9,5 → yes", evaluateEspnMatchOutcome("corners_over", 2, 1, { cornersHome: 7, cornersAway: 5, line: 9.5 }) === "yes");
  check("corners_over 4+4=8 > 9,5 → no", evaluateEspnMatchOutcome("corners_over", 2, 1, { cornersHome: 4, cornersAway: 4, line: 9.5 }) === "no");
  check("corners_over égalité ligne 12 → no", evaluateEspnMatchOutcome("corners_over", 2, 1, { cornersHome: 6, cornersAway: 6, line: 12 }) === "no");
  check("corners_over sans stats → null", evaluateEspnMatchOutcome("corners_over", 2, 1, { line: 9.5 }) === null);
  check("corners_over sans ligne → null", evaluateEspnMatchOutcome("corners_over", 2, 1, { cornersHome: 7, cornersAway: 5 }) === null);
  check("cards_over 2+2=4 > 3,5 → yes", evaluateEspnMatchOutcome("cards_over", 2, 1, { cardsHome: 2, cardsAway: 2, line: 3.5 }) === "yes");
  check("cards_over 1+1=2 > 3,5 → no", evaluateEspnMatchOutcome("cards_over", 2, 1, { cardsHome: 1, cardsAway: 1, line: 3.5 }) === "no");
  check("cards_over sans stats → null", evaluateEspnMatchOutcome("cards_over", 2, 1, { line: 3.5 }) === null);

  console.log("marchés joueurs (comptages vérifiés uniquement) :");
  check("doublé → brace yes", evaluateEspnMatchOutcome("any_player_brace", 2, 1, { playerGoalCounts: { A: 2, B: 1 } }) === "yes");
  check("doublé → hattrick no", evaluateEspnMatchOutcome("any_player_hattrick", 2, 1, { playerGoalCounts: { A: 2, B: 1 } }) === "no");
  check("triplé → hattrick yes", evaluateEspnMatchOutcome("any_player_hattrick", 3, 0, { playerGoalCounts: { A: 3 } }) === "yes");
  check("triplé seul → deux buteurs no", evaluateEspnMatchOutcome("any_two_scorers", 3, 0, { playerGoalCounts: { A: 3 } }) === "no");
  check("deux buteurs distincts → yes", evaluateEspnMatchOutcome("any_two_scorers", 2, 1, { playerGoalCounts: { A: 1, B: 1, C: 1 } }) === "yes");
  check("1–0 un buteur → brace no", evaluateEspnMatchOutcome("any_player_brace", 1, 0, { playerGoalCounts: { A: 1 } }) === "no");
  check("0–0 aucun buteur → deux buteurs no", evaluateEspnMatchOutcome("any_two_scorers", 0, 0, { playerGoalCounts: {} }) === "no");
  check("sans comptages vérifiés → null", evaluateEspnMatchOutcome("any_player_brace", 2, 1) === null);
  check("comptages null → null", evaluateEspnMatchOutcome("any_two_scorers", 2, 1, { playerGoalCounts: null }) === null);

  console.log("tarification dynamique (prediction-odds) :");
  const strongHome = fitMatchPricing({ oddsHome: 1.5, oddsDraw: 4.2, oddsAway: 6.5 });
  check("fit domicile fort : λdom > λext", strongHome != null && strongHome.lambdaHome > strongHome.lambdaAway);
  check("fit domicile fort : pHome > 0,5", strongHome != null && strongHome.pHome > 0.5);
  const evenMatch = fitMatchPricing({ oddsHome: 2.6, oddsDraw: 3.3, oddsAway: 2.6 });
  check("fit équilibré : λdom ≈ λext", evenMatch != null && Math.abs(evenMatch.lambdaHome - evenMatch.lambdaAway) < 0.25);
  check("fit sans cote nulle → null", fitMatchPricing({ oddsHome: 1.9, oddsDraw: null, oddsAway: 3.4 }) === null);
  check("fit cotes invalides → null", fitMatchPricing({ oddsHome: 0.9, oddsDraw: 3.0, oddsAway: 3.0 }) === null);
  const fb = { yes: 1.72, no: 1.81 };
  const pricedOver = priceRuleOdds("over25", evenMatch, fb);
  const impliedSum = 1 / pricedOver.yes + 1 / pricedOver.no;
  check("marge maison ≈ 110 % (somme implicite)", impliedSum > 1.07 && impliedSum < 1.14, `somme=${impliedSum.toFixed(3)}`);
  check("repli table sans modèle", priceRuleOdds("over25", null, fb) === fb);
  const homeWinStrong = priceRuleOdds("home_win", strongHome, fb);
  const homeWinEven = priceRuleOdds("home_win", evenMatch, fb);
  check("cote domicile plus basse quand favori", strongHome != null && evenMatch != null && homeWinStrong.yes < homeWinEven.yes);
  check("cote extérieur plus haute quand outsider", strongHome != null && evenMatch != null && homeWinStrong.no > homeWinEven.no);
  const longShot = priceRuleOdds("first_goal_away", strongHome, fb);
  check("outsider extrême borné [1,12 ; 7,50]", longShot.yes <= 7.5 && longShot.yes >= 1.12 && longShot.no >= 1.12);
  const strongOver = strongHome ? ruleYesProbability("over25", strongHome) : 0;
  const evenOver = evenMatch ? ruleYesProbability("over25", evenMatch) : 0;
  check("over25 : cote de nul basse (match ouvert) > nul haut (fermé)", strongHome != null && evenMatch != null && strongOver > evenOver);
  check("probas 1X2 cohérentes", strongHome != null && Math.abs(strongHome.pHome + strongHome.pDraw + strongHome.pAway - 1) < 1e-9);
  const htSum = strongHome
    ? ruleYesProbability("ht_home_win", strongHome) +
      ruleYesProbability("ht_away_win", strongHome) +
      ruleYesProbability("ht_draw", strongHome)
    : 0;
  check("probas mi-temps 1X2 ≈ 1", htSum > 0.98 && htSum < 1.02, `somme=${htSum.toFixed(3)}`);
  const cornersP = evenMatch ? ruleYesProbability("corners_over", evenMatch, 9.5) : 0;
  check("corners > 9,5 (λ≈10,2) ∈ (0,45 ; 0,65)", cornersP > 0.45 && cornersP < 0.65, `p=${cornersP.toFixed(3)}`);
  const cardsP = evenMatch ? ruleYesProbability("cards_over", evenMatch, 3.5) : 0;
  check("cartons > 3,5 (λ≈4,3) ∈ (0,5 ; 0,75)", cardsP > 0.5 && cardsP < 0.75, `p=${cardsP.toFixed(3)}`);
  const braceP = evenMatch ? ruleYesProbability("any_player_brace", evenMatch) : 0;
  const hattrickP = evenMatch ? ruleYesProbability("any_player_hattrick", evenMatch) : 0;
  const twoScorersP = evenMatch ? ruleYesProbability("any_two_scorers", evenMatch) : 0;
  check("marchés joueurs : triplé < doublé < deux buteurs", hattrickP < braceP && braceP < twoScorersP, `${hattrickP.toFixed(3)}/${braceP.toFixed(3)}/${twoScorersP.toFixed(3)}`);
  const anytimeStrong = strongHome ? ruleYesProbability("player_anytime:home:Kylian Mbappé", strongHome) : 0;
  const anytimeEven = evenMatch ? ruleYesProbability("player_anytime:home:Kylian Mbappé", evenMatch) : 0;
  check("buteur vedette : anytime favori > match équilibré", anytimeStrong > anytimeEven, `${anytimeStrong.toFixed(3)}/${anytimeEven.toFixed(3)}`);
  const braceNamed = strongHome ? ruleYesProbability("player_brace:home:Kylian Mbappé", strongHome) : 0;
  const hattrickNamed = strongHome ? ruleYesProbability("player_hattrick:home:Kylian Mbappé", strongHome) : 0;
  check("nommés : triplé < doublé < anytime", hattrickNamed < braceNamed && braceNamed < anytimeStrong);
  const gkCsStrong = strongHome ? ruleYesProbability("gk_clean_sheet:home:Thibaut Courtois", strongHome) : 0;
  const gkCsEven = evenMatch ? ruleYesProbability("gk_clean_sheet:home:Thibaut Courtois", evenMatch) : 0;
  check("gardien : cages inviolées plus probables face à faible adv.", gkCsStrong > gkCsEven, `${gkCsStrong.toFixed(3)}/${gkCsEven.toFixed(3)}`);
  const savesP = evenMatch ? ruleYesProbability("gk_saves_over:home:Thibaut Courtois", evenMatch, 3.5) : 0;
  check("arrêts > 3,5 (λ≈3,1) ∈ (0,3 ; 0,55)", savesP > 0.3 && savesP < 0.55, `p=${savesP.toFixed(3)}`);
  const resultBttsHomeP = strongHome ? ruleYesProbability("result_btts_home", strongHome) : 0;
  check("résultat+BTTS domicile (favori) ∈ (0,15 ; 0,45)", resultBttsHomeP > 0.15 && resultBttsHomeP < 0.45, `p=${resultBttsHomeP.toFixed(3)}`);

  console.log("tarification directe bookmaker (1XBet) :");
  const quote = {
    oddsHome: 2.0,
    oddsDraw: 3.5,
    oddsAway: 4.0,
    totals: [
      { line: 2.5, over: 1.9, under: 1.9 },
      { line: 3.5, over: 2.6, under: 1.5 },
    ],
    teamTotals: {
      home: [{ line: 0.5, over: 1.25, under: 3.8 }],
      away: [{ line: 0.5, over: 2.4, under: 1.58 }],
    },
    handicaps: [
      { line: -1.5, home: 2.1, away: 1.75 },
      { line: 1.5, home: 1.7, away: 2.2 },
    ],
  };
  const gameLines = {
    btts: { yes: 1.8, no: 2.0 },
    resultBtts: {
      home: { yes: 2.4, no: 1.6 },
      draw: { yes: 4.75, no: 1.18 },
      away: { yes: 5.5, no: 1.15 },
    },
    subGames: [
      {
        kind: "h1",
        totals: [{ line: 0.5, over: 1.65, under: 2.2 }],
        result: { home: 2.2, draw: 3.0, away: 4.5 },
      },
      { kind: "h2", totals: [{ line: 0.5, over: 1.5, under: 2.5 }] },
      {
        kind: "corners",
        totals: [
          { line: 8.5, over: 1.55, under: 2.35 },
          { line: 9.5, over: 1.9, under: 1.9 },
          { line: 10.5, over: 2.5, under: 1.5 },
        ],
      },
      {
        kind: "cards",
        totals: [
          { line: 3.5, over: 2.0, under: 1.8 },
          { line: 4.5, over: 2.7, under: 1.45 },
        ],
      },
    ],
  };
  const pOver25 = bookmakerYesProbability("over25", quote, null);
  check("1XBet over25 1,90/1,90 → p = 0,5", pOver25 === 0.5);
  const overDirect = priceDirectOdds("over25", quote, null);
  check("prix direct over25 ≈ 1,90 (marge 5 %)", overDirect != null && Math.abs(overDirect.yes - 1.9) < 0.011 && Math.abs(overDirect.no - 1.9) < 0.011, overDirect ? `${overDirect.yes}/${overDirect.no}` : "null");
  check("ligne 4,5 absente → null (repli modèle)", bookmakerYesProbability("over45", quote, null) === null);
  const pHomeWin = bookmakerYesProbability("home_win", quote, null);
  check("1X2 normalisé : pHome ∈ (0,46 ; 0,50)", pHomeWin != null && pHomeWin > 0.46 && pHomeWin < 0.5);
  const pWin2H = bookmakerYesProbability("win2_home", quote, null);
  check("handicap −1,5 → win2_home ≈ 0,45", pWin2H != null && pWin2H > 0.44 && pWin2H < 0.47);
  const pWin2A = bookmakerYesProbability("win2_away", quote, null);
  check("handicap +1,5 non couvert → win2_away ≈ 0,44", pWin2A != null && pWin2A > 0.42 && pWin2A < 0.46);
  const pCsH = bookmakerYesProbability("home_clean_sheet", quote, null);
  check("TT extérieur 0,5 « moins » → home_clean_sheet ≈ 0,60", pCsH != null && pCsH > 0.59 && pCsH < 0.62);
  const pBtts = bookmakerYesProbability("btts", quote, gameLines);
  check("BTTS direct (game lines) ≈ 0,53", pBtts != null && pBtts > 0.52 && pBtts < 0.54);
  check("BTTS sans lignes → null", bookmakerYesProbability("btts", quote, null) === null);
  const pFh = bookmakerYesProbability("first_half_goal", quote, gameLines);
  check("h1 total 0,5 « plus » → first_half_goal ≈ 0,57", pFh != null && pFh > 0.56 && pFh < 0.58);
  check("quote bloquée → null", bookmakerYesProbability("over25", { ...quote, blocked: true }, gameLines) === null);
  check("ligne bloquée (groupe 17) → null", bookmakerYesProbability("over25", { ...quote, blockedLines: [{ groupId: 17, line: 2.5 }] }, null) === null);
  check("any_team_2 non coté direct → null", bookmakerYesProbability("any_team_2", quote, gameLines) === null);
  check("first_goal non coté direct → null", bookmakerYesProbability("first_goal_home", quote, gameLines) === null);
  check("quote absente → null", bookmakerYesProbability("over25", null, null) === null);
  const centralCorners = pickCentralTotalLine(gameLines.subGames[2].totals);
  check("ligne centrale corners = 9,5", centralCorners?.line === 9.5);
  check("ligne centrale vide → null", pickCentralTotalLine([]) === null);
  const pCorners = bookmakerYesProbability("corners_over", quote, gameLines, 9.5);
  check("corners direct 1,90/1,90 à 9,5 → p = 0,5", pCorners === 0.5);
  check("corners sans ligne demandée → null", bookmakerYesProbability("corners_over", quote, gameLines) === null);
  const pCards = bookmakerYesProbability("cards_over", quote, gameLines, 3.5);
  check("cartons direct à 3,5 ∈ (0,44 ; 0,50)", pCards != null && pCards > 0.44 && pCards < 0.5, `p=${pCards}`);
  const pResultBttsHome = bookmakerYesProbability("result_btts_home", quote, gameLines);
  check("résultat+BTTS domicile direct ≈ 0,40", pResultBttsHome != null && Math.abs(pResultBttsHome - 0.4) < 0.005, `p=${pResultBttsHome}`);
  const pHtHome = bookmakerYesProbability("ht_home_win", quote, gameLines);
  check("mi-temps domicile direct ∈ (0,44 ; 0,46)", pHtHome != null && pHtHome > 0.44 && pHtHome < 0.46, `p=${pHtHome}`);
  check("marché joueur non coté direct → null", bookmakerYesProbability("any_player_brace", quote, gameLines) === null);
  check("deux buteurs non coté direct → null", bookmakerYesProbability("any_two_scorers", quote, gameLines) === null);

  console.log("marchés joueurs/gardiens nommés :");
  check("parse player_brace:home:Kylian Mbappé", parsePlayerMarketRule("player_brace:home:Kylian Mbappé")?.name === "Kylian Mbappé");
  check("parse sans nom → null", parsePlayerMarketRule("player_brace:home:") === null);
  check("parse côté invalide → null", parsePlayerMarketRule("player_brace:mid:X") === null);
  check("parse règle fixe → null", parsePlayerMarketRule("over25") === null);
  check("comptages insensibles à la casse", playerGoalsInCounts({ "kylian mbappé": 2 }, "Kylian Mbappé") === 2);
  check("joueur absent des comptages → 0", playerGoalsInCounts({ Autre: 1 }, "Kylian Mbappé") === 0);
  check("comptages null → null", playerGoalsInCounts(null, "Kylian Mbappé") === null);
  check("Mbappé doublé → anytime yes", evaluateEspnMatchOutcome("player_anytime:away:Kylian Mbappé", 1, 2, { playerGoalCounts: { "Kylian Mbappé": 2 } }) === "yes");
  check("Mbappé doublé → brace yes", evaluateEspnMatchOutcome("player_brace:away:Kylian Mbappé", 1, 2, { playerGoalCounts: { "Kylian Mbappé": 2 } }) === "yes");
  check("Mbappé doublé → hattrick no", evaluateEspnMatchOutcome("player_hattrick:away:Kylian Mbappé", 1, 2, { playerGoalCounts: { "Kylian Mbappé": 2 } }) === "no");
  check("Yamal absent (0 but) → anytime no", evaluateEspnMatchOutcome("player_anytime:home:Lamine Yamal", 0, 0, { playerGoalCounts: {} }) === "no");
  check("sans comptages vérifiés → null", evaluateEspnMatchOutcome("player_anytime:home:Lamine Yamal", 2, 0) === null);
  check("Courtois cages inviolées (adv 0) → yes", evaluateEspnMatchOutcome("gk_clean_sheet:home:Thibaut Courtois", 2, 0) === "yes");
  check("Courtois encaisse (adv 2) → no", evaluateEspnMatchOutcome("gk_clean_sheet:home:Thibaut Courtois", 2, 2) === "no");
  check("arrêts 5 > 3,5 → yes", evaluateEspnMatchOutcome("gk_saves_over:away:Thibaut Courtois", 1, 1, { savesAway: 5, line: 3.5 }) === "yes");
  check("arrêts 3 > 3,5 → no", evaluateEspnMatchOutcome("gk_saves_over:away:Thibaut Courtois", 1, 1, { savesAway: 3, line: 3.5 }) === "no");
  check("arrêts inconnus → null", evaluateEspnMatchOutcome("gk_saves_over:away:Thibaut Courtois", 1, 1, { line: 3.5 }) === null);

  console.log("noms d'équipes en français (affichage) :");
  check("Internazionale → Inter Milan", frenchTeamName("Internazionale") === "Inter Milan");
  check("Barcelona → FC Barcelone", frenchTeamName("Barcelona") === "FC Barcelone");
  check("FC Barcelona → FC Barcelone", frenchTeamName("FC Barcelona") === "FC Barcelone");
  check("Genoa → Gênes", frenchTeamName("Genoa") === "Gênes");
  check("Venezia → Venise", frenchTeamName("Venezia") === "Venise");
  check("Napoli → Naples", frenchTeamName("Napoli") === "Naples");
  check("AC Milan → Milan AC", frenchTeamName("AC Milan") === "Milan AC");
  check("AS Roma → AS Rome", frenchTeamName("AS Roma") === "AS Rome");
  check("Valencia → Valence", frenchTeamName("Valencia") === "Valence");
  check("Tottenham Hotspur → Tottenham", frenchTeamName("Tottenham Hotspur") === "Tottenham");
  check("insensible casse/accents", frenchTeamName("  INTERNAZIONALE ") === "Inter Milan");
  check("club inconnu inchangé", frenchTeamName("Coventry City") === "Coventry City");
  check("club déjà français inchangé", frenchTeamName("Paris Saint-Germain") === "Paris Saint-Germain");

  console.log("aucune prédiction sur les matchs virtuels :");
  check("match réel manual + externalId → accepté", isRealEspnFixtureRef({ externalId: "704545", source: "manual" }));
  check("match source virtual → refusé", !isRealEspnFixtureRef({ externalId: "704545", source: "virtual" }));
  check("sans externalId (virtuel classique) → refusé", !isRealEspnFixtureRef({ externalId: null, source: "virtual" }));
  check("externalId vide → refusé", !isRealEspnFixtureRef({ externalId: "  ", source: "manual" }));
  check("externalId absent → refusé", !isRealEspnFixtureRef({ source: "manual" }));

  console.log("fermeture des paris au coup d'envoi :");
  const kickoff = new Date("2026-09-01T18:00:00.000Z");
  const resolvesAt = new Date(kickoff.getTime() + 3.5 * 3_600_000);
  const matchQ = { source: "espn_match", status: "open", resolvesAt };
  check("coup d'envoi = resolvesAt − 3,5 h", matchKickoffAt(matchQ)?.getTime() === kickoff.getTime());
  check("avant le match : paris ouverts", !isBettingClosed(matchQ, new Date(kickoff.getTime() - 60_000)));
  check("avant le match : pas en cours", !isPredictionLive(matchQ, new Date(kickoff.getTime() - 60_000)));
  check("au coup d'envoi : paris fermés", isBettingClosed(matchQ, kickoff));
  check("pendant le match : en cours", isPredictionLive(matchQ, new Date(kickoff.getTime() + 30 * 60_000)));
  check("question résolue : fermée", isBettingClosed({ ...matchQ, status: "resolved" }, new Date(kickoff.getTime() - 60_000)));
  check("question résolue : pas en cours", !isPredictionLive({ ...matchQ, status: "resolved" }, new Date(kickoff.getTime() + 60_000)));
  check("BTC avant clôture : ouvert", !isBettingClosed({ source: "binance_price", status: "open", resolvesAt }, kickoff));
  check("miroir client : en cours après coup d'envoi", isLiveQuestion({ source: "espn_match", status: "open", resolvesAt: resolvesAt.toISOString() }, kickoff.getTime() + 1_000));
  check("miroir client : fermé après coup d'envoi", isPredictionBettingClosed({ source: "espn_match", status: "open", resolvesAt: resolvesAt.toISOString() }, kickoff.getTime() + 1_000));
  check("miroir client : non-espn suit resolvesAt", !isPredictionBettingClosed({ source: "binance_price", status: "open", resolvesAt: resolvesAt.toISOString() }, kickoff.getTime()));
  check("kickoffAt explicite prioritaire", matchKickoffAt({ source: "espn_match", kickoffAt: kickoff, resolvesAt })?.getTime() === kickoff.getTime());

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
