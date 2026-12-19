import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDocuments} from '../src/lib/documents.js';
import {blockers} from '../src/lib/readiness.js';
const docs=[{label:'Badge',through:'2027-01-01'},{label:'Training',through:'2026-12-31'}];
test('independent document dates and inclusive clearance',()=>{
  assert.equal(validateDocuments(docs),'2026-12-31');
  const record={site:true,packet:true,documents:docs};
  assert.deepEqual(blockers(record,'2027-01-01'),['Training · Expired before required date']);
  assert.equal(validateDocuments([docs[0],{label:'Training',through:''}]),null);
});
test('saved requirements cannot be dropped, renamed or silently duplicated',()=>{
  assert.throws(()=>validateDocuments([docs[0]],docs));
  assert.throws(()=>validateDocuments([docs[0],{label:' badge '}]));
  assert.throws(()=>validateDocuments([{label:'Site',through:'2027-02-29'}]));
});
import {renewalItems} from '../src/lib/readiness.js';
test('renewals distinguish current work from future site requirements',()=>{
  const now=new Date('2026-12-24T19:00Z');
  const row={status:'Scheduled',history:[{zone:'America/Chicago',instant:'2027-01-02T03:00Z'}]};
  const r={packet:true,site:true,documents:docs};
  assert.deepEqual(renewalItems(row,r,now).map(x=>x.level),[1,0]);
  assert.deepEqual(renewalItems({...row,status:'Active Assignment'},r,now).map(x=>x.level),[1]);
  assert.equal(renewalItems(row,null,now)[0].level,0);
});
