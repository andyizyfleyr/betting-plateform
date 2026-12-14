const assert = require('node:assert/strict');
const { nextVirtualStart, virtualPairKey, sharesVirtualTeam, VIRTUAL_REMATCH_GAP_MS, VIRTUAL_KICKOFF_GAP_MS } = require('../src/lib/virtual-fixtures.ts');
const { VIRTUAL_MATCH_DURATION_MS, VIRTUAL_MATCHES_PER_DAY, VIRTUAL_SLOT_MS, virtualSlotStart, isVirtualSlotStart } = require('../src/lib/virtual-match.ts');
const m = 60_000, d = VIRTUAL_MATCH_DURATION_MS;
const a = {home:'Paris SG',away:'Marseille',start:0,end:d};
assert.equal(virtualPairKey(a.home,a.away),virtualPairKey('marseille','PARIS SG'));
assert(sharesVirtualTeam(a,{home:'Paris SG',away:'Lyon'}));
assert.equal(nextVirtualStart({home:'Marseille',away:'Paris SG'},d,d,[a]),d+VIRTUAL_REMATCH_GAP_MS);
assert.equal(nextVirtualStart({home:'Paris SG',away:'Lyon'},1*m,d,[a]),d);
assert.equal(nextVirtualStart({home:'Lille',away:'Lyon'},1*m,d,[a]),1*m);
assert.equal(VIRTUAL_MATCH_DURATION_MS, 300_000);
assert.equal(VIRTUAL_MATCHES_PER_DAY, 100);
assert.equal(VIRTUAL_SLOT_MS, 864_000);
assert.equal(VIRTUAL_SLOT_MS * VIRTUAL_MATCHES_PER_DAY, 86_400_000);
for (let day = 0; day < 3; day++) {
  const midnight = day * 86_400_000;
  for (let i = 0; i < VIRTUAL_MATCHES_PER_DAY; i++) {
    const start = virtualSlotStart((midnight + i * VIRTUAL_SLOT_MS) / VIRTUAL_SLOT_MS);
    assert.equal(start, midnight + i * VIRTUAL_SLOT_MS);
    assert(isVirtualSlotStart(start));
  }
}
const windows=[];
for (let i=0;i<250;i++) {
 const candidate = {home:`Club ${i%21}`, away:`Club ${(i*7+3)%21}`};
 if(candidate.home===candidate.away) continue;
 const start=nextVirtualStart(candidate,i*150_000,d,windows);
 for(const old of windows) {
   if(sharesVirtualTeam(candidate,old)) assert(start>=old.end || start+d<=old.start);
   if(virtualPairKey(candidate.home,candidate.away)===virtualPairKey(old.home,old.away)) assert(start>=old.end+VIRTUAL_REMATCH_GAP_MS || start+d+VIRTUAL_REMATCH_GAP_MS<=old.start);
 }
 windows.push({...candidate,start,end:start+d});
}
console.log('Affiches virtuelles : conflits de clubs et délai de sept jours, 250 créneaux OK');

assert.equal(virtualPairKey('PSG', 'Marseille'), virtualPairKey('Paris SG', 'OM'));
const { virtualClubNames } = require('../src/lib/team-logos.ts');
const { buildVirtualFixturePool, coprimeStride, planVirtualQueue } = require('../src/lib/virtual-fixtures.ts');
const pool = buildVirtualFixturePool([], virtualClubNames());
assert(pool.length > 10000);
for (const n of [7, 36, 197, pool.length]) {
  const step = coprimeStride(n, 12345678); const indices = new Set();
  for (let i=0; i<n; i++) indices.add((i*step)%n);
  assert.equal(indices.size,n);
}
// Simulation de huit journées UTC avec exactement 100 départs par journée.
const recent = new Map(); const live = [];
let rand = 123456;
for (let i=0; i<8*VIRTUAL_MATCHES_PER_DAY; i++) {
  const now = i * VIRTUAL_KICKOFF_GAP_MS;
  while (live.length && live[0].end <= now) live.shift();
  rand = (Math.imul(rand,1664525)+1013904223) >>> 0;
  const offset=rand % pool.length; const step=coprimeStride(pool.length,rand >>> 4);
  let chosen;
  for(let j=0;j<pool.length;j++) {
    const f=pool[(offset+j*step)%pool.length];
    if(live.some(x => sharesVirtualTeam(f,x))) continue;
    const last=recent.get(virtualPairKey(f.home,f.away));
    if(last !== undefined && now < last+VIRTUAL_REMATCH_GAP_MS) continue;
    chosen=f; break;
  }
  assert(chosen, `Catalogue épuisé après ${i} matchs`);
  const key=virtualPairKey(chosen.home,chosen.away);
  recent.set(key,now+VIRTUAL_MATCH_DURATION_MS); live.push({...chosen,end:now+VIRTUAL_MATCH_DURATION_MS});
}
console.log(`Catalogue : ${virtualClubNames().length} clubs, ${pool.length} affiches, huit journées de 100 matchs simulées OK`);

// Le planificateur respecte l'intervalle même si la première affiche est bloquée 7 jours.
const q = [{home:'A',away:'B'}, {home:'C',away:'D'}, {home:'E',away:'F'}];
const planned = planVirtualQueue(q, 1000000, x => x, () => VIRTUAL_MATCH_DURATION_MS,
  [{home:'B',away:'A',start:0,end:VIRTUAL_MATCH_DURATION_MS}]);
assert.equal(planned[0].item.home, 'C');
assert.equal(planned[1].start - planned[0].start, VIRTUAL_KICKOFF_GAP_MS);
assert(planned[2].start >= VIRTUAL_MATCH_DURATION_MS + VIRTUAL_REMATCH_GAP_MS);
assert(planned[2].start - planned[1].start >= VIRTUAL_KICKOFF_GAP_MS);
console.log('Planification : départs espacés de 14 min 24 s, revanche reportée OK');
