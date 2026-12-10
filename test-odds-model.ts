/**
 * Tests du modèle maison — invariants anti-catastrophe (plan « fort comme 1xbet »).
 * Scénario canonique : Kairat–Craiova 0-3 à 84' (faille BTTS Oui 1,17 vs book 6,10).
 *
 * Lancement :
 *   PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx test-odds-model.ts
 */
import {
  realMatchScoreModel,
  resolveEffectiveRealLiveMinute,
  type LiveScoreModel,
} from "./src/db/fixtures";

let pass = 0;
let fail = 0;

function expect(name: string, ok: boolean, info = ""): void {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name} ${info}`);
  }
}

/** P(les deux équipes ont marqué) sur la grille finale jointe. */
function pBtts(m: LiveScoreModel): number {
  let p = 0;
  for (let h = 0; h < m.grid.length; h++) {
    for (let a = 0; a < m.grid[h].length; a++) {
      if (h >= 1 && a >= 1) p += m.grid[h][a];
    }
  }
  return p;
}

/** P(total de buts ≥ k) sur la grille finale jointe. */
function pTotalAtLeast(m: LiveScoreModel, k: number): number {
  let p = 0;
  for (let h = 0; h < m.grid.length; h++) {
    for (let a = 0; a < m.grid[h].length; a++) {
      if (h + a >= k) p += m.grid[h][a];
    }
  }
  return p;
}

function pWinHome(m: LiveScoreModel): number {
  let p = 0;
  for (let h = 0; h < m.grid.length; h++) {
    for (let a = 0; a < m.grid[h].length; a++) {
      if (h > a) p += m.grid[h][a];
    }
  }
  return p;
}

function pWinAway(m: LiveScoreModel): number {
  let p = 0;
  for (let h = 0; h < m.grid.length; h++) {
    for (let a = 0; a < m.grid[h].length; a++) {
      if (a > h) p += m.grid[h][a];
    }
  }
  return p;
}

async function main(): Promise<void> {
  console.log("\n[1] Kairat 0-3 / 84' avec chrono résolu (sans provider) — le prix ne doit plus");
  console.log("    être arbitragable (cible book : Oui 6,10 → notre Oui ≥ 4,0).");
  const kairat = realMatchScoreModel({
    oddsHome: 2.6,
    oddsDraw: 3.4,
    oddsAway: 2.7,
    homeScore: 0,
    awayScore: 3,
    minute: 84,
    minuteLabel: "84'",
    isLive: true,
  });
  expect(
    "0-3/84' : extérieur > 0,90 (spec)",
    pWinAway(kairat) > 0.9,
    `pA=${pWinAway(kairat).toFixed(3)}`,
  );
  expect(
    "0-3/84' : P(BTTS) < 0,35 (spec ; book = 0,16)",
    pBtts(kairat) < 0.35,
    `pBtts=${pBtts(kairat).toFixed(3)}`,
  );
  expect(
    "0-3/84' : P(total ≥ 4) < 0,65 (spec)",
    pTotalAtLeast(kairat, 4) < 0.65,
    `pT4=${pTotalAtLeast(kairat, 4).toFixed(3)}`,
  );
  expect(
    "0-3/84' : marge live ∈ [0,05 ; 0,09]",
    kairat.margin >= 0.05 - 1e-9 && kairat.margin <= 0.09 + 1e-9,
    `margin=${kairat.margin}`,
  );

  console.log("\n[2] Chrono absent (label null, pas d'horloge) — prior mid-jeu 0,55, jamais rem=1.");
  const noClock = realMatchScoreModel({
    oddsHome: 2.6,
    oddsDraw: 3.4,
    oddsAway: 2.7,
    homeScore: 0,
    awayScore: 3,
    minute: 0,
    minuteLabel: null,
    isLive: true,
  });
  expect(
    "chrono absent : P(BTTS) ≤ 0,65 (borné, pas de « plein temps »)",
    pBtts(noClock) <= 0.65,
    `pBtts=${pBtts(noClock).toFixed(3)}`,
  );
  expect(
    "chrono absent : extérieur reste favori ≥ 0,70",
    pWinAway(noClock) >= 0.7,
    `pA=${pWinAway(noClock).toFixed(3)}`,
  );

  console.log("\n[3] resolveEffectiveRealLiveMinute — remShare borné dans tous les états.");
  const r84 = resolveEffectiveRealLiveMinute(84, "84'", null);
  expect("84' → remShare ≤ 0,15", r84.remShare <= 0.15, `rem=${r84.remShare}`);
  const rNone = resolveEffectiveRealLiveMinute(0, null, null);
  expect(
    "chrono absent → remShare = 0,55",
    Math.abs(rNone.remShare - 0.55) < 1e-9,
    `rem=${rNone.remShare}`,
  );
  const r90 = resolveEffectiveRealLiveMinute(90, "90+3'", null);
  expect("90+3' → remShare ≤ 0,05", r90.remShare <= 0.05, `rem=${r90.remShare}`);
  const r20 = resolveEffectiveRealLiveMinute(20, "20'", null);
  expect(
    "20' → remShare ∈ [0,5 ; 0,9]",
    r20.remShare >= 0.5 && r20.remShare <= 0.9,
    `rem=${r20.remShare}`,
  );

  console.log("\n[4] Rouge : pénalité appliquée et décroissante avec le temps restant.");
  const base = {
    oddsHome: 2.0,
    oddsDraw: 3.4,
    oddsAway: 3.8,
    homeScore: 0,
    awayScore: 0,
    isLive: true,
  };
  const clean30 = realMatchScoreModel({ ...base, minute: 30, minuteLabel: "30'" });
  const red30 = realMatchScoreModel({ ...base, minute: 30, minuteLabel: "30'", redHome: 1 });
  const clean89 = realMatchScoreModel({ ...base, minute: 89, minuteLabel: "89'" });
  const red89 = realMatchScoreModel({ ...base, minute: 89, minuteLabel: "89'", redHome: 1 });
  const gap30 = pWinHome(clean30) - pWinHome(red30);
  const gap89 = pWinHome(clean89) - pWinHome(red89);
  expect("rouge à 30' : pénalité visible (gap > 0,01)", gap30 > 0.01, `gap=${gap30.toFixed(4)}`);
  expect("rouge : décroissance (gap 89' ≤ gap 30')", gap89 <= gap30 + 1e-9, `g89=${gap89.toFixed(4)} g30=${gap30.toFixed(4)}`);

  console.log("\n[5] Facteur score linéaire : le leader ralentit, le poursuivant pousse (15').");
  const lvl15 = realMatchScoreModel({
    oddsHome: 1.5,
    oddsDraw: 4.0,
    oddsAway: 6.0,
    homeScore: 0,
    awayScore: 0,
    minute: 15,
    minuteLabel: "15'",
    isLive: true,
  });
  const lead15 = realMatchScoreModel({
    oddsHome: 1.5,
    oddsDraw: 4.0,
    oddsAway: 6.0,
    homeScore: 1,
    awayScore: 0,
    minute: 15,
    minuteLabel: "15'",
    isLive: true,
  });
  expect("1-0 : λ du leader < λ à égalité", lead15.lamH < lvl15.lamH, `lamH ${lead15.lamH.toFixed(3)} vs ${lvl15.lamH.toFixed(3)}`);
  expect("1-0 : λ du poursuivant > λ à égalité", lead15.lamA > lvl15.lamA, `lamA ${lead15.lamA.toFixed(3)} vs ${lvl15.lamA.toFixed(3)}`);

  console.log(`\n${pass} OK / ${fail} échec(s)`);
  if (fail > 0) process.exit(1);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
