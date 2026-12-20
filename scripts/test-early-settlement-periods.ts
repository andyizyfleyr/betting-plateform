import assert from "node:assert/strict";
import { marketCatalog, marketSettle, realMatchSettle, tryEarlyLiveSettle } from "../src/lib/markets";

const families = new Set(["ht_result", "ht_total_ou", "ht_ft", "highest_scoring_half"]);
const goals = (hh: number, ha: number, h2: number, a2: number) => [
  ...Array.from({length:hh}, (_,i) => ({type:"goal",team:"home",minute:10+i*4})),
  ...Array.from({length:ha}, (_,i) => ({type:"goal",team:"away",minute:20+i*4})),
  ...Array.from({length:h2}, (_,i) => ({type:"goal",team:"home",minute:50+i*4})),
  ...Array.from({length:a2}, (_,i) => ({type:"goal",team:"away",minute:65+i*4})),
];
let checks = 0;
for (const source of ["manual", "virtual"] as const) for (const group of marketCatalog().filter(g=>families.has(g.key))) {
  for (const outcome of group.outcomes) for (const period of [1,2]) {
    for (let h=0;h<=2;h++) for (let a=0;a<=2;a++) {
      for (let hh=0;hh<=h;hh++) for (let ha=0;ha<=a;ha++) {
        if (period===1 && (hh!==h || ha!==a)) continue;
        const early = tryEarlyLiveSettle(group.key,outcome.key,{
          source,status:"live",minute:period===1?"40’":"70’",homeScore:h,awayScore:a,
          htHomeScore:period===2?hh:null,htAwayScore:period===2?ha:null,
          events:goals(hh,ha,h-hh,a-ha),
        });
        if (!early) continue;
        for (let fh=hh;fh<=hh+(period===1?1:0);fh++) for (let fa=ha;fa<=ha+(period===1?1:0);fa++) {
          for (let endH=Math.max(h,fh);endH<=Math.max(h,fh)+1;endH++)
            for (let endA=Math.max(a,fa);endA<=Math.max(a,fa)+1;endA++) {
              const events=goals(fh,fa,endH-fh,endA-fa);
              const settled=source==="manual"
                ? realMatchSettle(group.key,outcome.key,endH,endA,events,0,fh,fa)
                : marketSettle(group.key,outcome.key,endH,endA,events);
              assert.deepEqual({won:early.won,voided:early.voided},settled,
                `${source} ${group.key}/${outcome.key} period ${period}, ${h}-${a} (HT ${hh}-${ha}) => ${endH}-${endA} (HT ${fh}-${fa})`);
              checks++;
            }
        }
      }
    }
  }
}
console.log(`Early settlement audit: ${checks} half-time/final-score comparisons OK`);
