/**
 * Stabilité live « flash » (tâche 11) :
 *  (1) clamp anti-régression de score — un relevé ESPN plus ancien n'annule pas un but ;
 *  (2) EWMA à l'ingestion — pure, déterministe, α=0,3 / α=1 sur incident ;
 *  (3) garde de fraîcheur serverTime — un cache plus récent n'est jamais écrasé ;
 *  (4) build de cotes pur — deux builds identiques → identiques (plus de mutation EWMA).
 *
 * Lancement : PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx test-live-stability.ts
 */

let passed = 0;
let failed = 0;

function ok(cond: boolean, msg: string): void {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${msg}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${msg}`);
  }
}

function near(a: number, b: number, eps = 1e-9): boolean {
  return Math.abs(a - b) <= eps;
}

async function main(): Promise<void> {
  process.env.PARTYKIT_HOST ??= "x";
  process.env.PARTYKIT_SECRET ??= "x";
  process.env.DATABASE_URL ??= "postgres://user:pass@127.0.0.1:5432/db";

  const { smoothLiveFeedProbs, resolveLiveFeedScores } = await import(
    "./src/lib/real-sports-feed"
  );
  const { preferNewerServerTime } = await import("./src/lib/query-client");

  console.log("1. resolveLiveFeedScores (anti-flash but côté serveur)");
  {
    // Relevé retardé pendant le direct : score plus bas → on conserve le score affiché.
    const r1 = resolveLiveFeedScores(
      { home: 1, away: 0, status: "live" },
      { status: "live", homeScore: 0, awayScore: 0 },
    );
    ok(r1.home === 1 && r1.away === 0 && r1.regressed, "live/live + score ESPN plus bas → score conservé");
    // Relevé plus frais (but marqué) → accepté.
    const r2 = resolveLiveFeedScores(
      { home: 1, away: 0, status: "live" },
      { status: "live", homeScore: 2, awayScore: 0 },
    );
    ok(r2.home === 2 && !r2.regressed, "live/live + score ESPN plus haut → but accepté");
    // Coup de sifflet final : rectification VAR descendante acceptée.
    const r3 = resolveLiveFeedScores(
      { home: 2, away: 0, status: "live" },
      { status: "finished", homeScore: 1, awayScore: 0 },
    );
    ok(r3.home === 1 && !r3.regressed, "fin de match + score corrigé à la baisse → accepté (VAR)");
    // Score absent du relevé → on garde le précédent.
    const r4 = resolveLiveFeedScores(
      { home: 1, away: 1, status: "live" },
      { status: "live", homeScore: null, awayScore: null },
    );
    ok(r4.home === 1 && r4.away === 1 && !r4.regressed, "relevé sans score → précédent conservé");
    // Première synchronisation upcoming → live.
    const r5 = resolveLiveFeedScores(
      { home: 0, away: 0, status: "upcoming" },
      { status: "live", homeScore: 1, awayScore: 0 },
    );
    ok(r5.home === 1 && !r5.regressed, "upcoming → live : score du flux accepté");
  }

  console.log("2. smoothLiveFeedProbs (EWMA à l'ingestion, pure)");
  {
    const raw = {
      pHome: 0.6,
      pDraw: 0.25,
      pAway: 0.15,
      source: "espn_live" as const,
      updatedAtSec: 1_000,
      scoreHome: 1,
      scoreAway: 0,
    };
    const prev = {
      pHome: 0.5,
      pDraw: 0.3,
      pAway: 0.2,
      source: "espn_live" as const,
      updatedAtSec: 900,
      scoreHome: 1,
      scoreAway: 0,
    };
    // Pas d'état : deux appels identiques → sorties identiques (déterminisme).
    const a = smoothLiveFeedProbs(prev, raw, false);
    const b = smoothLiveFeedProbs(prev, raw, false);
    ok(
      a.pHome === b.pHome && a.pDraw === b.pDraw && a.pAway === b.pAway,
      "déterministe : deux applets identiques → identiques (aucune mutation d'état)",
    );
    // α = 0,3 : prev + 0,3 × (raw − prev).
    ok(
      near(a.pHome, 0.5 + 0.3 * 0.1) &&
        near(a.pDraw, 0.3 + 0.3 * (-0.05)) &&
        near(a.pAway, 0.2 + 0.3 * (-0.05)),
      "α=0,3 appliqué mathématiquement",
    );
    // Incident (but/rouge) → α = 1 (aucun lissage).
    const inc = smoothLiveFeedProbs(prev, raw, true);
    ok(
      inc.pHome === raw.pHome && inc.pDraw === raw.pDraw && inc.pAway === raw.pAway,
      "incidentChanged → α=1 : valeur brute immédiate",
    );
    // Premier état → brut.
    const first = smoothLiveFeedProbs(null, raw, false);
    ok(first.pHome === raw.pHome, "pas d'état précédent → brut");
    // Les entrées ne sont pas mutées.
    ok(
      prev.pHome === 0.5 && raw.pHome === 0.6,
      "entrées non mutées (pur)",
    );
  }

  console.log("3. preferNewerServerTime (garde serverTime anti-flash)");
  {
    const t10 = "2026-12-10T22:10:00.000Z";
    const t8 = "2026-12-10T22:08:00.000Z";
    const older = { serverTime: t8, value: "ancien" };
    const newer = { serverTime: t10, value: "recent" };
    ok(
      preferNewerServerTime(newer, older).value === "recent",
      "réponse HTTP ancienne après cache plus récent → cache conservé",
    );
    ok(
      preferNewerServerTime(older, newer).value === "recent",
      "snapshot WS plus ancien après fiche fraîche → fiche conservée",
    );
    const noSt = { value: "sans-st" };
    ok(
      preferNewerServerTime(newer, noSt as typeof newer).value === "sans-st",
      "incoming sans serverTime → incoming accepté",
    );
    ok(
      preferNewerServerTime(undefined, newer).value === "recent",
      "cache vide → incoming accepté",
    );
    const bad = { serverTime: "not-a-date", value: "malformé" };
    ok(
      preferNewerServerTime(bad, newer).value === "recent",
      "serverTime malformé → incoming accepté",
    );
  }

  console.log("4. Purité du build de cotes (plus de mutation EWMA par appel)");
  {
    const { realMatchScoreModel } = await import("./src/db/fixtures");
    const params = {
      oddsHome: 2.1,
      oddsDraw: 3.4,
      oddsAway: 3.5,
      isLive: true,
      homeScore: 1,
      awayScore: 0,
      minute: 67,
      realStats: {
        clockSeconds: 4_020,
        liveFeedProbs: {
          pHome: 0.62,
          pDraw: 0.24,
          pAway: 0.14,
          source: "espn_live" as const,
          updatedAtSec: 4_020,
          scoreHome: 1,
          scoreAway: 0,
        },
      },
    };
    const m1 = realMatchScoreModel(params);
    const m2 = realMatchScoreModel(params);
    ok(
      JSON.stringify(m1) === JSON.stringify(m2),
      "deux builds consécutifs avec mêmes entrées → sorties strictement identiques",
    );
    // Un troisième appel après un « poll » sans changement de flux → identique encore.
    const m3 = realMatchScoreModel(params);
    ok(
      JSON.stringify(m1) === JSON.stringify(m3),
      "troisième poll sans nouvelle donnée flux → cotes inchangées",
    );
  }

  console.log(`\n${passed}/${passed + failed} réussis`);
  if (failed > 0) process.exitCode = 1;
}

void main();
