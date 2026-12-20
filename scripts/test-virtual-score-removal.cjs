const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = path => fs.readFileSync(path, 'utf8');
const api = read('src/app/api/admin/route.ts');
const panel = read('src/components/admin/admin-tabs.tsx');
assert.doesNotMatch(api, /action\s*===\s*["']correctVirtualScore["']/);
assert.doesNotMatch(api, /virtual-score-correction/);
assert.doesNotMatch(panel, /VirtualScoreEditor|Corriger le score virtuel/);
for (const path of [
  'src/app/api/admin/bets/virtual-score/route.ts',
  'src/components/admin/virtual-score-editor.tsx',
  'src/lib/virtual-score-correction-server.ts',
  'src/lib/virtual-score-correction.ts',
]) assert.equal(fs.existsSync(path), false, `${path} should be removed`);
// Existing audit records remain readable, as do unrelated admin functions.
assert.match(read('src/components/admin/audit-tab.tsx'), /correctVirtualScore/);
assert.match(api, /action\s*===\s*["']editBetSelection["']/);
console.log('Virtual score correction UI and API removed; historical audit labels and other admin actions retained.');
