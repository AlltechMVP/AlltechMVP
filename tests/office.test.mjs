import test from 'node:test';
import assert from 'node:assert/strict';
import {checkAccount,duplicateContact,saveOffice,readOffice} from '../src/lib/office.js';
const contact={supabaseContactId:4,clientId:2,email:'test@example.test'};
test('account decision contact must be on this company',()=>{
  const plan={owner:'a@example.test',summary:' ',priority:'Standard',contact:'4'};
  assert.throws(()=>checkAccount(plan,[contact],1));
  assert.equal(checkAccount(plan,[contact],2).summary,'');
  assert.ok(duplicateContact([contact],{email:'TEST@example.test '}));
});
test('wrong scope and stale receipts fail closed',async()=>{
  const db={rpc:async()=>({data:[{kind:'account',scope:3}]})};
  await assert.rejects(readOffice(db,'account',2));
  await assert.rejects(saveOffice(db,'account',2,'x',0,{}));
});
import {dealBody,pipelineTotals} from '../src/lib/office.js';
test('unknown billings remain distinct and closed deals leave open totals',()=>{
  const d={title:'Second shift',owner:'me@example.test',stage:'Proposal',next:'Call',due:'2027-01-11',value:'234.56'};
  assert.throws(()=>dealBody({...d,due:''}));
  assert.throws(()=>dealBody({...d,stage:'Lost',outcome:''}));
  const rows=[d,{...d,value:''},{...d,stage:'Won',outcome:'Signed'}].map(x=>({body:dealBody(x)}));
  assert.deepEqual(pipelineTotals(rows),{open:2,unknown:1,weekly:23456});
  assert.equal(rows[2].body.due,'');
});
import {followQueue,setTaskStatus} from '../src/lib/followQueue.js';
test('actions leave the queue after completion, closure and interview advancement',()=>{
 const inputs={companies:[{id:'org',supabaseClientId:3,name:'Firm'}],
 tasks:[{id:1,clientId:3,dueDate:'2020-01-02',title:'Call'}],
 deals:[{id:2,scope:3,body:{stage:'Discovery',due:'2099-01-01'}}],
 apps:[{id:3,status:'Interview',history:[{followUpAt:'2023-12-12T12:00Z'}]}]};
 const rows=followQueue(inputs);
 assert.deepEqual(rows.map(r=>r.bucket),['Overdue','Overdue','Upcoming']);
 inputs.tasks[0].done=true;inputs.deals[0].body.stage='Lost';inputs.apps[0].status='Hired';
 assert.equal(followQueue(inputs).length,0);
});
test('stale task does not report completion',async()=>{
 const db={from(){return this},update(){return this},eq(){return this},select(){return this},maybeSingle:async()=>({data:null})};
 await assert.rejects(setTaskStatus(db,{supabaseFollowUpId:3,updatedAt:'now'}),/changed/);
});
import {outreachBody} from '../src/lib/office.js';
test('multiple interactions retain independent open tasks on the right application',()=>{
 const app={id:4,candidateId:'A',jobId:5,name:'Pat'};
 const form={channel:'Phone',direction:'Inbound',note:'Confirmed',owner:'a@example.test',next:'Verify',due:'2027-01-02'};
 assert.throws(()=>outreachBody({...form,due:''},app));
 const body=outreachBody(form,app);
 const outreach=[1,2].map(id=>({id,scope:4,body:{...body}}));
 assert.equal(followQueue({apps:[app],outreach}).length,2);
 outreach[0].body.done=true;
 assert.equal(followQueue({apps:[app],outreach}).length,1);
 assert.equal(followQueue({apps:[{...app,jobId:6}],outreach}).length,0);
});
