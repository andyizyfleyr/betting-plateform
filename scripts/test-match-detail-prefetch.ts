import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { api, type ClientMatch } from "../src/lib/api";
import { fetchMatchDetail, prefetchMatchDetail } from "../src/lib/match-detail-prefetch";
import { pulseQueryKeys } from "../src/lib/query-client";

const original = api.matchById;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const match = (id: number, suspended = false): ClientMatch => ({
  id, status: "live", suspended,
  markets: [{ key: "result", outcomes: [] }, { key: "total_ou", outcomes: [] }],
} as unknown as ClientMatch);

async function run() {
  let count = 0;
  let resolve!: (value: { match: ClientMatch; serverTime: string }) => void;
  api.matchById = async () => {
    count++;
    return new Promise((done) => { resolve = done; });
  };
  prefetchMatchDetail(client, 0);
  prefetchMatchDetail(client, 12);
  prefetchMatchDetail(client, 12);
  const screen = client.fetchQuery({
    queryKey: pulseQueryKeys.matchDetail(12),
    queryFn: () => fetchMatchDetail(client, 12),
    retry: false,
  });
  assert.equal(count, 1, "l’appui et la fiche partagent la même requête");
  resolve({ match: match(12), serverTime: "2026-01-01T12:00:00Z" });
  assert.equal((await screen).match.markets.length, 2);
  prefetchMatchDetail(client, 12);
  assert.equal(count, 1, "une fiche complète fraîche n’est pas rechargée");

  // Une fiche légère déjà en cache doit tout de même déclencher le détail.
  client.setQueryData(pulseQueryKeys.matchDetail(13), {
    match: { ...match(13), markets: [match(13).markets[0]] },
    serverTime: "2026-01-01T12:00:00Z",
  });
  prefetchMatchDetail(client, 13);
  assert.equal(count, 2);
  // Une mise à jour plus récente arrivée pendant l’appel ne doit pas régresser.
  client.setQueryData(pulseQueryKeys.matchDetail(13), {
    match: match(13, true), serverTime: "2026-01-01T12:00:10Z",
  });
  const pending = client.fetchQuery({
    queryKey: pulseQueryKeys.matchDetail(13),
    queryFn: () => fetchMatchDetail(client, 13), retry: false,
  });
  resolve({ match: match(13), serverTime: "2026-01-01T12:00:01Z" });
  assert.equal((await pending).match.suspended, true, "la suspension récente est conservée");

  api.matchById = async () => { count++; throw new Error("réseau indisponible"); };
  prefetchMatchDetail(client, 14);
  await client.getQueryCache().find({ queryKey: pulseQueryKeys.matchDetail(14) })?.promise?.catch(() => undefined);
  assert.equal(client.getQueryState(pulseQueryKeys.matchDetail(14))?.status, "error");
  api.matchById = async () => ({ match: match(14), serverTime: "2026-01-01T12:00:10Z" });
  const retried = await client.fetchQuery({ queryKey: pulseQueryKeys.matchDetail(14), queryFn: () => fetchMatchDetail(client, 14), retry: false });
  assert.equal(retried.match.id, 14, "réessai possible après échec");
  console.log("OK: préchargement ciblé, déduplication, fraîcheur et réessai");
}

run().finally(() => { api.matchById = original; client.clear(); }).catch((error) => { console.error(error); process.exitCode = 1; });
