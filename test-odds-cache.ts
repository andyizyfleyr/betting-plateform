import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { shareNewestMatchPayload as webSharing } from "./src/lib/stable-match-cache";
import { shareNewestMatchPayload as mobileSharing } from "./mobile/src/lib/stable-match-cache";
import { mergeSingleSlimIntoFullMatch } from "./src/lib/query-client";
import type { ClientMatch } from "./src/lib/api";

const t1 = "2026-01-01T00:00:01Z";
const t2 = "2026-01-01T00:00:02Z";
const result = { key: "result", label: "Result", short: "1X2", outcomes: [
  { key: "home", label: "Home", short: "1", odds: 1.75 },
  { key: "draw", label: "Draw", short: "X", odds: 3.1 },
  { key: "away", label: "Away", short: "2", odds: 4 },
] };
const total = { key: "total", label: "Total", short: "Total", outcomes: [
  { key: "over", label: "Over", short: "+", odds: 1.9 },
] };
const match = { id: 42, status: "live", oddsHome: 1.75, oddsDraw: 3.1,
  oddsAway: 4, marketCount: 2, markets: [result, total] } as ClientMatch;

for (const [name, sharing] of [["web", webSharing], ["mobile", mobileSharing]] as const) {
  const client = new QueryClient();
  client.setQueryDefaults(["matches", "full"], { structuralSharing: sharing });
  const key = ["matches", "full"];
  const initial = { serverTime: t1, matches: [match] };
  client.setQueryData(key, initial);
  const before = client.getQueryData<typeof initial>(key)!;
  // Nouveau snapshot à prix inchangés : seule l'enveloppe temporelle change.
  client.setQueryData(key, JSON.parse(JSON.stringify({ ...initial, serverTime: t2 })));
  const same = client.getQueryData<typeof initial>(key)!;
  assert.equal(same.matches, before.matches, `${name}: références inchangées`);
  assert.equal(same.matches[0].markets[0].outcomes[0], before.matches[0].markets[0].outcomes[0]);
  // Une réponse lente ne peut pas revenir à une génération antérieure.
  client.setQueryData(key, { ...initial, matches: [{ ...match, oddsHome: 9 }] });
  assert.equal(client.getQueryData(key), same, `${name}: réponse périmée ignorée à l'écriture`);
  client.setQueryData(key, { matches: [{ ...match, oddsHome: 8 }] });
  assert.equal(client.getQueryData(key), same, `${name}: réponse non datée ignorée à l'écriture`);
  // Réutiliser la clé lors d'une navigation ne réinitialise pas la donnée.
  assert.equal(client.getQueryData<typeof initial>([...key])?.matches[0].oddsHome, 1.75);
  client.clear();
}

const noChange = mergeSingleSlimIntoFullMatch(match, {
  ...match, markets: [JSON.parse(JSON.stringify(result))],
});
assert.equal(noChange.markets[0], result, "marché résultat inchangé réutilisé");
assert.equal(noChange.markets[1], total, "marché secondaire intact");
const modifiedResult = JSON.parse(JSON.stringify(result));
modifiedResult.outcomes[0].odds = 1.76;
const changed = mergeSingleSlimIntoFullMatch(match, {
  ...match, oddsHome: 1.76, markets: [modifiedResult],
});
assert.equal(changed.markets[0].outcomes[0].odds, 1.76);
assert.equal(changed.markets[0].outcomes[1], result.outcomes[1], "issue non modifiée réutilisée");
assert.equal(changed.markets[1], total, "autres marchés intacts");
console.log("Tests du cache de cotes web/mobile réussis");

import { reconcileDetailFeed as webDetail, reconcileFeedDetails as webFeed } from "./src/lib/match-cache-sync";
import { reconcileDetailFeed as mobileDetail, reconcileFeedDetails as mobileFeed } from "./mobile/src/lib/match-cache-sync";
for (const [name, syncFeed, syncDetail] of [
  ["web", webFeed, webDetail], ["mobile", mobileFeed, mobileDetail],
] as const) {
  const client = new QueryClient();
  const feedKey = ["matches", "feed"];
  const detailKey = (id: number) => ["matches", "detail", id];
  const updated = { ...match, oddsHome: 1.76, markets: [{ ...result, outcomes: [
    { ...result.outcomes[0], odds: 1.76 }, ...result.outcomes.slice(1),
  ] }, total] };
  client.setQueryData(feedKey, { matches: [match], serverTime: t1 });
  client.setQueryData(detailKey(42), { match: updated, serverTime: t2 });
  const oldFeed = { matches: [match], serverTime: t1 };
  const reconciledFeed = syncFeed(client, detailKey, oldFeed, mergeSingleSlimIntoFullMatch);
  assert.equal(reconciledFeed.matches[0].oddsHome, 1.76, `${name}: détail plus récent gagne sur la liste`);
  syncDetail(client, feedKey, { match: updated, serverTime: t2 }, mergeSingleSlimIntoFullMatch);
  const afterDetail = client.getQueryData<{ matches: ClientMatch[]; serverTime: string }>(feedKey)!;
  assert.equal(afterDetail.matches[0].oddsHome, 1.76, `${name}: détail publié dans la liste`);
  assert.equal(afterDetail.serverTime, t1, `${name}: pas de fausse date pour les autres matchs`);
  const missingTime = syncFeed(client, detailKey, { matches: [match] }, mergeSingleSlimIntoFullMatch);
  assert.equal(missingTime.matches[0], match, `${name}: version inconnue non comparée`);
  client.clear();
}
console.log("Tests de synchronisation liste/détail réussis");

import { rememberSingleMatch, getCachedClientMatch } from "./src/lib/client-entity-cache";
rememberSingleMatch(match, t2);
rememberSingleMatch({ ...match, oddsHome: 9 }, t1);
rememberSingleMatch({ ...match, oddsHome: 10 });
assert.equal(getCachedClientMatch(42)?.oddsHome, 1.75, "le cache de navigation ne régresse pas");
console.log("Test de fraîcheur du cache de navigation réussi");

import { SelectionOddsStore as WebOddsStore, selectionId as webId } from "./src/lib/selection-odds-store";
import { SelectionOddsStore as MobileOddsStore, selectionId as mobileId } from "./mobile/src/lib/selection-odds-store";
for (const [name, Store, makeId] of [["web", WebOddsStore, webId], ["mobile", MobileOddsStore, mobileId]] as const) {
  const store = new Store();
  const home = makeId(42, "result", "home");
  const draw = makeId(42, "1x2", "draw");
  const secondary = makeId(42, "total", "over");
  store.ingest([match], t1);
  assert.equal(store.get(home), 1.75);
  assert.equal(store.get(draw), 3.1);
  assert.equal(store.get(secondary), 1.9);
  let homeChanges = 0, drawChanges = 0, secondaryChanges = 0;
  const unsubscribe = store.subscribe(home, () => homeChanges++);
  store.subscribe(draw, () => drawChanges++);
  store.subscribe(secondary, () => secondaryChanges++);
  store.ingest([JSON.parse(JSON.stringify(match))], t2);
  assert.equal(homeChanges, 0, `${name}: snapshot identique ne notifie pas`);
  const t3 = "2026-01-01T00:00:03Z";
  const newResult = { ...result, outcomes: result.outcomes.map(o => o.key === "home" ? { ...o, odds: 1.76 } : o) };
  store.ingest([{ ...match, oddsHome: 1.76, markets: [newResult] }], t3);
  assert.equal(store.get(home), 1.76);
  assert.deepEqual([homeChanges, drawChanges, secondaryChanges], [1, 0, 0], `${name}: seule la sélection modifiée est notifiée`);
  store.ingest([match], t1);
  assert.equal(store.get(home), 1.76, `${name}: réponse ancienne ignorée`);
  store.ingest([{ ...match, oddsHome: 9, markets: [] }], "2026-01-01T00:00:04Z");
  assert.equal(store.get(home), 1.76, `${name}: aucun prix inventé quand le marché live est absent`);
  store.ingest([{ ...match, oddsHome: NaN, markets: [{ ...result, outcomes: [{ ...result.outcomes[0], odds: NaN }] }] }], "2026-01-01T00:00:05Z");
  assert.equal(store.get(home), 1.76, `${name}: cote invalide ignorée`);
  unsubscribe();
  assert.equal(store.get(home), 1.76, `${name}: la navigation ne vide pas la cote`);
}
console.log("Tests du store de sélections web/mobile réussis");
