const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const { drizzle } = require('drizzle-orm/pglite');
const original = Module._load;
(async () => {
  const pg = new PGlite();
  const seed = fs.readFileSync('src/db/seed.ts', 'utf8');
  const ddl = seed.match(/CREATE TABLE IF NOT EXISTS "matches" \([\s\S]*?\n    \);/);
  assert(ddl, 'schema matches');
  await pg.exec(ddl[0]);
  for (const col of ["open_odds_home", "open_odds_draw", "open_odds_away", "close_odds_home", "close_odds_draw", "close_odds_away"]) await pg.exec(`ALTER TABLE matches ADD COLUMN ${col} double precision`);
  await pg.exec(`INSERT INTO matches(id,sport,league,home_team,away_team,starts_at,status,odds_home,odds_draw,odds_away,source,auto_sync)
    VALUES (42,'football','Serie A','Napoli','AC Milan','2026-12-13 19:45:00','upcoming',2,3,4,'manual',true)`);
  const db = drizzle(pg);
  Module._load = function(name) {
    if (name === '@/db') return { db };
    return original.apply(this, arguments);
  };
  const { matches } = require('../src/db/schema.ts');
  const { applyFeedUpdateToRealMatch } = require('../src/lib/real-sports-feed.ts');
  const [initial] = await db.select().from(matches);
  const common = {
    externalId: 'event-42', externalLeague: 'ita.1', leagueLabel: 'Serie A',
    homeTeam: 'Napoli', awayTeam: 'AC Milan', homeAliases: ['Napoli'], awayAliases: ['AC Milan'],
    homeLogo: null, awayLogo: null, startsAt: initial.startsAt,
    minute: null, homeScore: null, awayScore: null, htHomeScore: null, htAwayScore: null,
    redHome: 0, redAway: 0, events: [], realStats: null, venue: null,
    suggestedOdds: { oddsHome: 2.5, oddsDraw: 3.5, oddsAway: 4.5, source: 'bookmaker', expectedTotalGoals: 2.5 },
    liveFeedProbs: null,
  };
  const t = Date.parse('2026-12-13T21:20:43.546Z');
  assert.equal(await applyFeedUpdateToRealMatch(initial, { ...common, status: 'postponed' }, 'confirm', t), 'postponed');
  // A second instance started from the same old row but finishes after the first.
  const result = await applyFeedUpdateToRealMatch(initial, { ...common, status: 'upcoming' }, 'confirm', t + 1000);
  assert.equal(result, 'ignored');
  const [after] = await db.select().from(matches);
  assert.equal(after.minute, 'Reporté');
  assert.equal(after.suspended, true);
  assert.equal(after.oddsHome, 2);
  assert.equal(after.feedSyncedAt.getTime(), t);
  // A subsequent sync starting from the new row is allowed to update it.
  assert.equal(await applyFeedUpdateToRealMatch(after, { ...common, status: 'upcoming' }, 'confirm', t + 2000), 'upcoming');
  const [updated] = await db.select().from(matches);
  assert.equal(updated.minute, null);
  assert.equal(updated.oddsHome, 2.5);
  assert.equal(updated.suspended, false);
  // Même course pendant le direct : un ancien relevé ne peut pas effacer un but.
  await pg.exec(`INSERT INTO matches(id,sport,league,home_team,away_team,starts_at,status,odds_home,odds_draw,odds_away,source,auto_sync,home_score,away_score)
    VALUES (43,'football','Serie A','Napoli','AC Milan','2026-12-13 19:45:00','live',2,3,4,'manual',true,0,0)`);
  const { eq } = require('drizzle-orm');
  const [liveInitial] = await db.select().from(matches).where(eq(matches.id, 43));
  const liveFeed = { ...common, status: 'live', minute: '50', startsAt: liveInitial.startsAt,
    homeScore: 1, awayScore: 0, events: [{ team: 'home', type: 'goal', minute: 50 }] };
  assert.equal(await applyFeedUpdateToRealMatch(liveInitial, liveFeed, 'confirm', t), 'live');
  assert.equal(await applyFeedUpdateToRealMatch(liveInitial, { ...liveFeed, homeScore: 0, events: [] }, 'confirm', t + 1000), 'ignored');
  const [afterGoal] = await db.select().from(matches).where(eq(matches.id, 43));
  assert.equal(afterGoal.homeScore, 1);
  assert.equal(afterGoal.feedSyncedAt.getTime(), t);
  await pg.close();
  console.log('Synchronisation réelle : écriture concurrente obsolète rejetée ; relecture fraîche acceptée.');
})().catch(error => { console.error(error); process.exitCode = 1; });
