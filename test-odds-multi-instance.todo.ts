// Regression specifications: the API currently only orders payloads by serialization time.
// Run with: npx tsx --test test-odds-multi-instance.todo.ts
// TODO remains intentional until the server supplies a trustworthy source version.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SelectionOddsStore as WebStore, selectionId as webId } from "./src/lib/selection-odds-store";
import { SelectionOddsStore as MobileStore, selectionId as mobileId } from "./mobile/src/lib/selection-odds-store";
import type { ClientMatch } from "./src/lib/api";

for (const [name, Store, id] of [["web", WebStore, webId], ["mobile", MobileStore, mobileId]] as const) {
  test(`${name}: une instance retardée ne doit pas remplacer une cote plus récente`, { todo: "nécessite une version de cote issue de la source partagée" }, () => {
    const store = new Store();
    const match = (odds: number, quoteVersion: string) => ({
      id: 336, status: "live", quoteVersion,
      oddsHome: odds, oddsDraw: 1.49, oddsAway: 4.51,
      markets: [{ key: "result", outcomes: [{ key: "home", odds }] }],
    }) as unknown as ClientMatch;
    // Une instance A sert une cote source plus récente ; B sérialise plus tard
    // mais utilise un snapshot source plus ancien de son cache local.
    store.ingest([match(3.86, "2026-12-13T21:20:40Z")], "2026-12-13T21:20:43.546Z");
    store.ingest([match(4.68, "2026-12-13T21:20:25Z")], "2026-12-13T21:20:44.361Z");
    assert.equal(store.get(id(336, "result", "home")), 3.86);
  });
}
