const assert = require('node:assert/strict');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');
const { getTableColumns } = require('drizzle-orm');
const schema = require('../src/db/schema.ts');
const original = Module._load;
(async () => {
  const pg = new PGlite();
  const create = (name, table) => `CREATE TABLE "${name}" (${Object.values(getTableColumns(table))
    .map(c => `"${c.name}" ${c.getSQLType()}`).join(',')})`;
  await pg.exec(create('matches', schema.matches));
  await pg.exec(create('bets', schema.bets));
  await pg.exec(create('app_user', schema.appUser));
  await pg.exec(`
    INSERT INTO app_user (id,balance) VALUES (1,0);
    INSERT INTO matches (id,source,status,home_score,away_score,feed_status_note,finished_at)
      VALUES (1,'manual','finished',NULL,NULL,NULL,now()),
             (2,'manual','finished',2,2,NULL,now()),
             (3,'manual','finished',NULL,NULL,'VOIDED',now());
    INSERT INTO bets (id,user_id,match_id,market,selection,status,stake,odds,potential_win,placed_at)
      VALUES (1,1,1,'result','draw','pending',10,2,20,now()),
             (2,1,2,'result','draw','pending',10,2,20,now()),
             (3,1,3,'result','draw','pending',10,2,20,now());
  `);
  const db = drizzle(pg);
  Module._load = function(name) {
    if (name === '@/db') return {db};
    if (name === '@/lib/push-notifications') return {schedulePushNotifications() {}};
    if (name === '@/lib/active-state-cache') return {notifyBetsSettledOrMutated(){}, ensurePendingBetFlags:async()=>({hasPendingSportBets:true,hasPendingComboBets:false})};
    if (name === '@/lib/house-brain') return {invalidateHouseHealthCache(){}};
    if (name === '@/lib/ml-engine') return {recordSettledBetsBatchMl:async()=>{}};
    return original.apply(this, arguments);
  };
  const { settleMatchesBetsBatch } = require('../src/lib/settle.ts');
  await settleMatchesBetsBatch([1,2,3], {skipCombos:true});
  const bets = await pg.query('SELECT id,status FROM bets ORDER BY id');
  assert.deepEqual(bets.rows.map(r=>[r.id,r.status]), [[1,'pending'],[2,'won'],[3,'void']]);
  const user = await pg.query('SELECT balance FROM app_user WHERE id=1');
  assert.equal(user.rows[0].balance,30);
  await pg.close();
  console.log('Finished single settlement: missing score pending; valid result and explicit void settled atomically');
})().catch(err => { console.error(err); process.exitCode=1; }).finally(() => { Module._load=original; });
