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
