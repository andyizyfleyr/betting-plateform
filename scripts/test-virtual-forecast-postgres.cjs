// Isolated local PostgreSQL only; multiple connections exercise actual row locks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { getTableColumns, eq } = require('drizzle-orm');
const { matches } = require('../src/db/schema.ts');
const original = Module._load;
(async () => {
  const conn = { host:'/home/user/virtual-pg', port:55433, database:'postgres', user:'user' };
  const admin = new Pool(conn);
  const schema = `forecast_test_${randomBytes(8).toString('hex')}`;
  let pool;
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({...conn, max:12, options:`-c search_path=${schema}`});
    const create = fs.readFileSync('src/db/seed.ts','utf8').match(/CREATE TABLE IF NOT EXISTS "matches" \([\s\S]*?\n    \);/);
    assert(create); await pool.query(create[0]);
    for (const c of Object.values(getTableColumns(matches))) await pool.query(`ALTER TABLE matches ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
    await pool.query(`CREATE TABLE admin_settings(setting_key text primary key, value jsonb not null, updated_at timestamp not null default now()); CREATE TABLE bets(match_id integer); CREATE TABLE combo_bets(legs jsonb)`);
    const db = drizzle(pool);
    let settled = 0;
    Module._load = function(name) {
      if (name === '@/db') return {db};
      if (name === '@/db/seed') return {ensureSeeded:async()=>{}};
      if (name === '@/lib/active-state-cache') return {invalidateAllActiveCaches(){}, getCachedMatchById(){return null}, ensureMatchStoreHydrated:async()=>{}, getCachedActiveVirtualMatches(){return []}, upsertCachedMatches(){}, removeCachedMatch(){}};
      if (name === '@/lib/ml-engine') return {recordMatchesFinishedBatchMl:async()=>{}};
      if (name === '@/lib/settle') return {settleMatchesBetsBatch:async()=>{settled++}};
      return original.apply(this,arguments);
    };
    const { claimVirtualKickoff } = require('../src/db/virtual-kickoff.ts');
    const { forceMatchFinalScore, flushMatchUpdatesBatch, setScenarioMode, ensureActiveSchedule } = require('../src/db/engine.ts');
    const { virtualScenarioForecast, stepVirtualMatchInMemory } = require('../src/db/virtual-sim.ts');
    for (let i=0; i<20; i++) {
      await pool.query('DELETE FROM matches');
      const start = new Date(Date.now()-1000);
      const ins = await pool.query(`INSERT INTO matches(sport,league,home_team,away_team,starts_at,virtual_duration_seconds,odds_home,odds_draw,odds_away) VALUES('football','Test',$1,$2,$3,300,2,3,2) RETURNING id`,[`Home${i}`,`Away${i}`,start]);
      const [row] = await db.select().from(matches).where(eq(matches.id,ins.rows[0].id));
      const [claim, forecast] = await Promise.all([claimVirtualKickoff(row,Date.now()), forceMatchFinalScore(row.id,2,1)]);
      assert(claim); assert(forecast);
      const [stored] = await db.select().from(matches).where(eq(matches.id,row.id));
      assert.equal(stored.status,'live');
      assert.deepEqual([virtualScenarioForecast(stored).finalHomeScore,virtualScenarioForecast(stored).finalAwayScore],[2,1]);
      const end = stepVirtualMatchInMemory(stored,start.getTime()+300_000).row;
      assert.deepEqual([end.homeScore,end.awayScore],[2,1]);
    }
    // Hold the row lock while a stale finishing tick waits; once the admin's
    // newer nonce commits, the blocked tick must not settle or overwrite it.
    const [before] = await db.select().from(matches);
    const oldFinish = stepVirtualMatchInMemory(before,before.startsAt.getTime()+300_000).row;
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query('UPDATE matches SET scenario_nonce=scenario_nonce+1 WHERE id=$1',[before.id]);
    const flush = flushMatchUpdatesBatch([oldFinish],[oldFinish],Date.now());
    await client.query('COMMIT'); client.release();
    await flush;
    const result = await pool.query('SELECT status, scenario_nonce FROM matches WHERE id=$1',[before.id]);
    assert.equal(result.rows[0].status,'live'); assert.equal(result.rows[0].scenario_nonce,before.scenarioNonce+1); assert.equal(settled,0);
    // Mode switch and queue creation share a real advisory transaction lock.
    await pool.query('DELETE FROM matches');
    await Promise.all([setScenarioMode('locked'),ensureActiveSchedule(Date.now())]);
    const queued = await pool.query("SELECT scenario_locked, scripted_events FROM matches WHERE status='upcoming'");
    assert(queued.rows.length > 0);
    for (const m of queued.rows) { assert.equal(m.scenario_locked,true); assert(Array.isArray(m.scripted_events)); }
    console.log('PostgreSQL concurrency: kickoff/admin force, stale finishing tick and mode/scheduling races OK');
  } finally {
    Module._load = original;
    if (pool) await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
