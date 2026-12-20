const assert = require('node:assert/strict');
const Module = require('node:module');
const React = require('react');
const {create,act} = require('react-test-renderer');
const original = Module._load;
const Fake = () => null;
Module._load = function(request, parent, isMain) {
  if (request === 'react-native') return {View:'View', Text:'Text', Pressable:'Pressable', AppState:{addEventListener(){return {remove(){}};}},StyleSheet:{create:x=>x,absoluteFillObject:{}}};
  if (request === 'expo-splash-screen') return {preventAutoHideAsync:async()=>{},hideAsync:async()=>{}};
  if (request === 'expo-status-bar') return {StatusBar:Fake};
  if (request === '@tanstack/react-query') return {QueryClientProvider:Fake};
  if (request === 'react-native-safe-area-context') return {SafeAreaProvider:Fake};
  if (request === './src/lib/rn-polyfills') return {};
  if (request.startsWith('./app/')) return {__esModule:true,default:Fake};
  if (request === '@/lib/query-client') return {ensureMobileFocusManagerBound(){}, mobileQueryClient:{clear(){}}};
  if (request === '@/theme/tokens') return {COLORS:{}};
  if (request.startsWith('@/')) return new Proxy({}, {get:()=>Fake});
  return original.call(this,request,parent,isMain);
};
const {ScreenErrorBoundary} = require('../App.tsx');
let broken = true;
function Child(){ if(broken) throw new Error('test render'); return React.createElement('Text',null,'Recovered'); }
const build = visible => React.createElement(ScreenErrorBoundary,{visible},React.createElement(Child));
const oldError = console.error; console.error = () => {};
try {
  let root; act(()=>{root=create(build(true));});
  assert.equal(root.root.findAllByType('Pressable').length,1,'fallback visible');
  act(()=>root.update(build(false)));
  broken = false;
  act(()=>root.update(build(true)));
  assert.equal(root.root.findByType('Text').children[0],'Recovered','réactivation réessaye le rendu');
  root.unmount();
  console.log('Protection par écran : retour sur une page corrigée réinitialise son erreur OK');
} finally {console.error=oldError;}
