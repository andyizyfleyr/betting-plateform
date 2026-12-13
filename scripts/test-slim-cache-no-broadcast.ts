import assert from "node:assert/strict";
import { setMatchesSlimPayloadCache, getMatchesSlimPayloadCache } from "../src/lib/response-cache";

async function main() {
  const oldHost = process.env.PARTYKIT_HOST;
  const originalFetch = globalThis.fetch;
  let calls = 0;
  process.env.PARTYKIT_HOST = "localhost:1999";
  globalThis.fetch = (async () => {
    calls++;
    return new Response("ok");
  }) as typeof fetch;
  try {
    const snapshot = { matches: [{ id: 1, oddsHome: 2 }], serverTime: "2026-12-13T21:20:43.546Z" };
    const cached = setMatchesSlimPayloadCache(snapshot);
    assert.deepEqual(JSON.parse(cached.json), snapshot);
    assert.equal(getMatchesSlimPayloadCache()?.etag, cached.etag);
    setMatchesSlimPayloadCache({ ...snapshot, serverTime: "2026-12-13T21:20:44.361Z" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(calls, 0, "une reconstruction HTTP ne doit pas diffuser de snapshot WebSocket");
    console.log("Cache slim : mise en cache sans diffusion concurrente réussie");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldHost === undefined) delete process.env.PARTYKIT_HOST;
    else process.env.PARTYKIT_HOST = oldHost;
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
