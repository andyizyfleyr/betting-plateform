const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
(async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE matches (id int primary key, source text, status text, home_score int,
      away_score int, feed_status_note text, finished_at timestamp);
    CREATE TABLE bets (match_id int, market text, selection text, status text, settled_at timestamp);
    CREATE TABLE combo_bets (legs jsonb, settled_at timestamp);
    INSERT INTO matches VALUES (1,'manual','finished',2,2,NULL,'2026-01-01 15:00'),
      (2,'manual','finished',4,0,NULL,'2026-01-01 15:00'),
      (3,'virtual','finished',6,0,NULL,'2026-01-01 15:00'),
      (4,'manual','finished',2,2,'VOIDED','2026-01-01 15:00');
    INSERT INTO bets VALUES (1,'result_btts','home_no','lost','2026-01-01 14:00'),
      (2,'score_exact','other','won','2026-01-01 14:00'),
      (3,'score_exact','other','won','2026-01-01 14:00'),
      (4,'result_btts','home_no','lost','2026-01-01 14:00'),
      (NULL,'score_exact','other','won',NULL);
    INSERT INTO combo_bets VALUES ('[{"kind":"sport","matchId":1,"market":"dc_btts","selection":"12_no","status":"lost"}]', '2026-01-01 14:00');
  `);
  const result = await db.exec(fs.readFileSync('scripts/audit-early-settlement-candidates.sql','utf8'));
  const rows = result.find(r => r.fields?.some(f => f.name === 'classification')).rows;
  const get = (type, market, classification) => rows.find(r => r.ticket_type === type && r.market === market && r.classification === classification);
  assert.equal(Number(get('simple','result_btts','divergent_a_revoir').nombre), 1);
  assert.equal(Number(get('simple','score_exact','divergent_a_revoir').dates_compatibles_anticipation), 1);
  assert.equal(Number(get('simple','score_exact','concordant').nombre), 1);
  assert.equal(Number(get('simple','score_exact','donnees_insuffisantes').nombre), 1);
  assert.equal(Number(get('simple','result_btts','non_comparable').nombre), 1);
  assert.equal(Number(get('selection_combine','dc_btts','divergent_a_revoir').nombre), 1);
  await db.close();
  console.log('Historical audit SQL: read-only aggregation, match and combo cases OK');
})().catch(err => { console.error(err); process.exitCode = 1; });
