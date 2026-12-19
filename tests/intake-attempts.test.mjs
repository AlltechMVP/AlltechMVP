import test from 'node:test';
import assert from 'node:assert/strict';
import {attemptPayload,submitAttempt} from '../src/lib/intakeAttempts.js';
const form={name:'Sample One',email:'one@example.test',answer:'AM'};
test('new submissions preserve changed answers separately',()=>{
  const a=attemptPayload(form,1,'first');
  const b=attemptPayload({...form,answer:'PM'},1,'second');
  assert.equal(a.answers.answer,'AM');
  assert.equal(b.answers.answer,'PM');
  assert.throws(()=>attemptPayload({...form,answer:'x'.repeat(501)},1,'test'));
});
test('only a matching receipt confirms an attempt',async()=>{
  const p=attemptPayload(form,1,'first');
  const db={rpc:async()=>({data:{id:'abc',job:1,request_id:'first'}})};
  await assert.rejects(submitAttempt(db,{...p,job:2}));
  await assert.rejects(submitAttempt(db,{...p,request_id:'second'}));
  assert.equal((await submitAttempt(db,p)).id,'abc');
});
