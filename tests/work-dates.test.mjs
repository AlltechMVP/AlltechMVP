import test from 'node:test';
import assert from 'node:assert/strict';
import {canReport,timeIssue} from '../src/lib/workDates.js';
const dates=Array.from({length:7},(_,i)=>'2026-12-'+(14+i));
const a={status:'Ended',startDate:dates[1],endDate:dates[4]};
test('only active and bounded ended work periods accept reports',()=>{
  for(const status of ['Scheduled','Cancelled','No-show','On Hold'])assert.equal(canReport({...a,status}),false);
  assert.equal(canReport({...a,endDate:null}),false);
  assert.equal(canReport({...a,status:'Active',endDate:null}),true);
});
test('late entry keeps the first and last work date eligible even after expiry',()=>{
  assert.equal(timeIssue({...a,expired:true},dates,[0,8,0,0,4,0,0]),'');
  assert.match(timeIssue(a,dates,[1,0,0,0,0,0,0]),/2026-12-14/);
  assert.match(timeIssue(a,dates,[0,0,0,0,0,0,1]),/2026-12-20/);
});
test('bad hours and incomplete weeks cannot be submitted',()=>{
  for(const h of [25,-1,Infinity,'bad'])assert.ok(timeIssue(a,dates,[0,h,0,0,0,0,0]));
  assert.ok(timeIssue(a,[],[]));
});
