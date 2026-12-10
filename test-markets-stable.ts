/**
 * Stabilité des marchés de la page match : un marché sans cote jouable n'est
 * retiré qu'après un grace period (pas de clignotement), et la page ne devient
 * jamais vide pendant un match en cours (« Aucun marché ouvert »).
 *
 * Exécution : PARTYKIT_HOST=x PARTYKIT_SECRET=x npx -y tsx test-markets-stable.ts
 */
import {
  filterStableMarkets,
  hasPlayableOutcome,
  UNPLAYABLE_HIDE_MS,
} from "./src/components/match-market-rows";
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

function g(key: string, odds: Array<number | null>): MarketGroup {
  return {
    key,
    label: key,
    short: key,
    outcomes: odds.map((o, i) => ({ key: `${key}_${i}`, label: "o", short: "o", odds: o })),
  } as unknown as MarketGroup;
}

function main(): void {
  console.log("1. hasPlayableOutcome / isPlayableOdds");
  ok(hasPlayableOutcome(g("a", [null, null])) === false, "toutes cotes nulles → injouable");
  ok(hasPlayableOutcome(g("a", [null, 1.5])) === true, "au moins une cote valide → jouable");
  ok(hasPlayableOutcome(g("a", [1.0, null])) === false, "cote ≤ 1,00 → injouable");

  console.log("2. Grace period : pas de disparition sèche");
  const map = new Map<string, number>();
  const playable = g("result", [2.1]);
  const dead = g("total_ou", [null, null]);
  const base = [playable, dead];
  const opts = { locked: false, keepAllWhenEmpty: true, nowMs: 1_000_000, unplayableSince: map, keyPrefix: "9:" };

  let out = filterStableMarkets(base, opts);
  ok(out.length === 2, "injouable récent conservé (grace period)");
  ok(map.has("9:total_ou"), "horodatage d'injouabilité enregistré");

  out = filterStableMarkets(base, { ...opts, nowMs: 1_000_000 + UNPLAYABLE_HIDE_MS - 1 });
  ok(out.length === 2, "toujours visible juste avant le délai");

  out = filterStableMarkets(base, { ...opts, nowMs: 1_000_000 + UNPLAYABLE_HIDE_MS });
  ok(out.length === 1 && out[0].key === "result", "retiré seulement après le délai complet");

  console.log("3. Réapparition : le marché revient dès une cote jouable");
  out = filterStableMarkets([playable, g("total_ou", [1.8])], { ...opts, nowMs: 1_000_000 + 90_000 });
  ok(out.length === 2, "réaffiché dès que la cote revient");
  ok(!map.has("9:total_ou"), "minuteur réinitialisé");

  console.log("4. En direct : la page ne devient jamais vide");
  const allDead = [g("result", [null]), g("total_ou", [null])];
  out = filterStableMarkets(allDead, { ...opts, nowMs: 1_000_000 + 600_000 });
  ok(out.length === 2, "tous injouables depuis > 10 min → liste complète conservée (live)");
  out = filterStableMarkets(allDead, {
    ...opts,
    keepAllWhenEmpty: false,
    nowMs: 1_000_000 + 600_000 + UNPLAYABLE_HIDE_MS,
  });
  ok(out.length === 0, "hors direct : les marchés morts finissent retirés");

  console.log("5. Pause / terminé : liste entière + minuteur nettoyé");
  map.set("9:result", 5);
  out = filterStableMarkets(base, { ...opts, locked: true });
  ok(out.length === 2 && map.size === 0, "locked → tout conservé, minuteur purgé");

  console.log("6. Propreté : les clés d'un match quitté sont purgées");
  map.set("9:total_ou", 1_000_000);
  filterStableMarkets([playable], { ...opts, nowMs: 1_000_000 });
  ok(!map.has("9:total_ou"), "marché absent de la liste → horodatage purgé");

  console.log("");
  console.log(`RÉSULTAT : ${passed}/${passed + failed} vérifications`);
  if (failed > 0) process.exitCode = 1;
}

void main();
