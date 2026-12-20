const assert = require('node:assert/strict');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');
const { getTableColumns } = require('drizzle-orm');
const { matches, adminSettings, bets, comboBets } = require('../src/db/schema.ts');
const { virtualScenarioForecast, virtualScenarioForMatch, kickOffVirtualMatch, stepVirtualMatchInMemory, forcedVirtualScenario, virtualScenarioToScriptedEvents } = require('../src/db/virtual-sim.ts');
const originalLoad = Module._load;
(async () => {
  const pg = new PGlite();
  const create = (name, table) => `CREATE TABLE "${name}" (${Object.values(getTableColumns(table)).map(c => `"${c.name}" ${c.getSQLType()}`).join(',')})`;
  await pg.exec(create('matches', matches));
  await pg.exec(create('admin_settings', adminSettings));
  await pg.exec(create('bets', bets));
  await pg.exec(create('combo_bets', comboBets));
  await pg.exec('CREATE UNIQUE INDEX admin_settings_key ON admin_settings(setting_key)');
  const db = drizzle(pg);
  let invalidated = 0, settled = 0, recorded = 0;
  let cacheRows = [];
  Module._load = function(name) {
    if (name === '@/db') return { db };
    if (name === '@/db/seed') return { ensureSeeded:async()=>{} };
    if (name === '@/lib/active-state-cache') return { invalidateAllActiveCaches(){invalidated++}, ensureMatchStoreHydrated:async()=>{}, getCachedActiveVirtualMatches(){return cacheRows}, getCachedMatchById(){return null}, upsertCachedMatches(){}, removeCachedMatch(){} };
    if (name === '@/lib/ml-engine') return { ensureMlLoaded:async()=>{}, recordMatchesFinishedBatchMl:async()=>{recorded++} };
    if (name === '@/lib/settle') return { settleMatchesBetsBatch:async()=>{settled++} };
    return originalLoad.apply(this,arguments);
  };
  const { pickMonotonicVirtualOpenRow } = require('../src/lib/active-state-cache.ts');
  const dbVersion = { status:'live', scenarioNonce:8, homeScore:0, awayScore:0, startsAt:new Date(), events:[] };
  const staleRam = { ...dbVersion, scenarioNonce:7, homeScore:2, minute:'4:59' };
  assert.equal(pickMonotonicVirtualOpenRow(dbVersion,staleRam),dbVersion, 'old RAM must not override a newer scenario');
  const { claimVirtualKickoff } = require('../src/db/virtual-kickoff.ts');
  const { setScenarioMode, lockMatchScenario, unlockMatchScenario, rerollMatchScenario, forceMatchFinalScore, flushMatchUpdatesBatch, ensureActiveSchedule, ensureVirtualForecastPlans } = require('../src/db/engine.ts');
  const now = Date.now();
  async function insert(id, start, script, locked, nonce=0) {
    await pg.query(`INSERT INTO matches (id,source,status,home_team,away_team,starts_at,virtual_duration_seconds,scenario_locked,scenario_nonce,scripted_events,odds_home,odds_draw,odds_away,home_form,away_form,red_home,red_away,events,tick_history) VALUES ($1,'virtual','upcoming','A','B',$2,300,$3,$4,$5::jsonb,2,3,2,1,1,0,0,'[]','[]')`, [id,new Date(start),locked,nonce,script===null?null:JSON.stringify(script)]);
    return (await db.select().from(matches)).find(m=>m.id===id);
  }
  // Admin changes a fixture after the tick has read it: claim must use the row read under lock.
  const stale = await insert(1,now-1000,null,false);
  const fixed = [ {type:'goal',team:'home',minute:10}, {type:'red_card',team:'away',minute:33}, {type:'goal',team:'away',minute:48}, {type:'goal',team:'home',minute:80} ];
  await pg.query('UPDATE matches SET scenario_locked=true,scenario_nonce=7,scripted_events=$1::jsonb WHERE id=1',[JSON.stringify(fixed)]);
  const before = (await db.select().from(matches)).find(m=>m.id===1);
  const forecast = virtualScenarioForecast(before);
  assert.deepEqual([forecast.finalHomeScore,forecast.finalAwayScore,forecast.htHomeScore,forecast.htAwayScore],[2,1,1,0]);
  const claimed = await claimVirtualKickoff(stale,now);
  assert(claimed); assert.equal(claimed.scenarioNonce,7);
  const started = kickOffVirtualMatch(claimed,virtualScenarioForMatch(claimed));
  const finished = stepVirtualMatchInMemory(started,now+300_000).row;
  assert.deepEqual([finished.homeScore,finished.awayScore],[forecast.finalHomeScore,forecast.finalAwayScore]);
  assert.equal(finished.events.length,4, 'legacy red cards are preserved');
  assert.equal(finished.redAway,1); assert.equal(finished.events.filter(e=>e.type==='goal').length,3);
  assert.equal((await pg.query('SELECT scripted_events FROM matches WHERE id=1')).rows[0].scripted_events.length,4);
  // Old live code counted an unversioned red card as a goal. Migration must not rewind it.
  const oldLive = {...started, startsAt:new Date(now-200_000), homeScore:1, awayScore:1, events:[{type:'goal',team:'away',minute:33}], scriptedEvents:fixed};
  const migrated = stepVirtualMatchInMemory(oldLive,now).row;
  assert(migrated.awayScore >= oldLive.awayScore);
  // A stale tick cannot overwrite a newer admin plan, finish the match or settle bets.
  const live = (await db.select().from(matches)).find(m=>m.id===1);
  const staleFinished = {...stepVirtualMatchInMemory(live,now+300_000).row, scenarioNonce:6};
  await flushMatchUpdatesBatch([staleFinished],[staleFinished],now+300_000);
  assert.equal((await pg.query('SELECT status FROM matches WHERE id=1')).rows[0].status,'live');
  assert.equal(settled,0); assert.equal(recorded,0); assert(invalidated>0);
  // Even a tick of the same scenario cannot erase a goal already persisted by another instance.
  await pg.exec("UPDATE matches SET home_score=1, events='[{\"type\":\"goal\",\"team\":\"home\",\"minute\":10}]'::jsonb WHERE id=1");
  const oldTick = {...live, homeScore:0, awayScore:0, redHome:0, redAway:0, events:[]};
  await flushMatchUpdatesBatch([oldTick],[],now);
  assert.equal((await pg.query('SELECT home_score FROM matches WHERE id=1')).rows[0].home_score,1);
  // A 0–0 lock is a real plan, not an invitation to draw a new one.
  await pg.exec('DELETE FROM matches');
  const zero = await insert(2,now-1000,[],true);
  const zeroClaim = await claimVirtualKickoff(zero,now);
  assert(zeroClaim); assert.deepEqual(zeroClaim.scriptedEvents,[]);
  assert.deepEqual([virtualScenarioForecast(zeroClaim).finalHomeScore,virtualScenarioForecast(zeroClaim).finalAwayScore],[0,0]);
  // Dynamic pre-match preview is the same deterministic plan that kickoff installs.
  await pg.exec('DELETE FROM matches');
  const dynamic = await insert(3,now-1000,null,false,3);
  const oldSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'preview-instance-only';
  const [previewRow] = await ensureVirtualForecastPlans([dynamic]);
  const dynForecast=virtualScenarioForecast(previewRow);
  assert(Array.isArray(previewRow.scriptedEvents));
  process.env.SESSION_SECRET = 'different-kickoff-instance';
  const dynClaim=await claimVirtualKickoff(dynamic,now);
  assert(dynClaim);
  assert.deepEqual(virtualScenarioForecast(dynClaim).events,dynForecast.events);
  if (oldSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = oldSecret;
  // Forcing a live score preserves already revealed goals and cannot reduce them.
  const livePast = {...dynamic,status:'live',startsAt:new Date(now-100_000),homeScore:1,awayScore:0,scriptedEvents:[{type:'goal',team:'home',minute:6,atSecond:20},{type:'goal',team:'away',minute:60,atSecond:200}]};
  assert.equal(forcedVirtualScenario(livePast,0,1,now,5),null);
  const imposed = forcedVirtualScenario(livePast,2,1,now,5);
  assert(imposed); assert.equal(imposed[0].atSecond,20); assert(imposed.slice(1).every(e=>e.atSecond>100));
  const withCard = {...livePast,scriptedEvents:[...livePast.scriptedEvents,{type:'red_card',team:'away',minute:75,atSecond:250,planVersion:2}]};
  const forcedWithCard = forcedVirtualScenario(withCard,2,1,now,5);
  assert(forcedWithCard.some(e=>e.type==='red_card' && e.atSecond===250));
  const imposedRow={...livePast,scriptedEvents:virtualScenarioToScriptedEvents(imposed,300),scenarioLocked:true};
  assert.deepEqual([virtualScenarioForecast(imposedRow).finalHomeScore,virtualScenarioForecast(imposedRow).finalAwayScore],[2,1]);
  // Real admin operations retain the current live plan on unlock and reject score rewinds.
  await pg.exec('DELETE FROM matches');
  await insert(4,now-100_000,livePast.scriptedEvents,true,4);
  await pg.exec("UPDATE matches SET status='live', home_score=1, away_score=0 WHERE id=4");
  await unlockMatchScenario(4);
  let row=(await db.select().from(matches)).find(m=>m.id===4);
  assert.equal(row.scenarioLocked,false); assert.equal(row.scriptedEvents.length,2);
  const lock=await lockMatchScenario(4); assert(lock); assert.equal(lock.finalHomeScore,1); assert.equal(lock.finalAwayScore,1);
  const impossible=await forceMatchFinalScore(4,0,1); assert.equal(impossible,null);
  const forced=await forceMatchFinalScore(4,2,1); assert(forced); assert.equal(forced.finalHomeScore,2); assert.equal(forced.finalAwayScore,1);
  const rerolled=await rerollMatchScenario(4); assert(rerolled);
  row=(await db.select().from(matches)).find(m=>m.id===4);
  const after=stepVirtualMatchInMemory(row,now+300_000).row;
  assert.deepEqual([after.homeScore,after.awayScore],[rerolled.finalHomeScore,rerolled.finalAwayScore]);
  assert(after.homeScore>=1);
  // Mode 2 locks each already queued fixture using exactly its advertised score.
  await pg.exec('DELETE FROM matches');
  const queued=await insert(5,now+60_000,null,false);
  const queuedBefore=virtualScenarioForecast(queued);
  await setScenarioMode('locked');
  row=(await db.select().from(matches)).find(m=>m.id===5);
  assert.equal(row.scenarioLocked,true); assert(Array.isArray(row.scriptedEvents));
  assert.deepEqual([virtualScenarioForecast(row).finalHomeScore,virtualScenarioForecast(row).finalAwayScore],[queuedBefore.finalHomeScore,queuedBefore.finalAwayScore]);
  // Newly scheduled rows in mode 2 have their immutable plans persisted at creation.
  await pg.exec('DELETE FROM matches'); cacheRows = [];
  const scheduled = await ensureActiveSchedule(now);
  assert(scheduled.length > 0);
  for (const m of scheduled) { assert.equal(m.scenarioLocked,true); assert(Array.isArray(m.scriptedEvents)); }
  // A locked off-grid match is rescheduled without changing its teams or plan.
  await pg.exec('DELETE FROM matches');
  const offgrid = await insert(99, now - 600_000, [{type:'goal',team:'away',minute:66}], true, 8);
  cacheRows = [offgrid];
  const movedRows = await ensureActiveSchedule(now);
  const moved = movedRows.find(m => m.id === 99);
  assert(moved); assert.equal(moved.awayTeam,'B'); assert.equal(moved.scenarioLocked,true);
  assert.deepEqual(moved.scriptedEvents,offgrid.scriptedEvents); assert(moved.startsAt.getTime() > offgrid.startsAt.getTime());
  // A historical 60-second locked row remains aligned after being moved once.
  await pg.exec('DELETE FROM matches');
  await insert(100, now - 600_000, [{type:'goal',team:'home',minute:60}], true, 3);
  await pg.exec('UPDATE matches SET virtual_duration_seconds=60 WHERE id=100');
  cacheRows = await db.select().from(matches);
  const firstGrid = await ensureActiveSchedule(now);
  const historical = firstGrid.find(m=>m.id===100); assert(historical);
  assert.equal(historical.virtualDurationSeconds,60);
  cacheRows = firstGrid;
  const secondGrid = await ensureActiveSchedule(now);
  assert.equal(secondGrid.find(m=>m.id===100).startsAt.getTime(),historical.startsAt.getTime());
  await pg.close();
  console.log('Virtual forecasts: locked/0–0, stale kickoff/tick, dynamic preview, live force/reroll and mode 2 OK');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=originalLoad});
