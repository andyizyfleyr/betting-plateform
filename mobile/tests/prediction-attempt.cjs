const assert = require('node:assert/strict');
const {acquirePredictionAttempt, readPredictionAttempt, resolvePredictionAttempt, PendingPredictionAttemptError} = require('../src/lib/prediction-bet-attempt.ts');
const map = new Map();
const storage = {
  async getItem(key) { await new Promise(r => setImmediate(r)); return map.get(key) ?? null; },
  async setItem(key, value) { await new Promise(r => setImmediate(r)); map.set(key, value); },
  async removeItem(key) { map.delete(key); },
};
const payload = {questionId: 9, selection:'yes', stake: 2, expectedOdds: 1.8, oddsPolicy:'confirm_all', expectedMaxPayoutXof: 5000};
let keys = 0;
const generate = () => `unique-${++keys}`;
(async () => {
  const [a,b] = await Promise.all([acquirePredictionAttempt(storage,1,payload,generate), acquirePredictionAttempt(storage,1,payload,generate)]);
  assert.equal(a.attempt.idempotencyKey, b.attempt.idempotencyKey);
  assert.equal(Number(a.isNew) + Number(b.isNew), 1);
  assert.equal(keys, 1);
  await assert.rejects(() => acquirePredictionAttempt(storage,1,{...payload,stake:3},generate), PendingPredictionAttemptError);
  await assert.rejects(() => acquirePredictionAttempt(storage,1,{...payload,selection:'no'},generate), PendingPredictionAttemptError);
  assert.equal((await readPredictionAttempt(storage,1,9)).idempotencyKey, a.attempt.idempotencyKey);
  const other = await acquirePredictionAttempt(storage,2,payload,generate);
  assert.notEqual(other.attempt.idempotencyKey,a.attempt.idempotencyKey);
  await resolvePredictionAttempt(storage,1,{...a.attempt,idempotencyKey:'wrong-key'});
  assert.ok(await readPredictionAttempt(storage,1,9));
  await resolvePredictionAttempt(storage,1,a.attempt);
  assert.equal(await readPredictionAttempt(storage,1,9),null);
  const corruptKey = [...map.keys()][0];
  map.set(corruptKey,'invalid-json');
  await assert.rejects(() => acquirePredictionAttempt(storage,2,payload,generate));
  const failedStorage = {...storage, async setItem() { throw Error('storage failure'); }};
  await assert.rejects(() => acquirePredictionAttempt(failedStorage,3,payload,generate));
  console.log('Tentatives prédiction : concurrence, persistance, isolation, corruption et échec de stockage OK');
})().catch(e => { console.error(e); process.exitCode=1; });
