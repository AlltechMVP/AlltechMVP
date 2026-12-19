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
