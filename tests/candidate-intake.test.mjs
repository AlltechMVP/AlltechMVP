import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactWarnings, matchesSearch, saveIntake } from '../src/lib/candidateIntake.js';

const form = { name: 'Sam Lane', email: ' Sam_Lane@EXAMPLE.test ', phone: '+1 (212) 555-0123' };
const person = { ...form, email: 'sam_lane@example.test', id: 'worker' };
const req = { requestId: 'new', jobId: 'order', actor: 'staff' };

function fixture(people = []) {
  const tables = { candidates: people, applications: [], jobs: [{ id: 7, legacy_id: 'order', status: 'Open' }] };
  const fail = {};
  return { tables, fail, from(table) {
    let insert;
    const filters = [];
    return {
      select() { return this; },
      insert([value]) { insert = value; return this; },
      eq(key,value) { filters.push(r => String(r[key]) === String(value)); return this; },
      ilike(key,value) {
        assert.ok(value.includes('\\_'));
        filters.push(r => r[key].toLowerCase() === value.replaceAll('\\','')); return this;
      },
      limit(count) {
        if (fail[table] === 'read') return { error: true };
        return { data: tables[table].filter(r => filters.every(f => f(r))).slice(0,count) };
      },
      single() {
        if (!insert) return { data: this.limit(1).data?.[0] };
        if (fail[table] === 'write') return { error: true };
        if (table === 'applications' && tables.applications.some(r =>
          r.candidate_id === insert.candidate_id && r.job_id === insert.job_id)) return { error: { code: '23505' } };
        const data = { id: 'receipt', ...insert };
        tables[table].push(data);
        return fail[table] === 'dropped' ? {error:true} : {data};
      },
    };
  }};
}

test('search handles country prefixes, punctuation and whitespace', () => {
  for (const q of ['2125550123','(212) 555-0123',' SAM   lane ','@example']) assert.ok(matchesSearch(person,q));
  assert.equal(matchesSearch(person,'555other'),false);
});

test('phone warning is advisory and order mirrors collapse', () => {
  const rows = contactWarnings([person,{...person,id:'mirror'}],{...form,email:'different@test.dev'});
  assert.deepEqual(rows.map(r=>r.reason),['Phone']);
  assert.equal(contactWarnings([person],{email:'',phone:'0123'}).length,0);
});

test('existing person requires confirmation and preserves contact data',async()=>{
  const db=fixture([person]);
  const input={...form,phone:'changed'};
  assert.equal((await saveIntake(db,input,req)).review.id,'worker');
  assert.equal(db.tables.applications.length,0);
  const saved=await saveIntake(db,input,{...req,confirmedId:'worker'});
  assert.equal(saved.person.phone,person.phone);
  assert.equal(saved.application.status,'Applied');
  assert.equal(saved.application.history[0].by,'staff');
});

test('wrong name, ambiguous email and stale choices fail closed',async()=>{
  const db=fixture([person]);
  await assert.rejects(saveIntake(db,{...form,name:'Different'},req),/different name/);
  await assert.rejects(saveIntake(db,form,{...req,selectedId:'old'}),/changed/);
  db.tables.candidates.push({...person,id:'two'});
  await assert.rejects(saveIntake(db,form,req),/conflicting/);
  assert.equal(db.tables.applications.length,0);
});

test('closed order and failed lookup cause no creation',async()=>{
  const db=fixture();
  db.fail.candidates='read';
  await assert.rejects(saveIntake(db,form,req),/lookup failed/);
  db.tables.jobs[0].status='Closed';
  await assert.rejects(saveIntake(db,form,req),/open/);
  assert.equal(db.tables.candidates.length,0);
});

test('talent pool save survives a dropped receipt',async()=>{
  const db=fixture();
  db.fail.candidates='dropped';
  const pool={requestId:'new'};
  await assert.rejects(saveIntake(db,form,pool),/unconfirmed/);
  assert.equal((await saveIntake(db,form,pool)).person.id,'new');
  assert.equal(db.tables.candidates.length,1);
  assert.equal(db.tables.applications.length,0);
});

test('failed application lookup and failed insert never claim success',async()=>{
  const db=fixture();
  for(const phase of ['read','write']){
    db.fail.applications=phase;
    await assert.rejects(saveIntake(db,form,req),/Candidate saved/);
    assert.equal(db.tables.applications.length,0);
  }
  delete db.fail.applications;
  await saveIntake(db,form,req);
  assert.equal(db.tables.candidates.length,1);
  assert.equal(db.tables.applications.length,1);
});

test('lost receipt retry preserves interview and history',async()=>{
  const db=fixture();
  db.fail.applications='dropped';
  await assert.rejects(saveIntake(db,form,req),/unconfirmed/);
  db.tables.applications[0].status='Interview';
  const before=structuredClone(db.tables);
  const result=await saveIntake(db,form,req);
  assert.equal(result.alreadySubmitted,true);
  assert.deepEqual(db.tables,before);
});

test('same person concurrent add resolves unique application conflict',async()=>{
  const db=fixture([person]);
  const saves=await Promise.all([1,2].map(()=>saveIntake(db,form,{...req,selectedId:person.id})));
  assert.equal(saves.filter(r=>r.alreadySubmitted).length,1);
  assert.equal(db.tables.applications.length,1);
});
