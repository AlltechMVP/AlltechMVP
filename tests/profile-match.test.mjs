import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareProfile, profilePayload, saveProfile, skillsOf, suggestSkills } from '../src/lib/profileMatch.js';

test('suggestions use whole words, not substrings or obvious negation',()=>{
  assert.deepEqual(suggestSkills('Excellent team player. No welding experience. MySQL'),[]);
  assert.deepEqual(suggestSkills('Fork-lift, forklift. Order picker. Excel.'),['Forklift','Order picking','Excel']);
});
test('custom skills survive, aliases collapse',()=>{
  assert.deepEqual(skillsOf('RF scanning, rf scanner, TIG, tig, C++'),['RF scanner','TIG','C++']);
});
test('profile payload excludes raw text and unrelated fields',()=>{
  assert.deepEqual(profilePayload({skills:'Assembly',area:' Central ',shifts:['Night','Other'],date:'',resume:'sensitive',email:'test'}),
    {skills:['Assembly'],work_area:'Central',shifts:['Night'],available_from:null});
  assert.throws(()=>profilePayload({skills:'a'.repeat(61),area:'',shifts:[]}),/40 skills/);
});
const criteria={skills:'Forklift, Welding',location:'West',start:'2027-02-01',shift:'Night'};
test('unknown data is pending verification',()=>{
  assert.deepEqual(compareProfile(undefined,criteria),{matched:[],verify:['Forklift','Welding'],
    checks:['Work area unknown','Confirm night shift','Start date unknown']});
});
test('comparison shows why a follow-up is needed and ignores personal details',()=>{
  const profile={skills:['Forklift'],work_area:'East',available_from:'2027-02-02',shifts:['Day']};
  const result=compareProfile(profile,criteria);
  assert.deepEqual(result,{matched:['Forklift'],verify:['Welding'],checks:['Confirm commute from East','Confirm night shift','Available later · 2027-02-02']});
  assert.deepEqual(compareProfile({...profile,name:'Someone',age:42,email:'test'},criteria),result);
});
test('requested start date is inclusive',()=>{
  assert.deepEqual(compareProfile({skills:['Welding'],work_area:'west',available_from:criteria.start,shifts:['Night']},criteria).checks,
    ['Same work area','Night shift listed','Available by start date']);
});
test('save requires matching candidate, agency and next revision',async()=>{
  const current={candidate_id:'worker',tenant_id:'A',version:3};
  let response=null;
  const db={from(){return this},update(){return this},eq(k,v){assert.equal(current[k],v);return this},select(){return this},maybeSingle(){return {data:response}}};
  for(const value of [null,current,{...current,tenant_id:'B',version:4},{...current,candidate_id:'other',version:4}]){
    response=value;
    await assert.rejects(saveProfile(db,current,{}),/unconfirmed/);
  }
  response={...current,version:4};
  assert.equal((await saveProfile(db,current,{})).version,4);
});
