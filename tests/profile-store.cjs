// Run with @electric-sql/pglite installed in a disposable Node environment.
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

(async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role authenticated;
      create role anon;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$select current_setting('fixture.actor')::uuid$$;
      grant usage on schema auth to authenticated;
      create table profiles(id uuid primary key,tenant_id text,role text);
      create table candidates(id uuid primary key);
      grant select on profiles to authenticated;
      insert into candidates values (md5('worker')::uuid);
      insert into profiles values (md5('one')::uuid,'A','recruiter'),(md5('two')::uuid,'B','admin'),
        (md5('client')::uuid,'A','client'),(md5('worker')::uuid,'A','candidate'),
        (md5('peer')::uuid,'A','recruiter');
      set alltech.disposable_fixture='yes';
    `);
    await db.exec(readFileSync(path.join(__dirname,'profile-store.sql'),'utf8'));
    await db.exec(`
      insert into candidate_matching_profiles(tenant_id,candidate_id)
        values ('A',md5('worker')::uuid),('B',md5('worker')::uuid);
      set role authenticated;
    `);
    const actor = async name => db.query("select set_config('fixture.actor',md5($1),false)",[name]);
    const read = async () => (await db.query('select tenant_id,skills,version from candidate_matching_profiles')).rows;
    const write = async () => (await db.query("update candidate_matching_profiles set skills=array['Welding'] where version=0 returning version")).rows;
    await actor('one');
    assert.deepEqual(await write(),[{version:1}]);
    await actor('peer');
    assert.deepEqual(await write(),[]);
    assert.deepEqual(await read(),[{tenant_id:'A',skills:['Welding'],version:1}]);
    await assert.rejects(db.exec("update candidate_matching_profiles set version=9"),/permission denied/);
    await assert.rejects(db.exec("update candidate_matching_profiles set shifts=array['Imaginary']"),/constraint/);
    await assert.rejects(db.exec("update candidate_matching_profiles set tenant_id='B'"),/permission denied/);
    await assert.rejects(db.exec("delete from profile_audit.revisions"),/permission denied/);
    for (const user of ['client','worker','unknown']) {
      await actor(user);
      assert.deepEqual(await read(),[]);
      assert.deepEqual(await write(),[]);
    }
    await actor('two');
    assert.deepEqual(await read(),[{tenant_id:'B',skills:[],version:0}]);
    await db.exec('reset role');
    assert.deepEqual((await db.query("select actor=md5('one')::uuid as expected,fields from profile_audit.revisions")).rows,
      [{expected:true,fields:['skills']}]);
    console.log('PASS agency isolation, stale edits, roles, validation, rollback and field audit');
  } finally { await db.close(); }
})().catch(e=>{console.error(e.message);process.exitCode=1});
