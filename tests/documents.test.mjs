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
