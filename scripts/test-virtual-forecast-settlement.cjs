// Isolated PGlite integration: the forecast, finished timeline, and actual single-bet settlement agree.
const assert = require('node:assert/strict');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');
const { getTableColumns } = require('drizzle-orm');
const schema = require('../src/db/schema.ts');
const original = Module._load;
(async () => {
  const pg = new PGlite();
  const create = (name, table) => `CREATE TABLE "${name}" (${Object.values(getTableColumns(table)).map(c=>`"${c.name}" ${c.getSQLType()}`).join(',')})`;
  for (const [name, table] of [['matches',schema.matches],['bets',schema.bets],['app_user',schema.appUser]]) await pg.exec(create(name,table));
  await pg.exec(`INSERT INTO app_user(id,balance) VALUES(1,0);
    INSERT INTO matches(id,source,status,home_team,away_team,starts_at,virtual_duration_seconds,scenario_locked,scenario_nonce,scripted_events,odds_home,odds_draw,odds_away,home_form,away_form,events,tick_history)
    VALUES(1,'virtual','live','A','B',now()-interval '5 minutes',300,true,2,'[{"type":"goal","team":"home","minute":20,"atSecond":60,"planVersion":2},{"type":"goal","team":"away","minute":60,"atSecond":200,"planVersion":2},{"type":"goal","team":"home","minute":80,"atSecond":260,"planVersion":2}]'::jsonb,2,3,2,1,1,'[]','[]');
    INSERT INTO bets(id,user_id,match_id,market,selection,status,stake,odds,potential_win,placed_at)
    VALUES(1,1,1,'result','home','pending',10,2,20,now()),(2,1,1,'result','draw','pending',10,3,30,now());`);
  const db = drizzle(pg);
  Module._load = function(name) {
    if (name==='@/db') return {db};
    if (name==='@/lib/push-notifications') return {schedulePushNotifications(){}};
    if (name==='@/lib/active-state-cache') return {invalidateAllActiveCaches(){},notifyBetsSettledOrMutated(){},ensurePendingBetFlags:async()=>({hasPendingSportBets:true,hasPendingComboBets:false})};
    if (name==='@/lib/house-brain') return {invalidateHouseHealthCache(){}};
    if (name==='@/lib/ml-engine') return {recordMatchesFinishedBatchMl:async()=>{},recordSettledBetsBatchMl:async()=>{}};
    return original.apply(this,arguments);
  };
  const { virtualScenarioForecast, stepVirtualMatchInMemory } = require('../src/db/virtual-sim.ts');
  const { flushMatchUpdatesBatch } = require('../src/db/engine.ts');
  const [live] = await db.select().from(schema.matches);
  const forecast = virtualScenarioForecast(live);
  const final = stepVirtualMatchInMemory(live,Date.now()+1000).row;
  assert.deepEqual([final.homeScore,final.awayScore],[forecast.finalHomeScore,forecast.finalAwayScore]);
  await flushMatchUpdatesBatch([final],[final],Date.now());
  let bets = await pg.query('SELECT id,status FROM bets ORDER BY id');
  assert.deepEqual(bets.rows.map(r=>[r.id,r.status]),[[1,'won'],[2,'lost']]);
  assert.equal((await pg.query('SELECT balance FROM app_user WHERE id=1')).rows[0].balance,20);
  await flushMatchUpdatesBatch([final],[final],Date.now());
  bets = await pg.query('SELECT id,status FROM bets ORDER BY id');
  assert.deepEqual(bets.rows.map(r=>[r.id,r.status]),[[1,'won'],[2,'lost']]);
  assert.equal((await pg.query('SELECT balance FROM app_user WHERE id=1')).rows[0].balance,20);
  await pg.close();
  console.log('Virtual forecast, final score and actual single-bet settlement agree; payout remains idempotent');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{Module._load=original});
