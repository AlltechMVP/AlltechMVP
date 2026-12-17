// Run with React 18, react-test-renderer 18 and esbuild available.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const React = require('react');
const { create, act } = require('react-test-renderer');
const { transformSync } = require('esbuild');
const path = require('node:path');
const source = readFileSync(path.join(__dirname,'../src/pages/client/Timecards.jsx'),'utf8');
const code = transformSync(source,{loader:'jsx',format:'cjs'}).code;
const profile = { id:'one', role:'client', client_id:1, tenant_id:'A', is_client_approver:true };
const toast = [], calls = [];
let response, fail = false;
const row = { id:'11', version:'3', clientStatus:'Submitted', candidateName:'Worker' };
const supabase = { async rpc(name, args) {
  calls.push([name,args]);
  if (name==='client_time_queue') return fail ? {error:true} : {data:[row]};
  assert.equal(name,'decide_client_time');
  return {data:response};
}};
function Table({columns,rows}) {
  return rows.length ? columns.at(-1).render(null,rows[0]) : null;
}
const mocks = {
  react:React, '@/context/AuthContext.jsx':{useAuth:()=>({role:'client',profile})},
  '@/lib/supabase':{supabase}, '@/lib/capabilities':{useCapabilities:()=>({hasCapability:()=>true})},
  '@/components/table/DataTable.jsx':Table, '@/components/ui':{Empty:'empty',AccessDenied:'denied'},
  '@/components/ui/ToastProvider.jsx':{useToasts:()=>({addToast:t=>toast.push(t)})},
};
const mod = {};
new Function('require','module',code)(key=>mocks[key],mod);
(async()=>{
  let app;
  const page = ()=>React.createElement(mod.exports.default);
  await act(async()=>{app=create(page())});
  const approve = ()=>app.root.findAllByType('button')[0].props.onClick;
  response=null;
  await act(async()=>{const click=approve(); click(); click()});
  assert.equal(toast.at(-1).type,'error');
  assert.equal(calls.filter(([n])=>n==='decide_client_time').length,1);
  assert.deepEqual(calls[1][1],{sheet:'11',seen:'3',decision:'Approved',note:''});
  response='11';
  await act(async()=>{await approve()()});
  assert.equal(toast.at(-1).type,'success');
  fail=true; profile.id='two';
  await act(async()=>{app.update(page())});
  assert.equal(app.root.findAllByType(Table).length,0);
  assert.equal(app.root.findByType('button').children[0],'Retry');
  profile.role='admin';
  await act(async()=>{app.update(page())});
  assert.ok(app.root.findByType('denied'));
  app.unmount();
  console.log('PASS duplicate clicks, stale decision, confirmed save, failed load, presenter isolation');
})().catch(e=>{console.error(e); process.exitCode=1});
