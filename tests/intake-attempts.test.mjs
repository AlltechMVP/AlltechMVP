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
import {signals,proposal,recordDecision} from '../src/lib/intakeAttempts.js';
test('a shared phone permits a separate person but never selects a match',()=>{
  const signal=signals({phone:'+1 555 012 3456',email:'a@test.com'},{phone:'5550123456',email:'b@test.com'});
  assert.equal(signal,'Phone only');
  const t={id:'test',events:[],matches:[{id:'x',signal}]};
  assert.throws(()=>proposal(t,'','Compared names'));
  assert.equal(proposal(t,'new','Different people').operation,'Create');
  assert.equal(proposal(t,'x','Verified').person,'x');
  t.matches[0].signal='Email';
  assert.throws(()=>proposal(t,'new','Duplicate'));
});
test('confirmation refuses a stale revision',async()=>{
  await assert.rejects(recordDecision({rpc:async()=>({data:{id:'a',revision:1,operation:'Link'}})},
    {attempt:'a',revision:1,operation:'Link'}),/unconfirmed/);
});
