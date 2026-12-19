import test from 'node:test';
import assert from 'node:assert/strict';
import {review,blockers} from '../src/lib/readiness.js';
test('review defaults to blocked and retains worker gaps',()=>{
  assert.ok(blockers(null).length);
  assert.equal(blockers({packet:true,site:false,missing:['Orientation']}).length,2);
  assert.deepEqual(blockers({packet:true,site:true,missing:[]}),[]);
});
test('reject missing and mismatched review receipts',async()=>{
  for(const data of [null,{application:2,revision:1,missing:[]},{application:1,revision:1}]){
    await assert.rejects(review({rpc:async()=>({data})},{id:1}),/unavailable/);
  }
});
import {expiry,siteDate} from '../src/lib/readiness.js';
test('expiry is inclusive at the site, not at the browser',()=>{
  const at=new Date('2027-01-02T04:30:00Z');
  assert.equal(siteDate('America/Chicago',at),'2027-01-01');
  const r={packet:true,site:true,through:'2027-01-01'};
  assert.deepEqual(blockers(r,'2027-01-01'),[]);
  assert.equal(expiry(r,'2026-12-26'),'Renew soon');
  assert.equal(blockers(r,'2027-01-02').length,1);
  assert.equal(blockers({...r,through:null},'2027-01-01').length,1);
});
import {transition} from '../src/lib/placement.js';
test('absence needs evidence and cannot silently become a cancellation',async()=>{
  const row={id:1,status:'Scheduled',history:[{assignmentId:2}]};
  await assert.rejects(transition({},row,'NoShow',{reason:' '}),/reason/);
  const db={rpc:async()=>({data:{application_id:1,assignment_id:2,status:'Hired'}})};
  await assert.rejects(transition(db,row,'NoShow',{reason:'Site confirmed'}),/unconfirmed/);
});
