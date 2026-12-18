import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stepPatch,saveStep,place} from '../src/lib/recruitingStep.js';

const at=new Date('2026-12-18T00:00Z');
const row={id:9,candidateId:'abc',jobId:8,status:'Submitted',history:[],updatedAt:at.toISOString()};
const times={interview:'2027-01-02T18:00Z',follow:'2027-01-03T18:00Z'};
const step=(to,fields={},r=row)=>stepPatch(r,to,fields,'operator',['Interview','Rejected','Hired'],at);

test('interview preserves actor, times and previous events',()=>{
  const first=step('Interview',times);
  assert.ok(first.updated_at>row.updatedAt);
  const second=step('Interview',{...times,interview:'2027-01-02T19:00Z'},{...row,...first});
  assert.equal(second.history.length,2);
  assert.equal(first.history.length,1);
  assert.equal(second.history[1].by,'operator');
  assert.equal(second.history[1].followUpAt,'2027-01-03T18:00:00.000Z');
  assert.equal(row.history.length,0);
});
test('invalid dates, blank rejection and unauthorized transitions fail',()=>{
  assert.throws(()=>step('Interview',{}),/future/);
  assert.throws(()=>step('Interview',{...times,follow:times.interview}),/after/);
  assert.throws(()=>step('Rejected',{reason:' '}),/reason/);
  assert.throws(()=>step('Reviewed'),/unavailable/);
  assert.throws(()=>step('Hired',{}, {...row,clientDecision:'Rejected'}),/client rejection/);
});
test('reopening retains rejection history and resubmission retires prior feedback',()=>{
  const rejected=step('Rejected',{reason:'Shift conflict'});
  const reopened=stepPatch({...row,...rejected},'Reviewed',{},'staff',['Reviewed'],at);
  assert.equal(reopened.rejected_reason,null);
  assert.equal(reopened.history[0].note,'Shift conflict');
  const sent=stepPatch({...row,...reopened,clientDecision:'Rejected'},'Submitted',{},'staff',['Submitted'],at);
  assert.equal(sent.client_decision,null);
  assert.equal(sent.history.at(-1).previousDecision,'Rejected');
});
test('conditional update refuses stale or denied saves',async()=>{
  const checks={};
  let data=null;
  const db={from(){return this},update(){return this},eq(k,v){checks[k]=v;return this},is(k,v){return this.eq(k,v)},
    select(){return this},maybeSingle(){return {data}}};
  const patch=step('Hired');
  await assert.rejects(saveStep(db,row,patch),/unconfirmed/);
  assert.deepEqual(checks,{id:9,candidate_id:'abc',job_id:8,status:'Submitted',updated_at:row.updatedAt,client_decision:null});
  data={...patch,id:9};
  assert.equal((await saveStep(db,row,patch)).status,'Hired');
});
test('placement requires a hire, valid rates and a matching receipt',async()=>{
  const hire={...row,status:'Hired'};
  const terms={pay:'20',bill:'31.10',start:'2027-01-06'};
  await assert.rejects(place({},row,terms),/hire/);
  await assert.rejects(place({},hire,{...terms,pay:'0'}),/positive/);
  const db={rpc:async()=>({data:{application_id:5,assignment_id:6}})};
  await assert.rejects(place(db,hire,terms),/unconfirmed/);
});
