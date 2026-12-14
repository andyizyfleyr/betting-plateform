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

  console.log("5. Ordre domicile/extérieur du flux (inversion home/away)");
  {
    const { normalizeFeedSidesForRow, swapFeedSides } = await import(
      "./src/lib/real-sports-feed"
    );
    const baseFeed = {
      externalId: "600001",
      externalLeague: "esp.1",
      leagueLabel: "LaLiga",
      homeTeam: "Athletic Club",
      awayTeam: "Deportivo de La Coruña",
      homeAliases: ["Athletic Club", "Athletic"],
      awayAliases: ["Deportivo de La Coruña", "Deportivo"],
      homeLogo: null,
      awayLogo: null,
      startsAt: new Date("2026-12-13T14:15:00Z"),
      status: "live" as const,
      minute: "72'",
      homeScore: 0,
      awayScore: 1,
      htHomeScore: 0,
      htAwayScore: 1,
      redHome: 0,
      redAway: 1,
      events: [
        { type: "goal", team: "away", minute: 38, player: "Aubameyang" },
        { type: "red", team: "away", minute: 55, player: "Joueur X" },
      ],
      realStats: {
        possessionHome: 68,
        possessionAway: 32,
        shotsTotalHome: 9,
        shotsTotalAway: 4,
        shotsOnTargetHome: 1,
        shotsOnTargetAway: 3,
        cornersHome: 3,
        cornersAway: 2,
        foulsHome: 12,
        foulsAway: 14,
        offsidesHome: 1,
        offsidesAway: 2,
        savesHome: 2,
        savesAway: 4,
        yellowCardsHome: 1,
        yellowCardsAway: 0,
        htHomeScore: 0,
        htAwayScore: 1,
        statSnapshots: [{ sec: 60, sotH: 1, sotA: 3, shH: 9, shA: 4, corH: 3, corA: 2 }],
        liveFeedProbs: {
          pHome: 0.3,
          pDraw: 0.25,
          pAway: 0.45,
          source: "espn_live" as const,
          updatedAtSec: 3600,
          scoreHome: 0,
          scoreAway: 1,
        },
        updatedAt: "2026-12-13T16:47:00Z",
      },
      venue: "Riazor",
      suggestedOdds: {
        oddsHome: 3.22,
        oddsDraw: 2.42,
        oddsAway: 2.35,
        source: "bookmaker" as const,
        expectedTotalGoals: 2.6,
      },
      liveFeedProbs: {
        pHome: 0.3,
        pDraw: 0.25,
        pAway: 0.45,
        source: "espn_live" as const,
        updatedAtSec: 3600,
        scoreHome: 0,
        scoreAway: 1,
      },
    };

    // (a) Ligne DB « Deportivo domicile » vs flux inversé → réaligné.
    const fixed = normalizeFeedSidesForRow(
      "Deportivo",
      "Athletic Club",
      baseFeed,
    );
    ok(
      fixed.homeTeam === "Deportivo de La Coruña" &&
        fixed.awayTeam === "Athletic Club",
      "flux inversé : noms réalignés sur la ligne",
    );
    ok(
      fixed.homeScore === 1 && fixed.awayScore === 0,
      `flux inversé : score 0-1 du flux → 1-0 pour le domicile (got ${fixed.homeScore}-${fixed.awayScore})`,
    );
    ok(
      fixed.htHomeScore === 1 && fixed.htAwayScore === 0,
      "flux inversé : score MT réaligné",
    );
    ok(
      fixed.redHome === 1 && fixed.redAway === 0,
      "flux inversé : cartons rouges réalignés",
    );
    const goal = fixed.events.find((e) => e.type === "goal");
    ok(
      goal?.team === "home" && goal.player === "Aubameyang",
      "flux inversé : but crédité au DOMICILE (team=home)",
    );
    ok(
      fixed.realStats?.possessionHome === 32 &&
        fixed.realStats?.possessionAway === 68 &&
        fixed.realStats?.htHomeScore === 1 &&
        fixed.realStats?.statSnapshots?.[0].sotH === 3,
      "flux inversé : statistiques réalignées",
    );
    ok(
      fixed.realStats?.liveFeedProbs?.pHome === 0.45 &&
        fixed.realStats?.liveFeedProbs?.pAway === 0.3,
      "flux inversé : probabilités live réalignées",
    );
    ok(
      fixed.suggestedOdds.oddsHome === 2.35 &&
        fixed.suggestedOdds.oddsAway === 3.22,
      "flux inversé : cotes 1X2 réalignées",
    );
    ok(
      fixed.liveFeedProbs?.pHome === 0.45 &&
        fixed.liveFeedProbs?.scoreHome === 1,
      "flux inversé : probabilités top-level réalignées",
    );

    // (b) Ligne déjà alignée → aucune modification.
    const straight = normalizeFeedSidesForRow(
      "Athletic Club",
      "Deportivo de La Coruña",
      baseFeed,
    );
    ok(
      straight === baseFeed,
      "flux déjà aligné → tel quel (aucun swap)",
    );

    // (c) Swap idempotent : deux swaps = original.
    const twice = swapFeedSides(swapFeedSides(baseFeed));
    ok(
      JSON.stringify(twice) === JSON.stringify(baseFeed),
      "swapFeedSides appliqué deux fois → identique à l'original",
    );

    // --- Anti-oscillation (rapport : le but sautait d'une équipe à l'autre) ---
    const {
      decideFeedSideOrientation,
      feedProposesStrictInversion,
    } = await import("./src/lib/real-sports-feed");

    // (d) Orientation décidée par les noms.
    ok(
      decideFeedSideOrientation("Athletic Club", "Deportivo de La Coruña", baseFeed) ===
        "straight",
      "orientation : noms résolus dans l'ordre → straight",
    );
    ok(
      decideFeedSideOrientation("Deportivo", "Athletic Club", baseFeed) === "flipped",
      "orientation : noms résolus en croisé → flipped",
    );

    // (e) Indécis : noms non résolus + marqueurs absents → unknown (aucune devinette).
    const unknownFeed = {
      ...baseFeed,
      externalId: "900001",
      homeAliases: ["Club Inconnu XYZ"],
      awayAliases: ["Autre Club QQQ"],
      sidesMarker: "none" as const,
    };
    ok(
      decideFeedSideOrientation("Deportivo", "Athletic Club", unknownFeed) === "unknown",
      "orientation : noms non résolus sans marqueur → unknown (pas de devinette)",
    );

    // (f) Marqueurs homeAway complets → ordre officiel fiable, même sans noms.
    ok(
      decideFeedSideOrientation("Deportivo", "Athletic Club", {
        ...unknownFeed,
        sidesMarker: "both",
      }) === "straight",
      "orientation : marqueurs homeAway complets → straight",
    );

    // (g) Sticky : une orientation résolue ne régresse pas en unknown sur un tick indécis.
    const stickyFeed = { ...baseFeed, externalId: "900002" };
    decideFeedSideOrientation("Deportivo", "Athletic Club", stickyFeed); // → flipped (mémorisé)
    const laterUnknown = {
      ...unknownFeed,
      externalId: "900002",
      homeAliases: ["ZZZ Inconnu"],
      awayAliases: ["QQQ Inconnu"],
      sidesMarker: "none" as const,
    };
    ok(
      decideFeedSideOrientation("Deportivo", "Athletic Club", laterUnknown) === "flipped",
      "orientation sticky : un tick indécis réutilise la dernière orientation résolue",
    );

    // (h) Filet : flux indécis proposant l'inversion stricte de l'état connu → détection.
    ok(
      feedProposesStrictInversion(
        { ...unknownFeed, homeScore: 0, awayScore: 1 },
        1,
        0,
      ) === true,
      "filet : indécis proposant 0-1 alors que la ligne dit 1-0 → inversion stricte détectée",
    );
    ok(
      feedProposesStrictInversion(
        { ...unknownFeed, homeScore: 1, awayScore: 0 },
        1,
        0,
      ) === false,
      "filet : indécis confirmant 1-0 → aucune inversion",
    );
    ok(
      feedProposesStrictInversion(
        { ...unknownFeed, homeScore: 0, awayScore: 1 },
        0,
        0,
      ) === false,
      "filet : état symétrique 0-0 → jamais bloqué (inversion non détectable)",
    );

    // (i) Scénario du bug (régression) : tick résolu puis tick indécis inversé —
    // la décision sticky empêche l'oscillation droite/inversée.
    const osc = { ...baseFeed, externalId: "900003" };
    const tickResolved = decideFeedSideOrientation("Deportivo", "Athletic Club", osc);
    const tickUnknownInverted = decideFeedSideOrientation("Deportivo", "Athletic Club", {
      ...osc,
      homeAliases: ["X Y"],
      awayAliases: ["Z W"],
      sidesMarker: "none" as const,
    });
    ok(
      tickResolved === "flipped" && tickUnknownInverted === "flipped",
      "anti-oscillation : tick résolu puis indécis → même orientation (le score ne clignote plus)",
    );
  }

  console.log("6. Stabilité des cotes (pas de dérive sans raison)");
  {
    const { virtualHeadline1x2 } = await import("./src/lib/virtual-markets");
    const { buildRealMatchMarkets } = await import("./src/lib/markets");

    // (a) Virtuel : dans un même palier de cotation (10 s), cotes strictement identiques.
    const inPalier = [100, 101, 102, 103, 104, 105, 106, 107].map((el) =>
      JSON.stringify(
        virtualHeadline1x2({
          home: "Alpha",
          away: "Beta",
          homeScore: 0,
          awayScore: 0,
          elapsedSeconds: el,
        }),
      ),
    );
    ok(
      inPalier.every((x) => x === inPalier[0]),
      "virtuel : elapsed dans le même palier → cotes strictement identiques (pas de dérive seconde par seconde)",
    );

    // (b) Virtuel : franchissement de palier autorise un nouveau pricing.
    const p1 = virtualHeadline1x2({
      home: "Alpha", away: "Beta", homeScore: 0, awayScore: 0, elapsedSeconds: 100,
    });
    const p2 = virtualHeadline1x2({
      home: "Alpha", away: "Beta", homeScore: 0, awayScore: 0, elapsedSeconds: 130,
    });
    ok(
      JSON.stringify(p1) !== JSON.stringify(p2),
      "virtuel : franchissement de palier (100 s → 130 s) → réévaluation possible",
    );

    // (c) Virtuel : un but reste immédiat malgré le palier (score non quantisé).
    const g1 = virtualHeadline1x2({
      home: "Alpha", away: "Beta", homeScore: 1, awayScore: 0, elapsedSeconds: 100,
    });
    const g2 = virtualHeadline1x2({
      home: "Alpha", away: "Beta", homeScore: 2, awayScore: 0, elapsedSeconds: 104,
    });
    ok(
      JSON.stringify(g1) !== JSON.stringify(g2),
      "virtuel : but (score change) → cotes recalculées immédiatement",
    );

    // (d) Réel : build live strictement déterministe sur now croissant.
    const realRow: any = {
      id: 1, sport: "football", league: "LaLiga",
      homeTeam: "Deportivo", awayTeam: "Athletic Club",
      status: "live", source: "manual", minute: "72'",
      startsAt: new Date("2026-12-13T14:15:00Z"),
      homeScore: 0, awayScore: 1, oddsHome: 3.22, oddsDraw: 2.42, oddsAway: 2.35,
      events: [{ type: "goal", team: "away", minute: 38, player: "X" }],
      realStats: {
        clockSeconds: 4321, clockPeriod: 2,
        possessionHome: 45, possessionAway: 55,
        shotsTotalHome: 8, shotsTotalAway: 11,
        shotsOnTargetHome: 2, shotsOnTargetAway: 4,
        cornersHome: 3, cornersAway: 5, foulsHome: 10, foulsAway: 12,
        offsidesHome: 1, offsidesAway: 2, savesHome: 3, savesAway: 2,
        yellowCardsHome: 1, yellowCardsAway: 2, htHomeScore: 0, htAwayScore: 1,
        statSnapshots: [], liveFeedProbs: null, updatedAt: "2026-12-13T16:47:00Z",
      },
    };
    const base = Date.parse("2026-12-13T16:47:00Z");
    const builds = [0, 1, 2, 3, 4, 5].map((i) =>
      JSON.stringify(buildRealMatchMarkets(realRow, base + i * 1000)),
    );
    ok(
      builds.every((x) => x === builds[0]),
      "réel : build live sur now croissant → cotes strictement identiques (aucune dérive)",
    );
  }

  // ---- (7) Deadband d'affichage (tâche 39) : cotes stables type bookmaker ----
  // La valeur AFFICHÉE ne bouge que si le mouvement dépasse le seuil
  // max(0.03, 1.5 %) : plus de micro-variation ni d'aller-retour entre la
  // liste et le détail d'un match — mais un but reste visible immédiatement.
  {
    const { oddsStableThreshold, nextStableOdds } = await import(
      "@/components/odds-trend-corner"
    );

    ok(
      near(oddsStableThreshold(1.75), 0.03),
      "seuil cote basse (1.75) = 0.03",
    );
    ok(
      near(oddsStableThreshold(15), 0.225),
      "seuil cote haute (15) = 1.5 % → 0.225",
    );

    ok(
      nextStableOdds(1.75, 1.76) === 1.75,
      "micro-variation 1.75 → 1.76 (Δ0.01 < seuil) : affichage strictement figé",
    );
    ok(
      nextStableOdds(1.75, 1.74) === 1.75,
      "baisse microscopique 1.75 → 1.74 : pas de flash rouge",
    );
    ok(
      nextStableOdds(15, 15.2) === 15,
      "cote haute 15 → 15.2 (Δ0.2 < 0.225) : figée aussi",
    );

    ok(
      nextStableOdds(1.75, 1.79) === 1.79,
      "mouvement significatif Δ0.04 ≥ seuil : la valeur suit",
    );
    ok(
      nextStableOdds(15, 15.5) === 15.5,
      "cote haute Δ0.5 ≥ 0.225 : la valeur suit",
    );

    ok(
      nextStableOdds(1.75, 4.2) === 4.2,
      "but (1.75 → 4.2) : événement majeur affiché immédiatement",
    );

    // Aller-retour entre deux sources (fusion liste/détail du betslip) :
    // aucune oscillation ne doit atteindre l'affichage.
    let shown = 1.75;
    for (const v of [1.76, 1.75, 1.76, 1.75, 1.76]) {
      shown = nextStableOdds(shown, v);
    }
    ok(
      shown === 1.75,
      "alternance de sources ±0.01 → aucune oscillation affichée (0 flash)",
    );

    ok(
      nextStableOdds(1.75, Number.NaN) === 1.75,
      "valeur invalide (NaN) ignorée",
    );
  }

  // ---- (8) Audit système d'affichage : source unique, pas de flash, ----
  // ----     pas d'écrasement par une réponse ancienne, cohérence pages ----
  {
    const { QueryClient } = await import("@tanstack/react-query");
    const {
      mergeSingleSlimIntoFullMatch,
      writeMatchEverywhere,
      preferFresherDetailCaches,
      pulseQueryKeys,
    } = await import("@/lib/query-client");

    const mkGroup = (key: string, odds: number) => ({
      key,
      label: key,
      outcomes: [
        { key: "home", label: "1", odds },
        { key: "draw", label: "N", odds: odds + 0.5 },
        { key: "away", label: "2", odds: odds + 1 },
      ],
    });
    const mkMatch = (id: number, resultOdds: number, otherOdds = 3.5): any => ({
      id,
      status: "live",
      minute: "60'",
      homeScore: 1,
      awayScore: 0,
      marketCount: 2,
      markets: [mkGroup("result", resultOdds), mkGroup("other", otherOdds)],
    });

    // (a) Refresh sans changement → AUCUNE nouvelle référence (0 flash / 0 re-render).
    const full = mkMatch(7, 1.75);
    const slimSame = mkMatch(7, 1.75);
    const mergedSame = mergeSingleSlimIntoFullMatch(full, slimSame, {
      existingAtMs: 2_000,
      slimAtMs: 1_000,
    });
    ok(
      mergedSame === full,
      "refresh sans changement de cote → même référence (aucun flash, aucun re-render)",
    );

    // (b) Le slim PLUS ANCIEN que le détail complet ne peut pas écraser (scénario #5).
    const slimOlder = mkMatch(7, 9.99);
    const mergedOlder = mergeSingleSlimIntoFullMatch(full, slimOlder, {
      existingAtMs: 5_000,
      slimAtMs: 1_000,
    });
    ok(
      mergedOlder === full && mergedOlder.markets[0].outcomes[0].odds === 1.75,
      "réponse de liste plus ancienne → ignorée (ne régresse pas vers 9.99)",
    );

    // (c) Modification réelle → seul le groupe concerné change ; les autres
    //     groupes conservent leur référence exacte (aucune perturbation).
    const fullBefore = mkMatch(7, 1.75, 3.5);
    const otherBefore = fullBefore.markets[1];
    const slimNew = mkMatch(7, 2.1, 99); // le slim ne porte que « result »
    slimNew.markets = [slimNew.markets[0]];
    const mergedNew = mergeSingleSlimIntoFullMatch(fullBefore, slimNew, {
      existingAtMs: 1_000,
      slimAtMs: 9_000,
    });
    ok(
      mergedNew.markets[0].outcomes[0].odds === 2.1,
      "modification réelle → la cote concernée est mise à jour (1.75 → 2.1)",
    );
    ok(
      mergedNew.markets[1] === otherBefore,
      "les autres marchés ne sont pas perturbés (même référence)",
    );

    // (d) Source unique : une fiche écrite est visible à l'identique dans les
    //     DEUX caches (liste + détail) → cohérence inter-pages.
    const qc = new QueryClient();
    const m4 = mkMatch(4, 1.5);
    qc.setQueryData(pulseQueryKeys.matches, {
      matches: [m4],
      serverTime: "2026-12-13T10:00:00.000Z",
    });
    qc.setQueryData(pulseQueryKeys.matchDetail(4), {
      match: m4,
      serverTime: "2026-12-13T10:00:00.000Z",
    });
    const fresh4 = mkMatch(4, 1.9);
    writeMatchEverywhere(qc, {
      match: fresh4,
      serverTime: "2026-12-13T10:00:05.000Z",
    });
    const fromList = qc
      .getQueryData<{ matches: any[] }>(pulseQueryKeys.matches)!
      .matches.find((m) => m.id === 4);
    const fromDetail = qc.getQueryData<{ match: any }>(
      pulseQueryKeys.matchDetail(4),
    )!.match;
    ok(
      fromList.markets[0].outcomes[0].odds === 1.9 &&
        fromDetail.markets[0].outcomes[0].odds === 1.9,
      "même sélection → même valeur dans la liste ET dans le détail (cohérence inter-pages)",
    );

    // (e) Une écriture plus ancienne n'écrase pas la valeur fraîche (scénario #5).
    writeMatchEverywhere(qc, {
      match: mkMatch(4, 1.1),
      serverTime: "2026-12-13T09:00:00.000Z", // 1 h plus vieille
    });
    const afterOld = qc
      .getQueryData<{ matches: any[] }>(pulseQueryKeys.matches)!
      .matches.find((m) => m.id === 4);
    ok(
      afterOld.markets[0].outcomes[0].odds === 1.9,
      "écriture obsolète (serverTime plus ancien) → valeur récente conservée",
    );

    // (f) Une réponse de liste plus vielle que la fiche détail ne régresse pas
    //     (navigation retour : la page liste réaffiche la dernière valeur connue).
    const listPayload = preferFresherDetailCaches(qc, {
      matches: [mkMatch(4, 1.2)],
      serverTime: "2026-12-13T09:30:00.000Z",
    });
    ok(
      listPayload.matches.find((m) => m.id === 4)!.markets[0].outcomes[0]
        .odds === 1.9,
      "réponse de liste plus ancienne que le détail → conserve la valeur du détail (navigation sans réinitialisation)",
    );

    // (g) Actualisation sans changement de contenu → le cache conserve la
    //     MÊME référence (structural sharing TanStack) : aucun re-render.
    const listNow = qc.getQueryData<{ matches: any[]; serverTime?: string }>(
      pulseQueryKeys.matches,
    )!;
    const identicalPayload = {
      matches: listNow.matches.map((m) => ({ ...m })), // nouvelle réponse, même contenu
      serverTime: listNow.serverTime,
    };
    const refreshed = preferFresherDetailCaches(qc, identicalPayload);
    ok(
      refreshed === identicalPayload,
      "réponse identique → helper sans effet (le structural sharing conserve ensuite la référence du cache)",
    );
    qc.setQueryData(pulseQueryKeys.matches, refreshed);
    ok(
      qc.getQueryData(pulseQueryKeys.matches) === listNow,
      "actualisation sans changement réel → MÊME référence dans le cache (0 re-render, 0 flash)",
    );
  }

  // ---- (9) Store combo Zustand (web) : logique migrée du Context ----
  {
    // Stub sessionStorage pour node (persistance du coupon).
    const mem = new Map<string, string>();
    (globalThis as Record<string, unknown>).sessionStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    const { useComboStore, COMBO_STORAGE_KEY } = await import(
      "@/lib/combo-store"
    );
    useComboStore.setState({
      legs: [],
      open: false,
      quickMode: false,
      maxLegs: 30,
      feedback: {},
    });

    const legA = {
      uid: "sport-1",
      kind: "sport",
      matchId: 1,
      matchSource: "manual",
      title: "Alpha – Beta",
      league: "Liga",
      market: "result",
      selection: "home",
      selectionLabel: "1",
      odds: 1.5,
    } as any;

    ok(
      useComboStore.getState().toggle(legA) === "added",
      "combo : ajout d'une sélection → 'added'",
    );
    ok(
      useComboStore.getState().legs.length === 1,
      "combo : la sélection est dans le store",
    );
    ok(
      mem.has(COMBO_STORAGE_KEY),
      "combo : persistance sessionStorage conservée",
    );
    ok(
      useComboStore.getState().toggle(legA) === "removed",
      "combo : re-toggle identique → 'removed'",
    );

    // Mélange réel/virtuel interdit (logique métier préservée).
    useComboStore.setState({ legs: [] });
    useComboStore.getState().toggle(legA);
    const legVirtual = { ...legA, uid: "sport-2", matchId: 2, matchSource: "virtual" };
    ok(
      useComboStore.getState().toggle(legVirtual) === "source_conflict",
      "combo : mélange réel/virtuel → 'source_conflict'",
    );

    // Plafond (limite de mise injectée depuis le provider).
    useComboStore.setState({ legs: [], maxLegs: 1 });
    ok(
      useComboStore.getState().toggle({ ...legA, uid: "sport-3", matchId: 3 }) ===
        "added",
      "combo : première sélection sous le plafond → 'added'",
    );
    ok(
      useComboStore.getState().toggle({ ...legA, uid: "sport-4", matchId: 4 }) ===
        "full",
      "combo : plafond atteint → 'full'",
    );

    // isIn + clear (sélecteurs utilisés par les boutons de cotes).
    ok(
      useComboStore.getState().isIn("sport-3", "result", "home") === true,
      "combo : isIn trouve la sélection",
    );
    useComboStore.getState().clear();
    ok(
      useComboStore.getState().legs.length === 0 &&
        mem.get(COMBO_STORAGE_KEY) === "[]",
      "combo : clear vide le store ET la persistance",
    );

    // Hydratation depuis la persistance.
    mem.set(
      COMBO_STORAGE_KEY,
      JSON.stringify([{ ...legA, odds: 0 }, { ...legA, uid: "sport-9", odds: 0 }]),
    );
    await useComboStore.getState().hydrate();
    ok(
      useComboStore.getState().legs.length === 2 &&
        useComboStore.getState().legs[0].odds === 0,
      "combo : hydrate restaure les sélections (cotes à 0, rechargées avant validation)",
    );
    useComboStore.setState({ legs: [], maxLegs: 30 });
  }

  console.log(`\n${passed}/${passed + failed} réussis`);
  if (failed > 0) process.exitCode = 1;
}

void main();
