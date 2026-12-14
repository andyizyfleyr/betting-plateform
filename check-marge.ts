/**
 * Mesure de la MARGE MAISON affichée (somme des probabilités implicites − 1)
 * sur les cotes 1N2 — réels (prématch + live) et virtuels (ouverture + en cours).
 *
 * Lancement : PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx check-marge.ts
 */
import {
  liveScoreModel,
  realMatchScoreModel,
  partitionOutcomeOdds,
  type LiveScoreModel,
} from "./src/db/fixtures";
import { virtualHeadline1x2 } from "./src/lib/virtual-markets";

function gridProbs(m: LiveScoreModel): [number, number, number] {
  let h = 0;
  let d = 0;
  let a = 0;
  for (let i = 0; i < m.grid.length; i++) {
    for (let j = 0; j < m.grid[i].length; j++) {
      const p = m.grid[i][j];
      if (i > j) h += p;
      else if (i === j) d += p;
      else a += p;
    }
  }
  const t = h + d + a || 1;
  return [h / t, d / t, a / t];
}

function margeFromOdds(odds: (number | null)[]): number {
  const s = odds
    .filter((o): o is number => o != null && o > 1)
    .reduce((acc, o) => acc + 1 / o, 0);
  return (s - 1) * 100;
}

function fmt(n: number): string {
  return n.toFixed(2) + "%";
}

// ---------- RÉELS ----------
const pre = liveScoreModel("A", "B", 0, 0, 0);
const preOdds = partitionOutcomeOdds(gridProbs(pre), pre.margin);
console.log(
  `réel prematch  liveScoreModel      margin=${pre.margin} cotes=[${preOdds.map((o) => o.toFixed(2)).join(", ")}] marge=${fmt(margeFromOdds(preOdds))}`,
);

const lv60 = liveScoreModel("A", "B", 1, 1, 60);
const lv60Odds = partitionOutcomeOdds(gridProbs(lv60), lv60.margin);
console.log(
  `réel live 60'  liveScoreModel      margin=${lv60.margin} cotes=[${lv60Odds.map((o) => o.toFixed(2)).join(", ")}] marge=${fmt(margeFromOdds(lv60Odds))}`,
);

const realPre = realMatchScoreModel({
  oddsHome: 2.1,
  oddsDraw: 3.4,
  oddsAway: 3.5,
  isLive: false,
});
const realPreOdds = partitionOutcomeOdds(gridProbs(realPre), realPre.margin);
console.log(
  `réel prematch  realMatchScoreModel margin=${realPre.margin} cotes=[${realPreOdds.map((o) => o.toFixed(2)).join(", ")}] marge=${fmt(margeFromOdds(realPreOdds))}`,
);

const realLv = realMatchScoreModel({
  oddsHome: 2.1,
  oddsDraw: 3.4,
  oddsAway: 3.5,
  homeScore: 1,
  awayScore: 1,
  minute: 60,
  minuteLabel: "60'",
  isLive: true,
});
const realLvOdds = partitionOutcomeOdds(gridProbs(realLv), realLv.margin);
console.log(
  `réel live 60'  realMatchScoreModel margin=${realLv.margin} cotes=[${realLvOdds.map((o) => o.toFixed(2)).join(", ")}] marge=${fmt(margeFromOdds(realLvOdds))}`,
);

// ---------- VIRTUELS ----------
const vOpen = virtualHeadline1x2({
  home: "Alpha",
  away: "Beta",
  homeScore: 0,
  awayScore: 0,
  elapsedSeconds: 0,
});
console.log(
  `virtuel ouverture marge=${fmt(margeFromOdds([vOpen.oddsHome, vOpen.oddsDraw, vOpen.oddsAway]))} cotes=[${vOpen.oddsHome}, ${vOpen.oddsDraw}, ${vOpen.oddsAway}]`,
);

const vLive = virtualHeadline1x2({
  home: "Alpha",
  away: "Beta",
  homeScore: 1,
  awayScore: 0,
  elapsedSeconds: 150,
});
console.log(
  `virtuel live 150s marge=${fmt(margeFromOdds([vLive.oddsHome, vLive.oddsDraw, vLive.oddsAway]))} cotes=[${vLive.oddsHome}, ${vLive.oddsDraw}, ${vLive.oddsAway}]`,
);
