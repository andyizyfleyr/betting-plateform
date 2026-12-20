import assert from "node:assert/strict";
import {
  buildMarkets, buildLiveMarkets, buildRealMatchMarkets, liveOutcomeProbability, marketCatalog,
  marketOutcomeSettled, marketSettle, realMatchSettle, isVoidableMarket,
} from "../src/lib/markets";

const event = (minute: number, team = "home") => [{ type: "goal", team, minute }];
const settled = (market: string, selection: string, minute: number, team = "home") =>
  realMatchSettle(market, selection, team === "home" ? 1 : 0, team === "away" ? 1 : 0, event(minute, team), 0, minute <= 45 && team === "home" ? 1 : 0, minute <= 45 && team === "away" ? 1 : 0);

// Every boundary belongs to its stated interval, also for each team; both engines agree.
for (const [lo, hi, start] of [[0,15,1],[15,30,16],[30,45,31],[45,60,46],[60,75,61],[75,90,76]] as const) {
  for (const minute of [start, hi]) for (const team of ["home", "away"]) {
    const side = team === "home" ? "h" : "a";
    const yes = `gi_${start}_${hi}_oui__v2`;
    const teamYes = `ti_${side}_${start}_${hi}_oui__v2`;
    const exact = `gie_${lo}_${hi}_1__v2`;
    assert.deepEqual(settled("goal_in_interval", yes, minute, team), {won:true,voided:false});
    assert.deepEqual(settled("team_goal_in_interval", teamYes, minute, team), {won:true,voided:false});
    assert.deepEqual(settled("goals_by_interval_exact", exact, minute, team), {won:true,voided:false});
    assert.deepEqual(marketSettle("goal_in_interval", yes, team === "home" ? 1 : 0, team === "away" ? 1 : 0, event(minute, team)), {won:true,voided:false});
  }
}
for (const minute of [90, 91, 98]) {
  assert(settled("goal_in_interval", "gi_76_90_oui__v2", minute).won);
  assert(settled("goals_by_interval_exact", "gie_75_90_1__v2", minute).won);
  assert(settled("last_goal_interval", "lg_76_90__v2", minute).won);
}
// Existing real tickets keep their legacy interval rule; new tickets use v2.
assert(settled("goal_in_interval", "gi_1_15_non", 1).won);
assert(!settled("goal_in_interval", "gi_1_15_non__v2", 1).won);
assert.deepEqual(marketSettle("goal_in_interval", "gi_1_15_oui__v2", 1, 0, null), {won:false,voided:true});
assert(marketSettle("first_goal_interval", "fg_1_15", 1, 0, event(5)).won, "legacy virtual timing is no longer automatically lost");
assert(marketCatalog().find(g => g.key === "goal_in_interval")!.outcomes.every(o => o.key.endsWith("__v2")));

// Half-time handicaps use mirrored signs, without changing their stored keys/settlement.
const hcp = marketCatalog().find(g => g.key === "ht_handicap")!;
assert.match(hcp.outcomes.find(o => o.key === "ht_hcp_m1_away")!.label, /\(\+1\)/);
assert.match(hcp.outcomes.find(o => o.key === "ht_hcp_p1_away")!.label, /\(-1\)/);
assert(realMatchSettle("ht_handicap", "ht_hcp_m1_away", 0, 0, [], 0, 0, 0).won);

// Double chance outcomes are not a partition, and correct n-th goal probabilities decrease.
const groups = buildMarkets("Domicile", "Extérieur", {skipMlCalibrator:true});
for (const market of ["ht_double_chance", "h2_double_chance"]) {
  const group = groups.find(g => g.key === market)!;
  const o = group.outcomes.find(x => x.key.endsWith("_1x"))!;
  const p = liveOutcomeProbability(market, o.key, "Domicile", "Extérieur", 0, 0, 0, {skipMlCalibrator:true})!;
  assert(o.odds * p < 1.02, `double chance incorrectly normalized: ${market} ${o.odds} ${p}`);
}
const prob = (n: number) => liveOutcomeProbability("nth_goal_interval", `ngi${n}_1_15__v2`, "Domicile", "Extérieur", 0, 0, 0)!;
assert(prob(1) > prob(2) && prob(2) > prob(3) && prob(3) > 0);
assert(!marketOutcomeSettled("h2_team_total", "h2_tt_h_1_5_over", 0, 0, 55));

// Structurally impossible or certain outcomes must not be offered by the model.
for (const [market, key] of [["result_odd_even","roe_draw_impair"],["result_total_exact","rte_home_0"],["result_total_exact","rte_draw_1"],["btts_total_lines","bt_1_5_m_oui"],["btts_total_lines","bt_1_5_m_non"],["ht_btts_total","ht_bt_under_non"]]) {
  assert(!groups.find(g => g.key === market)?.outcomes.some(o => o.key === key), `${market}/${key}`);
}
for (const g of groups) for (const o of g.outcomes) assert(Number.isFinite(o.odds) && o.odds > 1, `${g.key}/${o.key}`);

// No model price may exceed the reciprocal probability for a non-push outcome.
// This catches incorrectly normalized overlapping rows as well as whole markets.
let priceChecks = 0;
for (const group of groups) {
  if (isVoidableMarket(group.key) || group.key === "result") continue;
  for (const outcome of group.outcomes) {
    const p = liveOutcomeProbability(group.key, outcome.key, "Domicile", "Extérieur", 0, 0, 0, {skipMlCalibrator:true});
    if (p == null) continue;
    assert(p * outcome.odds <= 1.025, `${group.key}/${outcome.key}: price ${outcome.odds} exceeds probability ${p}`);
    priceChecks++;
  }
}

// The same invariant in play, with chronological events and several scorelines.
for (const [h, a, minute] of [[0,0,20],[1,0,25],[1,1,50],[2,1,70],[3,2,85]]) {
  const events = [
    ...Array.from({length:h}, (_,i) => ({type:"goal",team:"home",minute:5+i*3})),
    ...Array.from({length:a}, (_,i) => ({type:"goal",team:"away",minute:15+i*3})),
  ];
  const opts = {skipMlCalibrator:true,events};
  for (const group of buildLiveMarkets("Domicile", "Extérieur", h, a, minute, opts)) {
    if (isVoidableMarket(group.key) || group.key === "result") continue;
    for (const outcome of group.outcomes) {
      const p = liveOutcomeProbability(group.key,outcome.key,"Domicile","Extérieur",h,a,minute,opts);
      if (p != null) assert(p*outcome.odds <= 1.025, `live ${minute} ${group.key}/${outcome.key}: ${outcome.odds}, ${p}`);
    }
  }
}

// Verify all Oui/Non pairs against real settlement over scores and half-time splits.
let checks = 0;
for (const market of marketCatalog()) {
  const keys = new Set(market.outcomes.map(o => o.key));
  for (const o of market.outcomes) {
    const other = o.key.replace(/_(oui|yes)(?=__v2$|$)/, (m, a: string) => a === "oui" ? "_non" : "_no");
    if (other === o.key || !keys.has(other)) continue;
    for (let h = 0; h <= 3; h++) for (let a = 0; a <= 3; a++) for (let hh = 0; hh <= h; hh++) for (let ha = 0; ha <= a; ha++) {
      const events = [
        ...Array.from({length:hh}, (_, i) => ({type:"goal", team:"home", minute:4+i})),
        ...Array.from({length:ha}, (_, i) => ({type:"goal", team:"away", minute:14+i})),
        ...Array.from({length:h-hh}, (_, i) => ({type:"goal", team:"home", minute:49+i})),
        ...Array.from({length:a-ha}, (_, i) => ({type:"goal", team:"away", minute:59+i})),
      ];
      const y = realMatchSettle(market.key, o.key, h, a, events, 0, hh, ha);
      const n = realMatchSettle(market.key, other, h, a, events, 0, hh, ha);
      assert.equal(y.voided, n.voided, `${market.key}: refund mismatch ${o.key}/${other}`);
      if (!y.voided) assert.notEqual(y.won, n.won, `${market.key}: non-complementary ${o.key}/${other}`);
      checks++;
    }
  }
}
// Every catalogue option is passed through the real settlement entry point.
// A complete verified fixture and all official statistics are provided.
const allStats = { cornersHome:5,cornersAway:4,yellowCardsHome:2,yellowCardsAway:1,shotsOnTargetHome:6,shotsOnTargetAway:4,shotsTotalHome:12,shotsTotalAway:9,foulsHome:8,foulsAway:10,offsidesHome:2,offsidesAway:1 };
let optionChecks = 0;
for (const group of marketCatalog()) for (const option of group.outcomes) {
  const result = realMatchSettle(group.key, option.key, 2, 1, [{type:"goal",team:"home",minute:10},{type:"goal",team:"away",minute:30},{type:"goal",team:"home",minute:65}], 0, 1, 1, allStats);
  assert.equal(typeof result.won, "boolean", `${group.key}/${option.key}`);
  assert.equal(typeof result.voided, "boolean", `${group.key}/${option.key}`);
  optionChecks++;
}
assert(optionChecks > 1000);
for (const corrupt of [NaN, Infinity, -1, 1.5]) assert(realMatchSettle("corners_total_ou", "co_5_5_over", 0, 0, [], 0, 0, 0, {cornersHome:corrupt,cornersAway:5}).voided);

const match = {id:1, sport:"football", homeTeam:"Domicile", awayTeam:"Extérieur", status:"upcoming", startsAt:new Date(Date.now()+3_600_000), homeScore:0, awayScore:0, oddsHome:2.1, oddsDraw:3.4, oddsAway:3.5};
const realGroups = buildRealMatchMarkets(match);
for (const g of realGroups) for (const o of g.outcomes) assert(Number.isFinite(o.odds) && o.odds > 1, `real ${g.key}/${o.key}`);
const no = groups.find(g => g.key === "result_btts")!.outcomes.find(o => o.key === "home_no")!;
assert.match(no.label, /^Non : la combinaison/);
assert(realMatchSettle("result_btts", "home_no", 0, 2).won);
console.log(`Market safety: ${marketCatalog().length} families, ${checks} Oui/Non settlement checks, boundaries, legacy keys, pricing and real/virtual models OK`);

// Provider and equivalent model prices: cap only mathematically identical events.
{
  const globals = globalThis as unknown as Record<string, unknown>;
  const feedKey = "__pulse1xbetLineFeed", linesKey = "__pulse1xbetGameLines";
  const previousFeed = globals[feedKey], previousLines = globals[linesKey];
  const now = Date.now(), startsAt = new Date(now + 3_600_000), gameId = 990001;
  const quote = {
    gameId, isLive:false, homeKey:"alpha", awayKey:"beta", homeName:"Alpha", awayName:"Beta",
    league:null, startTs:startsAt.getTime()/1000, homeScore:null, awayScore:null, timeSec:null,
    oddsHome:2.1, oddsDraw:3.4, oddsAway:3.5, doubleChance:null,
    totals:[{line:1.5,over:1.11,under:4.2}], teamTotals:{home:[],away:[]}, handicaps:[], blocked:false, fetchedAt:now,
  };
  globals[feedKey] = { at:now, quotes:[quote], inFlight:null, lastError:null, count:1, countError:null };
  const lineQuote = {
    gameId, at:now, preMatch:true, totals:quote.totals, handicaps:[], teamTotals:quote.teamTotals,
    exactScore:[{home:0,away:0,odds:7}], otherScoreOdds:5, subGames:[],
    btts:{yes:1.11,no:6}, resultBtts:{home:null,draw:null,away:null}, dcBtts:{"1X":null,"12":null,"X2":null},
  };
  globals[linesKey] = new Map([[gameId,{at:now,quote:lineQuote,inFlight:null,lastError:null}]]);
  try {
    const real = buildRealMatchMarkets({...match,homeTeam:"Alpha",awayTeam:"Beta",startsAt}, now);
    const get = (market: string, selection: string) => real.find(g => g.key === market)?.outcomes.find(o => o.key === selection)?.odds;
    assert.equal(get("btts","oui"),1.11);
    assert((get("both_teams_over_line","btol_0_5_oui") ?? 999) <= 1.11);
    assert((get("btts_total_lines","bt_1_5_p_oui") ?? 999) <= 1.11);
    assert((get("total_at_least","tal_2_plus") ?? 999) <= 1.11);
    assert.equal(get("score_exact","other"),undefined, "provider other does not match our score grid");
    assert.equal(get("score_exact","0_0"),7);
    // Neither provider prices nor selections with different conditions are overwritten.
    assert.equal(get("total_ou","ou_1_5_over"),1.11);
  } finally { globals[feedKey] = previousFeed; globals[linesKey] = previousLines; }
}

// Check every published statistics option against an independently computed score,
// including exact-line refunds and missing-official-data refunds.
{
  const fields = {
    corners:["cornersHome","cornersAway"], cards:["yellowCardsHome","yellowCardsAway"],
    shots_on_target:["shotsOnTargetHome","shotsOnTargetAway"], shots_total:["shotsTotalHome","shotsTotalAway"],
    fouls:["foulsHome","foulsAway"], offsides:["offsidesHome","offsidesAway"],
  } as const;
  let statChecks = 0;
  for (const group of marketCatalog()) {
    const family = Object.keys(fields).sort((a,b) => b.length-a.length).find(k => group.key.startsWith(`${k}_`)) as keyof typeof fields | undefined;
    if (!family) continue;
    for (const o of group.outcomes) {
      const match = /^([a-z]+)_(m|p)?(\d+)(?:_(\d+))?_(over|under|home|away)$/.exec(o.key);
      assert(match, `${group.key}/${o.key}`);
      const line = Number(match[3] + (match[4] ? `.${match[4]}` : "")) * (match[2] === "m" ? -1 : 1);
      for (const [home,away] of [[0,0],[1,0],[4,4],[7,5],[12,10],[18,8]]) {
        const stats = {[fields[family][0]]:home,[fields[family][1]]:away};
        const actual = realMatchSettle(group.key, o.key, 0, 0, [], 0, 0, 0, stats);
        const total: boolean = match[5] === "over" || match[5] === "under";
        const diff: number = total ? home + away - line : home + line - away;
        const expected: { won: boolean; voided: boolean } = {won: diff === 0 ? false : (match[5] === "over" || match[5] === "home" ? diff > 0 : diff < 0),voided:diff === 0};
        assert.deepEqual(actual, expected, `${group.key}/${o.key}: ${home}-${away}`);
        statChecks++;
      }
      assert(realMatchSettle(group.key,o.key,0,0,[],0,0,0,null).voided);
    }
  }
  console.log(`Statistics: ${statChecks} independent total/handicap settlement checks OK`);
}

// A neutral split model must never be sold as a real period/timing forecast for virtual matches.
{
  const {buildVirtualMarkets, buildVirtualResultMarket} = require("../src/lib/virtual-markets") as typeof import("../src/lib/virtual-markets");
  const input = {home:"Domicile",away:"Extérieur",homeScore:0,awayScore:0,elapsedSeconds:0};
  const virtual = buildVirtualMarkets(input);
  for (const key of ["ht_btts","h2_btts","ht_double_chance","h2_double_chance","goal_in_interval","nth_goal_interval","score_after_goals","goals_in_both_halves"]) {
    assert(!virtual.some(g => g.key === key), `no neutral split pricing: ${key}`);
  }
  assert(virtual.some(g => g.key === "result"));
  assert(buildVirtualResultMarket(input).marketCount >= virtual.length);
}
