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
