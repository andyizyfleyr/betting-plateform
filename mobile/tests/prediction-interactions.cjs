const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const React = require('react');
const { act, create } = require('react-test-renderer');
const saved = new Map();
const storage = {
  async getItem(k) { return saved.get(k) ?? null; },
  async setItem(k, v) { saved.set(k, v); },
  async removeItem(k) { saved.delete(k); },
};
class ApiHttpError extends Error { constructor(message, status, data = {}) { super(message); this.status = status; Object.assign(this, data); } }
let counter = 0;
let apiImpl;
const requests = [];
const ctx = {
  authReady: true, sessionRestoring: false, user: { id: 42 }, balance: 100,
  setBalance() {}, pendingCount: 0, setPendingCount() {}, bumpBets() {},
  oddsFormat: 'decimal', oddsPolicy: 'confirm_all', setOddsPolicy() {},
  openRecharge() {}, toast() {}, currency: 'EUR',
  currencyConfig: { defaultStakeLocal: 10, decimals: 2, maxComboStakeLocal: 100, minStakeLocal: 1 },
  bettingLimits: { maxPayoutXof: 100000 }, bettingLimitsReady: true, maxPayoutEur: 1000,
};
const originals = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'react-native') return {
    ActivityIndicator: 'ActivityIndicator', Modal: 'Modal', Pressable: 'Pressable', ScrollView: 'ScrollView',
    Text: 'Text', View: 'View', StyleSheet: { create: x => x, absoluteFill: {} },
  };
  if (request === '@react-native-async-storage/async-storage') return { __esModule: true, default: storage };
  if (request === 'lucide-react-native') return new Proxy({}, {get: (_, name) => String(name)});
  if (request === '@/context/app-context') return {useApp: () => ctx};
  if (request === '@/lib/api') return {
    api: {placePredictionBet: p => { requests.push(p); return apiImpl(p); }}, ApiHttpError,
    generateBetIdempotencyKey: () => `attempt-${++counter}`, ODDS_CHANGED_CODE: 'ODDS_CHANGED', roundOdds2: n => n,
  };
  if (request === '@/lib/prediction-bet-attempt') return originals.call(this, path.join(__dirname, '../src/lib/prediction-bet-attempt.ts'), parent, isMain);
  if (request === '@/lib/countries') return {formatLocalAmount: n => String(n), formatLocalInputString: n => String(n), localToEur: n => n};
  if (request === '@/lib/format') return {eur: n => `${n} €`, formatOdds: n => String(n)};
  if (request === '@/lib/router') return {useRouter: () => ({push() {}})};
  if (request === '@/theme/tokens') return {COLORS: {}};
  if (request === '@/lib/combo-store') return {useComboIsIn: () => () => false, useComboStore: selector => selector({toggle: () => 'added'})};
  if (request === './touch-stake-pad') return {TouchStakePad: 'TouchStakePad'};
  if (request === './odds-lock-controls') return {OddsLockControls: 'OddsLockControls'};
  return originals.call(this, request, parent, isMain);
};
const { PredictionBetModal } = require('../src/components/prediction-bet-modal.tsx');
const question = {id: 5, question: 'Test', category: 'Test', status: 'open', resolvesAt: '2099-01-01T00:00:00.000Z', oddsYes: 2, oddsNo: 2.2};
const success = { balance: 90, bet: {odds: 2, potentialWin: 20}, deduplicated: false };
const flush = () => new Promise(resolve => setImmediate(resolve));
function submit(root) {
  return root.root.findAllByType('Pressable').find(x => x.props.onPress?.name === 'handleConfirm');
}
(async () => {
  let closeCount = 0, root;
  let fail;
  apiImpl = () => new Promise((_, reject) => { fail = reject; });
  await act(async () => { root = create(React.createElement(PredictionBetModal, {question, selection:'yes', onClose: () => closeCount++})); await flush(); });
  await act(async () => { root.root.findByType('TouchStakePad').props.onChange('25'); await flush(); });
  assert.equal(root.root.findByType('TouchStakePad').props.value, '25', 'mise doit rester saisie après rendu');
  const button = submit(root);
  await act(async () => { button.props.onPress(); button.props.onPress(); await flush(); });
  assert.equal(requests.length, 1, 'un seul envoi pour double appui');
  assert.equal(requests[0].stake, 25);
  assert.equal(submit(root).props.disabled, true, 'verrou tant que requête en cours');
  await act(async () => { root.root.findByType('Modal').props.onRequestClose(); });
  assert.equal(closeCount, 0, 'ne ferme pas un envoi en cours');
  await act(async () => { fail(new ApiHttpError('réseau', 0)); await flush(); });
  assert.equal(saved.size, 1, 'clé conservée après réponse incertaine');
  assert.equal(submit(root).props.disabled, false);
  await act(async () => { root.unmount(); root = create(React.createElement(PredictionBetModal, {question, selection:'no', onClose: () => closeCount++})); await flush(); });
  apiImpl = async () => { throw new ApiHttpError('session expirée', 401); };
  await act(async () => { submit(root).props.onPress(); await flush(); });
  assert.equal(saved.size, 1, 'un refus de reprise ne supprime pas une tentative incertaine');
  apiImpl = async () => ({...success, deduplicated: true});
  await act(async () => { submit(root).props.onPress(); await flush(); });
  assert.equal(requests.length, 3);
  assert.equal(requests[1].idempotencyKey, requests[0].idempotencyKey, 'même clé après réouverture');
  assert.equal(requests[2].idempotencyKey, requests[0].idempotencyKey);
  assert.equal(requests[2].selection, 'yes', 'récupération de la tentative originale');
  assert.equal(requests[2].stake, 25);
  assert.equal(saved.size, 0, 'clé effacée après réponse connue');
  assert.equal(closeCount, 1);
  root.unmount();
  await act(async () => { root = create(React.createElement(PredictionBetModal, {question:{...question,id:6}, selection:'yes', onClose: () => closeCount++})); await flush(); });
  apiImpl = async () => { throw new ApiHttpError('cote modifiée',409,{code:'ODDS_CHANGED',currentOdds:1.9}); };
  await act(async () => { submit(root).props.onPress(); await flush(); });
  assert.equal(saved.size,0,'un premier refus de cote libère la tentative');
  assert.equal(root.root.findByType('OddsLockControls').props.oddsChanged.currentOdds,1.9);
  const refusedKey=requests.at(-1).idempotencyKey;
  apiImpl=async()=>success;
  await act(async () => { submit(root).props.onPress(); await flush(); });
  assert.notEqual(requests.at(-1).idempotencyKey,refusedKey,'cote acceptée utilise une nouvelle clé');
  assert.equal(requests.at(-1).expectedOdds,1.9);
  root.unmount();
  console.log('Prédictions mobile : saisie, double appui, réseau incertain, reprise, changement de cote et idempotence OK');
})().catch(err => { console.error(err); process.exitCode = 1; });
