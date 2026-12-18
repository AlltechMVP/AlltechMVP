// React 19, matching react-test-renderer, esbuild
global.IS_REACT_ACT_ENVIRONMENT=true;
const React=require('react');
const {act,create}=require('react-test-renderer');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const mocks={react:React};
function load(filename){
  const source=fs.readFileSync(path.join(__dirname,'..',filename),'utf8');
  const code=require('esbuild').transformSync(source,{format:'cjs',loader:'jsx'}).code;
  const mod={};
  new Function('require','module',code)(key=>mocks[key],mod);
  return mod.exports;
}
mocks['@/lib/profileMatch']=load('src/lib/profileMatch.js');
const {ProfileReview}=load('src/components/ProfileReview.jsx');
(async()=>{
  let app;
  const sent=[];
  const save=async(_,payload)=>{sent.push(payload);throw new Error('Conflict');};
  await act(async()=>{app=create(React.createElement(ProfileReview,{person:{name:'Example'},profile:{},save}))});
  const read=async file=>act(async()=>{await app.root.findByProps({type:'file'}).props.onChange({target:{files:[file]}})});
  await read({name:'bad.txt',size:100001});
  assert.ok(app.root.findByProps({role:'alert'}));
  await read({name:'sample.txt',size:52,text:async()=> 'Synthetic personal text. Forklift. No welding.'});
  assert.equal(sent.length,0);
  const button=app.root.findAllByType('button').find(b=>b.children.join('')==='+ Forklift');
  assert.ok(button);
  assert.equal(app.root.findAllByType('input').find(i=>i.props.type===undefined).props.value,'');
  await act(async()=>button.props.onClick());
  await act(async()=>app.root.findByType('form').props.onSubmit({preventDefault(){}}));
  assert.deepEqual(sent,[{skills:['Forklift'],work_area:'',shifts:[],available_from:null}]);
  assert.equal(app.root.findByProps({role:'alert'}).children[0],'Conflict');
  assert.ok(app.root.findByType('textarea').props.value.includes('Synthetic'));
  await act(async()=>app.unmount());
  console.log('PASS size limit, opt-in suggestion, payload minimization and failed-save recovery');
})().catch(e=>{console.error(e);process.exitCode=1});
