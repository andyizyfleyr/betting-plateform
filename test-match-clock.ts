/**
 * Tâche « page de match » — deux bugs :
 *  1) filtre de période : `h2_*` classé « halftime » → l'onglet « 2ème mi-temps »
 *     vide disparaît et la rangée affiche « 1ère mi-temps » pendant la 2e période ;
 *  2) temps écoulé : l'arrêt de la 1re mi-temps (« 45+N », chrono ≥ 45:00) était
 *     traité comme une bascule en 2e période → libellé réécrit « 90+N' », période
 *     forcée à 2, et à la fin du match le N du libellé (« 90+3 ») était ignoré.
 *
 * Exécution : PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx test-match-clock.ts
 */
import {
  computeLiveClockSnapshot,
} from "./src/lib/live-clock";
import {
  isSecondHalfByEvidence,
  normalizeDisplayMinute,
} from "./src/lib/real-sports-feed";
import { halfPeriodMarkets } from "./src/lib/markets";
import { inferCategory } from "./src/components/market-sheet";
import type { MarketGroup } from "./src/lib/api";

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

function asGroup(key: string, category: string): MarketGroup {
  return { key, label: key, short: key, category } as unknown as MarketGroup;
}

function main(): void {
  console.log("1. Libellé « 45+N » pendant l'arrêt de la 1re mi-temps (web)");
  {
    const s = computeLiveClockSnapshot({
      status: "live",
      source: "manual",
      minute: "45+2",
      realStats: { clockSeconds: 2732, clockPeriod: 1 },
    });
    ok(s.display === "45+2’", `« 45+2 » reste « 45+2’ » (obtenu « ${s.display} »)`);
    ok(s.gameMinute === 45, `gameMinute = 45 (obtenu ${s.gameMinute})`);
    ok(!s.display.startsWith("90"), "ne bascule jamais en « 90+… »");
    ok(s.elapsedSeconds === 2700 + 2 * 60, `écoulé = 47 min (obtenu ${s.elapsedSeconds}s)`);
  }

  console.log("2. Fin de match : le N officiel du libellé prime sur l'horloge");
  {
    const s = computeLiveClockSnapshot({
      status: "live",
      source: "manual",
      minute: "90+3",
      realStats: { clockSeconds: 5410, clockPeriod: 2 },
    });
    ok(s.display === "90+3’", `« 90+3 » affiche « 90+3’ » (obtenu « ${s.display} »)`);
    ok(s.gameMinute === 90, `gameMinute = 90 (obtenu ${s.gameMinute})`);
  }

  console.log("3. « 45:32 » (chrono cumulé > 45:00) = toujours 1re période");
  {
    const s = computeLiveClockSnapshot({
      status: "live",
      source: "manual",
      minute: "45:32",
      realStats: { clockSeconds: 2732, clockPeriod: 1 },
    });
    ok(s.display.startsWith("45+"), `affiche « 45+… » (obtenu « ${s.display} »)`);
    ok(!s.display.startsWith("90"), "ne devient pas « 90+… »");
    ok(s.gameMinute === 45, `gameMinute = 45 (obtenu ${s.gameMinute})`);
  }

  console.log("4. Match en cours et pause de mi-temps");
  {
    const s = computeLiveClockSnapshot({
      status: "live",
      source: "manual",
      minute: "67'",
      realStats: { clockSeconds: 4020, clockPeriod: 2 },
    });
    ok(s.display.includes("67"), `minute 67 affichée (obtenu « ${s.display} »)`);
    const ht = computeLiveClockSnapshot({
      status: "live",
      source: "manual",
      minute: "MT",
      realStats: { clockSeconds: 2700, clockPeriod: 1 },
    });
    ok(ht.isHalfTime, "« MT » → pause de mi-temps");
    ok(ht.gameMinute === 45, `mi-temps → gameMinute 45 (obtenu ${ht.gameMinute})`);
  }

  console.log("5. Preuve de période côté serveur (isSecondHalfByEvidence)");
  {
    ok(
      !isSecondHalfByEvidence({
        minuteLabel: "45+2",
        clockPeriod: 1,
        clockSeconds: 2732,
      }),
      "« 45+2 » + chrono ≥ 45:00 → PAS la 2e période",
    );
    ok(
      !isSecondHalfByEvidence({
        minuteLabel: "",
        prevMinute: "45+2",
        clockSeconds: 2760,
      }),
      "libellé précédent « 45+2 » (sans période) → PAS la 2e période",
    );
    ok(
      !isSecondHalfByEvidence({ minuteLabel: "", clockPeriod: 1, clockSeconds: 2800 }),
      "période explicite 1 + chrono > 45:00 → PAS la 2e période",
    );
    ok(
      isSecondHalfByEvidence({ minuteLabel: "", clockPeriod: 2, clockSeconds: 2800 }),
      "période explicite 2 → 2e période",
    );
    ok(
      isSecondHalfByEvidence({ minuteLabel: "46'", clockSeconds: 2760 }),
      "« 46' » sans stats → 2e période",
    );
    ok(
      isSecondHalfByEvidence({ minuteLabel: "", prevMinute: "MT" }),
      "arrêt « MT » déjà passé → 2e période",
    );
    ok(
      !isSecondHalfByEvidence({ minuteLabel: "", clockSeconds: 1200 }),
      "début de match sans indice → pas la 2e période",
    );
  }

  console.log("6. normalizeDisplayMinute : réécriture documentée");
  {
    ok(
      normalizeDisplayMinute("45+2", "", 2732, false) === "45+2’",
      "isSecondHalf=false → « 45+2’ »",
    );
    ok(
      normalizeDisplayMinute("45+2", "", 2732, true) === "90+2’",
      "isSecondHalf=true réécrit en « 90+2’ » (la preuve doit donc rester false)",
    );
  }

  console.log("7. Classification des marchés de période (serveur)");
  {
    const defs = halfPeriodMarkets();
    ok(defs.length > 0, `${defs.length} définitions de période générées`);
    const h2 = defs.filter((d) => d.key.startsWith("h2_"));
    const ht = defs.filter((d) => d.key.startsWith("ht_"));
    ok(
      h2.length > 0 && h2.every((d) => d.category !== "halftime"),
      `aucune clé h2_* classée « halftime » (${h2.length} defs)`,
    );
    ok(
      ht.length > 0 && ht.every((d) => d.category !== "secondhalf"),
      `aucune clé ht_* classée « secondhalf » (${ht.length} defs)`,
    );
    // Les familles strictement period-appartinent à leur onglet.
    for (const fam of ["double_chance", "btts", "exact_goals", "odd_even"]) {
      const h2d = defs.find((d) => d.key === `h2_${fam}`);
      const htd = defs.find((d) => d.key === `ht_${fam}`);
      ok(
        h2d?.category === "secondhalf" && htd?.category === "halftime",
        `${fam} : ht → halftime, h2 → secondhalf (obtenu ${htd?.category}/${h2d?.category})`,
      );
    }
  }

  console.log("8. inferCategory (web) : la clé h2_* prime sur la catégorie mémorisée");
  {
    ok(
      inferCategory(asGroup("h2_double_chance", "halftime")) === "secondhalf",
      "grille mémorisée h2_double_chance/halftime → secondhalf",
    );
    ok(
      inferCategory(asGroup("h2_result", "secondhalf")) === "secondhalf",
      "h2_result/secondhalf → secondhalf",
    );
    ok(
      inferCategory(asGroup("ht_double_chance", "halftime")) === "halftime",
      "ht_double_chance/halftime → halftime",
    );
    ok(
      inferCategory(asGroup("result", "main")) === "main",
      "result/main → main",
    );
    ok(
      inferCategory(asGroup("total_ou", undefined as unknown as string)) === "main",
      "total_ou sans catégorie → famille principale",
    );
  }

  console.log("");
  console.log(`RÉSULTAT : ${passed}/${passed + failed} vérifications`);
  if (failed > 0) process.exitCode = 1;
}

void main();
