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
      create table jobs(id bigint primary key,tenant_id text,status text,openings int default 1);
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
      insert into applications values (3,'A',md5('second')::uuid,1,'Hired','2026-12-01Z',null,'[]');
      set alltech.disposable_fixture='yes';
    """)
    db.execute(Path(__file__).with_name('place-hired.sql').read_text())
    def staff(user):
        c=connect()
        c.execute('set role authenticated')
        c.execute("select set_config('fixture.user',%s,false)",(user,))
        c.execute("set statement_timeout='5s'")
        return c
    def place(c,rate=20,job=1,seen='2026-12-01Z',second=False,cleared=True,past=False,replaces=None):
        day='2020-01-06' if past else '2099-01-05'
        return c.execute('''select place_hired_application(%s,md5(%s)::uuid,%s,%s,%s,%s,30,%s,'America/Chicago',%s,%s)''',
            (3 if second else job,'second' if second else 'person',job,seen,day,rate,day+' 07:00-06',cleared,replaces)).fetchone()[0]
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
    denied(one,'Incomplete')
    def review(c,n=1,rev=0,site=True,through='2100-01-01',other='2100-01-01'):
        return c.execute("select placement_review(%s,md5(%s)::uuid,%s,%s,true,%s,null,jsonb_build_array(jsonb_build_object('label','Site','through',%s::text),jsonb_build_object('label','Badge','through',%s::text)))",
          (n,'second' if n==3 else 'person',2 if n==2 else 1,rev,site,through,other)).fetchone()[0]
    for user in ['other','client']:
        try: review(staff(user))
        except psycopg.Error as exc: assert 'unavailable' in str(exc)
        else: raise AssertionError('unexpected review access')
    assert review(one)['revision']==1
    try: review(two)
    except psycopg.Error as exc: assert 'Stale' in str(exc)
    else: raise AssertionError('stale review')
    denied(one,'Incomplete',job=2)
    review(one,2,through='2020-01-06')
    denied(one,'Incomplete',job=2,past=True)
    assert review(one,2,1,other='')['through'] is None
    denied(one,'Incomplete',job=2,past=True)
    assert review(one,2,2,other='2020-01-02')['through']=='2020-01-02'
    denied(one,'Incomplete',job=2,past=True)
    review(one,2,3)
    review(two,3)
    db.execute("insert into worker_requirements values ('A',md5('person')::uuid,'Orientation',false)")
    denied(one,'Incomplete')
    db.execute("update worker_requirements set done=true")
    db.execute("""create function block_change() returns trigger language plpgsql as $$
        begin raise exception 'forced rollback'; end $$;
        create trigger stop before update on applications for each row execute function block_change()""")
    denied(one,'forced rollback')
    assert db.execute('select count(*) from assignments').fetchone()==(0,)
    db.execute('drop trigger stop on applications')
    one.execute('begin')
    first=place(one)
    def contend(fn, *args, **kw):
        with ThreadPoolExecutor(1) as pool:
            retry=pool.submit(fn,*args,**kw)
            try:
                for _ in range(100):
                    if db.execute('select cardinality(pg_blocking_pids(%s))',(two.info.backend_pid,)).fetchone()[0]: break
                    sleep(.01)
                else: raise AssertionError('no contention observed')
            finally: one.execute('commit')
            return retry.result()
    assert first==contend(place,two)
    denied(two,'conflict',rate=22)
    assert db.execute('select count(*) from assignments').fetchone()==(1,)
    assert db.execute('select status,jsonb_array_length(history) from applications order by id').fetchall()==[
        ('Scheduled',1),('Hired',0),('Hired',0)]
    def change(c,receipt,op='Start',reason=None,cleared=True):
        return c.execute('''select change_scheduled_placement(%s,md5('person')::uuid,%s,%s,%s,%s,%s,%s)''',
            (receipt['application_id'],receipt['application_id'],receipt['updated_at'],receipt['assignment_id'],op,reason,cleared)).fetchone()[0]
    def refuses(msg,*args,**kw):
        try: change(*args,**kw)
        except psycopg.Error as err:
            assert msg in str(err),err
            return
        raise AssertionError('unexpected transition')
    review(one,1,1,False)
    refuses('Incomplete',one,first)
    review(one,1,2,through='2020-01-01')
    refuses('Incomplete',one,first)
    review(one,1,3)
    refuses('Too early',one,first)
    refuses('access',staff('client'),first)
    refuses('unavailable',staff('other'),first)
    refuses('Reason required',two,first,'CancelSeat')
    cancel=change(two,first,'CancelSeat','Changed start',False)
    assert cancel==change(two,first,'CancelSeat','Changed start',False)
    assert len(cancel['history'])==2 and cancel['status']=='Hired'
    denied(two,'Clearance',second=True,cleared=False)
    one.execute('begin')
    reserved=place(one,seen=cancel['updated_at'])
    contend(denied,two,'Full',second=True)
    assert db.execute("select count(*) filter(where status='Scheduled'),count(*) filter(where status='Active') from assignments").fetchone()==(1,0)
    refuses('Wrong reservation',one,first,'CancelSeat','Changed start',False)
    refuses('Too early',one,reserved,'NoShow','Site checked',False)
    released=change(two,reserved,'CancelSeat','Move date',False)
    due=place(one,seen=released['updated_at'],past=True)
    refuses('Reason required',two,due,'NoShow','  ',False)
    one.execute('begin')
    absent=change(one,due,'NoShow','Site checked',False)
    contend(refuses,'Stale',two,due)
    assert absent==change(two,due,'NoShow','Site checked',False)
    assert absent['status']=='No-show'
    assert db.execute("select count(*) from assignments where job_id=1 and status in ('Scheduled','Active')").fetchone()==(0,)
    denied(one,'Replacement unavailable',job=2,replaces=absent['assignment_id'])
    denied(two,'Replacement unavailable',second=True,replaces=cancel['assignment_id'])
    replacement=place(two,second=True,replaces=absent['assignment_id'])
    assert replacement['history'][-1]['replaces']==absent['assignment_id']
    assert place(two,second=True,replaces=absent['assignment_id'])==replacement
    assert db.execute("select status from applications where id=1").fetchone()==('No-show',)
    second=place(two,job=2,past=True)
    refuses('Not cleared',one,second,cleared=False)
    started=change(two,second)
    assert started==change(two,second) and started['status']=='Active Assignment'
    assert db.execute("select count(*) from assignments where status='Active'").fetchone()==(1,)
    assert db.execute("select status from applications where id=3").fetchone()==('Scheduled',)
    assert review(one,2,4,through='2020-01-01')['revision']==5
    assert db.execute("select status from applications where id=2").fetchone()==('Active Assignment',)
    refuses('Reason required',one,started,'End','',False)
    ended=change(one,started,'End','Order complete',False)
    assert ended==change(two,started,'End','Order complete',False)
    assert ended['status']=='Assignment Ended' and ended['history'][-1]['endDate']
    assert db.execute("select status,end_date=(now() at time zone 'America/Chicago')::date from assignments where job_id=2").fetchone()==('Ended',True)
    assert db.execute("select count(*) from assignments where status='Scheduled'").fetchone()==(1,)
    import intake_cases
    intake_cases.run(db,staff)
    import office_cases
    office_cases.run(db,staff)
    print('PASS end date, replay and independent assignment')
    print('PASS scopes, rollback, duplicate replay, last seat contention, early start, clearance, cancel, rebook, start')

finally:
    admin.execute('drop database '+name+' with (force)')
    if created: admin.execute('drop role authenticated')
    admin.close()
