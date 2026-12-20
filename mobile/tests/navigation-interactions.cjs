const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const React = require('react');
const {act, create} = require('react-test-renderer');
const events = new Set();
const appState = {currentState:'active', addEventListener(_, fn) { events.add(fn); return {remove() { events.delete(fn); }}; }};
const ptrUpdates = [];
let router;
const original = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'react-native') return { AppState:appState, BackHandler:{addEventListener() {return {remove(){}};}}, RefreshControl:'RefreshControl', View:'View' };
  if (request === '@/lib/external-url') return {openInAppUrl(){}};
  if (request === '@/theme/tokens') return {triggerHaptic(){}};
  if (request === '@/lib/ptr-store') return {setPtr: p => ptrUpdates.push(p)};
  if (request === '@/lib/router') return router || original.call(this, path.join(__dirname,'../src/lib/router.tsx'), parent, isMain);
  return original.call(this, request, parent, isMain);
};
router = require('../src/lib/router.tsx');
const {PullToRefresh} = require('../src/components/pull-to-refresh.tsx');
let captured = [];
function Probe() { captured.push({active:router.useScreenActive(), foreground:router.useForegroundScreen()}); return null; }
function Harness({active,refreshing=false}) {return React.createElement(router.ScreenActiveProvider,{value:active},
  React.createElement(React.Fragment,null,React.createElement(Probe),React.createElement(PullToRefresh,{refreshing,onRefresh(){}},React.createElement('ScrollView',null))));}
(async () => {
  let root;
  await act(async () => { root=create(React.createElement(Harness,{active:true,refreshing:true})); });
  assert.deepEqual(captured.at(-1),{active:true,foreground:true});
  assert.equal(root.root.findByType('ScrollView').props.keyboardShouldPersistTaps,'handled');
  assert.equal(events.size,1);
  assert.deepEqual(ptrUpdates.at(-1),{refreshing:true,progress:1});
  await act(async () => { root.update(React.createElement(Harness,{active:false,refreshing:true})); });
  assert.deepEqual(captured.at(-1),{active:false,foreground:false});
  const count = ptrUpdates.length;
  await act(async () => { root.update(React.createElement(Harness,{active:false,refreshing:false})); });
  assert.equal(ptrUpdates.length,count,'écran masqué ne modifie pas le rafraîchissement visible');
  await act(async () => { root.update(React.createElement(Harness,{active:true})); });
  assert.equal(captured.at(-1).foreground,true);
  await act(async () => { appState.currentState='background'; for(const f of events) f('background'); });
  assert.equal(captured.at(-1).foreground,false);
  await act(async () => { appState.currentState='active'; for(const f of events) f('active'); });
  assert.equal(captured.at(-1).foreground,true);
  await act(async () => { root.unmount(); });
  assert.equal(events.size,0,'abonnement natif partagé libéré');
  console.log('Navigation mobile : visibilité, arrière-plan, clavier et indicateur de rafraîchissement OK');
})().catch(e=> { console.error(e); process.exitCode=1; });
