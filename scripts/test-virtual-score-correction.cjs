const assert = require('node:assert/strict');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');
const { getTableColumns } = require('drizzle-orm');
const schema = require('../src/db/schema.ts');
const original = Module._load;
(async () => {
  const pg = new PGlite();
  const create = (name, table) => `CREATE TABLE "${name}" (${Object.values(getTableColumns(table)).map(c => `"${c.name}" ${c.getSQLType()}`).join(',')})`;
  for (const [name, table] of [['matches',schema.matches], ['bets',schema.bets], ['combo_bets',schema.comboBets], ['app_user',schema.appUser], ['wallet_adjustments',schema.walletAdjustments], ['admin_audit_log',schema.adminAuditLog]]) await pg.exec(create(name, table));
  const oldEvents = [{type:'goal', team:'home', minute:10, player:'A'}];
  const legs = [{kind:'sport', matchId:1, market:'result', selection:'draw', status:'lost'}, {kind:'prediction', questionId:1, market:'x', selection:'yes', status:'won'}];
  await pg.query(`INSERT INTO matches (id,source,status,home_team,away_team,home_score,away_score,events) VALUES (1,'virtual','finished','A','B',1,0,$1::jsonb)`, [JSON.stringify(oldEvents)]);
  await pg.exec(`INSERT INTO app_user (id,balance,bonus_locked) VALUES (1,100,0),(2,0,0)`);
  await pg.exec(`INSERT INTO bets (id,user_id,match_id,status,market,selection,stake,odds,potential_win,payout_multiplier,stake_returned) VALUES
    (1,1,1,'won','result','home',10,2,20,1,0), (2,2,1,'lost','result','draw',10,2,20,1,0),
    (3,1,1,'cashed','result','home',10,2,20,1,0)`);
  await pg.query(`INSERT INTO combo_bets (id,user_id,status,legs,potential_win) VALUES (1,2,'lost',$1::jsonb,50)`, [JSON.stringify(legs)]);
  const db = drizzle(pg);
  Module._load = function(name) {
    if (name === '@/db') return {db};
    if (name === '@/lib/active-state-cache') return {notifyBetsSettledOrMutated(){}};
    if (name === '@/lib/house-brain') return {invalidateHouseHealthCache(){}};
    return original.apply(this, arguments);
  };
  const { correctVirtualScore } = require('../src/lib/virtual-score-correction-server.ts');
  const initialEvents = (await pg.query('SELECT events FROM matches WHERE id=1')).rows[0].events;
  const payload = { matchId:1, homeScore:1, awayScore:1, goals:[{team:'home',minute:10},{team:'away',minute:70}], reason:'Correction des événements du match', expectedHome:1, expectedAway:0, expectedEvents:JSON.stringify(initialEvents) };
  const result = await correctVirtualScore(payload, 99);
  assert.deepEqual([result.simple,result.combos,result.cashouts], [2,1,1]);
  assert.deepEqual((await pg.query('SELECT id,balance FROM app_user ORDER BY id')).rows.map(r=>[r.id,r.balance]), [[1,80],[2,70]]);
  assert.deepEqual((await pg.query('SELECT id,status FROM bets ORDER BY id')).rows.map(r=>[r.id,r.status]), [[1,'lost'],[2,'won'],[3,'cashed']]);
  const cb = (await pg.query('SELECT status,legs,potential_win FROM combo_bets')).rows[0];
  assert.equal(cb.status,'won'); assert.equal(cb.legs[0].status,'won'); assert.equal(cb.potential_win,50);
  const m = (await pg.query('SELECT home_score,away_score,ht_home_score,ht_away_score,events FROM matches')).rows[0];
  assert.deepEqual([m.home_score,m.away_score,m.ht_home_score,m.ht_away_score], [1,1,1,0]);
  assert.equal(m.events[0].player,'A'); assert.equal(m.events[1].minute,70);
  assert.equal((await pg.query('SELECT count(*)::int n FROM wallet_adjustments')).rows[0].n,3);
  assert.equal((await pg.query('SELECT count(*)::int n FROM admin_audit_log')).rows[0].n,1);
  await assert.rejects(correctVirtualScore(payload,99), /changé/);
  // A future correction would debit player #2 by 70: insufficient funds must roll everything back.
  await pg.exec('UPDATE app_user SET balance=0 WHERE id=2');
  const next = { ...payload, homeScore:1, awayScore:0, goals:[{team:'home',minute:10}], expectedHome:1, expectedAway:1, expectedEvents:JSON.stringify(m.events) };
  await assert.rejects(correctVirtualScore(next,99), /solde disponible insuffisant/);
  assert.deepEqual((await pg.query('SELECT home_score,away_score FROM matches')).rows[0], {home_score:1,away_score:1});
  assert.equal((await pg.query('SELECT count(*)::int n FROM admin_audit_log')).rows[0].n,1);
  // A pending leg is never silently recalculated with an unknown future payout.
  await pg.exec(`UPDATE combo_bets SET status='pending', legs=jsonb_set(legs,'{1,status}','"pending"')`);
  await assert.rejects(correctVirtualScore(next,99), /Combiné #1 en attente/);
  assert.equal((await pg.query('SELECT count(*)::int n FROM admin_audit_log')).rows[0].n,1);
  // Chronology must not be guessed and already-settled outcomes must reconcile.
  const { parseCorrectionGoals, planScoreCorrection } = require('../src/lib/virtual-score-correction.ts');
  assert.throws(() => parseCorrectionGoals([{team:'home',minute:10}], 1, 1), /chaque but/);
  assert.throws(() => parseCorrectionGoals([{team:'home',minute:10},{team:'away',minute:10}], 1, 1), /minutes identiques/);
  assert.throws(() => parseCorrectionGoals([{team:'home',minute:91}], 1, 0), /minute/);
  const incomplete = {id: 1, source:'virtual', status:'finished', homeScore:2, awayScore:0, events:oldEvents};
  assert.throws(() => planScoreCorrection(incomplete,1,1,[{team:'home',minute:10},{team:'away',minute:70}],[],[]), /Chronologie initiale incomplète/);
  const complete = { ...incomplete, homeScore:1 };
  const invalid = { id:7,userId:1,status:'lost',market:'result',selection:'invalid',stake:10,odds:2,potentialWin:20,payoutMultiplier:1,stakeReturned:0 };
  assert.throws(() => planScoreCorrection(complete,1,1,[{team:'home',minute:10},{team:'away',minute:70}],[invalid],[]), /sélection historique inconnu/);
  const mismatch = { ...invalid, selection:'home', status:'lost' };
  assert.throws(() => planScoreCorrection(complete,1,1,[{team:'home',minute:10},{team:'away',minute:70}],[mismatch],[]), /incompatible avec la chronologie/);
  await pg.close();
  console.log('Virtual score: atomic settlement, combined bets, cashouts, stale retry, insufficient balance and pending-leg rollback OK');
})().catch(err => { console.error(err); process.exitCode=1; }).finally(() => { Module._load=original; });
