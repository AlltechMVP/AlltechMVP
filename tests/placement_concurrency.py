"""Run against a fresh local PostgreSQL cluster with psycopg 3. Uses PGPORT."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from time import sleep
from uuid import uuid4
import psycopg

name = 'fixture_' + uuid4().hex
def connect(db=name):
    return psycopg.connect(host='127.0.0.1', dbname=db, autocommit=True)

admin = connect('postgres')
admin.execute('create database '+name)
created = False
try:
    admin.execute('create role authenticated')
    created = True
    db = connect()
    db.execute("""
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$select md5(current_setting('fixture.user'))::uuid$$;
      create table profiles(id uuid primary key, tenant_id text,role text);
      create table jobs(id bigint primary key,tenant_id text,status text);
      create table applications(id bigint primary key,tenant_id text,candidate_id uuid,job_id bigint,
        status text,updated_at timestamptz,client_decision text,history jsonb);
      create table assignments(id bigint generated always as identity primary key,tenant_id text,
        candidate_id uuid,job_id bigint,start_date date,pay_rate numeric,bill_rate numeric,status text,
        legacy_id text,updated_at timestamptz);
      grant usage on schema auth to authenticated;
      grant select on profiles to authenticated;
      grant select,insert,update on jobs,applications,assignments to authenticated;
      insert into profiles values (md5('one')::uuid,'A','recruiter'),(md5('two')::uuid,'A','recruiter'),
        (md5('other')::uuid,'B','admin'),(md5('client')::uuid,'A','client');
      insert into jobs values (1,'A','Open'),(2,'A','Open');
      insert into applications select n,'A',md5('person')::uuid,n,'Hired','2026-12-01Z',null,'[]'
        from generate_series(1,2) n;
      set alltech.disposable_fixture='yes';
    """)
    db.execute(Path(__file__).with_name('place-hired.sql').read_text())
    def staff(user):
        c=connect()
        c.execute('set role authenticated')
        c.execute("select set_config('fixture.user',%s,false)",(user,))
        c.execute("set statement_timeout='5s'")
        return c
    def place(c,rate=20,job=1,seen='2026-12-01Z'):
        return c.execute("select place_hired_application(%s,md5('person')::uuid,%s,%s,'2027-01-01',%s,30)",
                         (job,job,seen,rate)).fetchone()[0]
    def denied(c,reason,**kw):
        try:
            place(c,**kw)
        except psycopg.Error as err:
            assert reason in str(err), err
            return
        raise AssertionError('unexpected placement')
    one,two=staff('one'),staff('two')
    denied(staff('client'),'access')
    denied(staff('other'),'unavailable')
    denied(one,'terms',rate=-1)
    denied(one,'Stale',seen='2025-01-01Z')
    db.execute("update jobs set status='Closed' where id=1")
    denied(one,'Order unavailable')
    db.execute("update jobs set status='Open' where id=1")
    db.execute("""create function block_change() returns trigger language plpgsql as $$
        begin raise exception 'forced rollback'; end $$;
        create trigger stop before update on applications for each row execute function block_change()""")
    denied(one,'forced rollback')
    assert db.execute('select count(*) from assignments').fetchone()==(0,)
    db.execute('drop trigger stop on applications')
    one.execute('begin')
    first=place(one)
    with ThreadPoolExecutor(1) as pool:
        retry=pool.submit(place,two)
        try:
            for _ in range(100):
                if db.execute('select cardinality(pg_blocking_pids(%s))',(two.info.backend_pid,)).fetchone()[0]: break
                sleep(.01)
            else: raise AssertionError('no contention observed')
        finally: one.execute('commit')
        assert first==retry.result()
    denied(two,'conflict',rate=22)
    assert db.execute('select count(*) from assignments').fetchone()==(1,)
    assert db.execute('select status,jsonb_array_length(history) from applications order by id').fetchall()==[
        ('Active Assignment',1),('Hired',0)]
    assert place(two,job=2)['assignment_id']!=first['assignment_id']
    assert db.execute("select count(*) from assignments where status='Active'").fetchone()==(2,)
    print('PASS role, agency, terms, closed job, stale version, rollback, lock contention, replay, conflict, independent orders')
finally:
    admin.execute('drop database '+name+' with (force)')
    if created: admin.execute('drop role authenticated')
    admin.close()
