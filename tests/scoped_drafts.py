"""Run with psycopg 3 on a disposable local PostgreSQL cluster with CREATEDB/CREATEROLE.
Uses libpq PGPORT, PGUSER and PGPASSWORD. Never connects to a hosted project.
"""
import json
import uuid
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import psycopg

db = 'draft_test_' + uuid.uuid4().hex
def connect(name=db):
    return psycopg.connect(host="127.0.0.1", dbname=name, autocommit=True)

admin = connect('postgres')
admin.execute('CREATE DATABASE ' + db)
created_roles = []
try:
    for role in ['authenticated', 'anon']:
        if not admin.execute('select 1 from pg_roles where rolname=%s', (role,)).fetchone():
            admin.execute('create role ' + role)
            created_roles.append(role)
    root = connect()
    root.execute("""
    create schema auth;
    create function auth.uid() returns uuid language sql as
      'select current_setting(''test.actor'')::uuid';
    create table profiles(id uuid primary key, role text, tenant_id text);
    create table clients(id bigint primary key, tenant_id text);
    create table assignments(id bigint primary key,job_id bigint, candidate_id uuid, bill_rate numeric,tenant_id text);
    create table jobs(id bigint primary key, client_id bigint, rate numeric, tenant_id text);
    create table invoices(id bigint generated always as identity primary key, client_id bigint,
      invoice_number text unique, issued_at date,due_date date,total numeric,amount_paid numeric,
      balance_due numeric,status text,line_items jsonb,legacy_id text unique,tenant_id text);
    create table timesheets(id bigint primary key, legacy_id text unique, assignment_id bigint, candidate_id uuid,
      hours_mon numeric,hours_tue numeric,hours_wed numeric,hours_thu numeric,hours_fri numeric,
      hours_sat numeric,hours_sun numeric,status text,payroll_status text,tenant_id text,
      invoice_id bigint references invoices(id),updated_at timestamptz);
    grant usage on schema auth,public to authenticated;
    grant select,insert,update on all tables in schema public to authenticated;
    insert into clients values (1,'A'),(2,'B');
    insert into jobs values (1,1,30,'A');
    insert into assignments values (1,1,gen_random_uuid(),null,'A');
    insert into timesheets select n, 't'||n,1,candidate_id,8,0,0,0,0,0,0,'Approved','Paid','A',null,now()
      from assignments cross join generate_series(1,8) n;
    """)
    root.execute((Path(__file__).resolve().parents[1] /
                  'supabase/migrations/20261217002327_atomic_payroll_drafts.sql').read_text())
    def actor(role, tenant='A'):
        uid = uuid.uuid4()
        root.execute("insert into profiles values (%s,%s,%s)", (uid,role,tenant))
        c = connect()
        c.execute("set role authenticated")
        c.execute("select set_config('test.actor',%s,false)", (str(uid),))
        c.execute("set statement_timeout='5s'")
        return c

    root.execute("""
    alter table profiles add client_id bigint, add is_client_approver boolean default false;
    alter table timesheets add client_approval_status text, add approver_note text, add week_ending date,
      add approved_at timestamptz, add submitted_at timestamptz, add payroll_ready_at timestamptz,
      add client_decided_at timestamptz;
    alter table jobs add title text default 'Picker';
    create table candidates(id uuid primary key, name text);
    grant select on candidates to authenticated;
    create table payments(tenant_id text, client_id bigint, invoice_id bigint);
    create table timecards(tenant_id text, assignment_id bigint);
    insert into timecards values ('A',1);
    grant select,insert,update,delete on payments,timecards to authenticated;
    do $$ declare t text; begin
      foreach t in array array['profiles','timesheets','jobs','assignments','invoices','payments','timecards'] loop
        execute format('create policy legacy on %I for all to authenticated using (true) with check (true)',t);
      end loop;
    end $$;
    set alltech.disposable_fixture='yes';
    """)
    base = Path(__file__).resolve().parents[1]
    root.execute((base / 'supabase/rehearsals/20261217011417_protect_staffing_roles.sql').read_text())
    # The fixture owner alone injects stale data for the original rollback tests.
    def inject(statement):
        with root.transaction():
            root.execute('alter table timesheets disable trigger user')
            root.execute(statement)
            root.execute('alter table timesheets enable trigger user')

    def uid(c):
        return c.execute("select auth.uid()").fetchone()[0]
    left, right = actor('candidate'), actor('candidate')
    first, second = actor('client'), actor('client')
    root.execute("update profiles set is_client_approver=true, client_id=1 where role='client'")
    root.execute("""
      insert into assignments values (2,1,gen_random_uuid(),null,'A');
      insert into candidates select candidate_id,'Worker '||id from assignments;
      insert into timesheets(id,legacy_id,assignment_id,candidate_id,hours_mon,status,payroll_status,tenant_id,client_approval_status)
        select id+10,'own'||id,id,candidate_id,4,'Draft','Not Ready','A','Not Submitted' from assignments;
    """)
    def visible(c):
        return [r[0] for r in c.execute('select id from timesheets where id>10 order by id')]
    def denied(c,statement):
        try:
            changed = c.execute(statement).rowcount
        except psycopg.errors.InsufficientPrivilege:
            return
        assert changed == 0, statement
    assert visible(left)==[11,12]
    print('REPRO previous policy exposes both workers within agency')
    with root.transaction():
        root.execute((base / 'tests/assignment-access.sql').read_text())
    created_roles.append('staffing_draft_writer')
    assert visible(left)==[] and visible(first)==[]
    for c, kind, n in [(left,'candidate',1),(right,'candidate',2),(first,'client',1),(second,'client',2)]:
        root.execute("""insert into staffing_scope.assignment_access
          select tenant_id,id,job_id,candidate_id,1,%s,%s from assignments where id=%s""",(uid(c),kind,n))
    assert visible(left)==[11] and visible(right)==[12] and visible(first)==[]
    assert not left.execute('select * from timecards').fetchall()
    denied(left,"update assignments set candidate_id=gen_random_uuid()")
    denied(left,"update staffing_scope.assignment_access set assignment_id=2")
    denied(left,"update timesheets set hours_mon=8 where id=12")
    denied(left,"update timesheets set status='Approved' where id=11")
    denied(left,"update timesheets set payroll_status='Paid' where id=11")
    denied(left,"insert into timesheets(id,assignment_id,candidate_id,tenant_id,status,client_approval_status) select 99,2,candidate_id,'A','Draft','Not Submitted' from assignments where id=2")
    assert left.execute("update timesheets set hours_mon=6 where id=11").rowcount==1
    for c in [left,right]:
        assert c.execute("update timesheets set status='Submitted',client_approval_status='Submitted' where id>10").rowcount==1
    assert visible(first)==[11] and visible(second)==[12]
    root.execute("update profiles set client_id=2 where id=%s",(uid(first),))
    assert visible(first)==[]
    root.execute("update profiles set client_id=1 where id=%s",(uid(first),))
    root.execute("update profiles set tenant_id='B' where id=%s",(uid(left),))
    assert visible(left)==[]
    root.execute("update profiles set tenant_id='A' where id=%s",(uid(left),))
    assert visible(left)==[11]
    denied(actor('sales-rep'),"update timesheets set hours_mon=999 where id=11")
    denied(first,"update timesheets set hours_mon=9 where id=11")
    approve="update timesheets set status='Approved',client_approval_status='Approved' where id=11"
    denied(second,approve)
    root.execute("update staffing_scope.assignment_access set account_id=%s where account_id=%s",(uid(second),uid(first)))
    assert visible(first)==[] and visible(second)==[11,12]
    denied(first,approve)
    root.execute("update profiles set is_client_approver=false where id=%s",(uid(second),))
    assert visible(second)==[]
    root.execute("update profiles set is_client_approver=true where id=%s",(uid(second),))
    def queue(c):
        return dict(c.execute('select id,version from client_time_queue()'))
    def decide(c,n,v,action='Approved',note=''):
        return c.execute("select decide_client_time(%s,%s,%s,%s)",(n,v,action,note)).fetchone()[0]
    assert not queue(first) and not queue(left)
    seen=queue(second)
    assert set(seen)=={'11','12'}
    assert decide(first,11,seen['11']) is None
    assert decide(second,11,'outdated') is None
    peer=connect()
    peer.execute("set role authenticated")
    peer.execute("select set_config('test.actor',%s,false)",(str(uid(second)),))
    with ThreadPoolExecutor(2) as pool:
        answers=list(pool.map(lambda conn: decide(conn,11,seen['11']),[second,peer]))
    assert answers.count('11')==1 and answers.count(None)==1
    peer.close()
    assert decide(second,11,seen['11']) is None
    denied(second,"select decide_client_time(12,'"+seen['12']+"','Rejected','  ')")
    assert decide(second,12,seen['12'],'Rejected','Verify hours')=='12'
    assert root.execute("select actor from staffing_scope.time_history where sheet=11 and new_status='Approved'").fetchall()==[(uid(second),)]
    denied(second,"delete from staffing_scope.time_history")
    print('PASS scoped queue, stale version, rejection reason, immutable decision history')
    denied(second,approve)
    denied(left,"update timesheets set hours_mon=7 where id=11")
    assert left.execute("select status,hours_mon from timesheets where id=11").fetchone()==('Approved',6)
    root.execute("update assignments set candidate_id=gen_random_uuid() where id=2")
    assert visible(right)==[] and visible(second)==[11]
    print('PASS worker isolation, draft edits, submissions, supervisor scope, revocation, replay and reassignment')

    a, b = actor('admin'), actor('backoffice')
    def draft(key,*cards):
        return dict(client_id=1,legacy_id=key,invoice_number='INV-'+key,total=240*len(cards),
                    status='Draft',amount_paid=0,issued_at='2026-12-16',due_date='2027-01-15',
                    line_items=[dict(timesheetId='t'+str(n),rate=30,hours=8,amount=240) for n in cards])
    def save(c,d):
        return c.execute("select public.save_paid_draft(%s::jsonb)", (json.dumps(d),)).fetchone()[0]
    def reject(c,d,reason):
        try:
            save(c,d)
        except psycopg.Error as error:
            assert reason in str(error), str(error)
            return
        raise AssertionError('unexpected acceptance')
    def counts():
        return root.execute('select (select count(*) from invoices),count(invoice_id) from timesheets').fetchone()

    denied(a,"insert into invoices(client_id,tenant_id,status,amount_paid) values (1,'A','Draft',0)")
    denied(b,"update timesheets set invoice_id=42 where id=1")
    print('PASS direct billing writes denied')
    d = draft('one',1,2)
    reject(actor('recruiter'),d,'Billing role')
    reject(actor('admin','B'),d,'Invalid draft')
    reject(a,draft('dup',1,1),'Invalid draft')
    reject(a,draft('missing',99),'Missing or inaccessible')
    reject(a,dict(d,total=999),'total mismatch')
    inject("update timesheets set payroll_status='Ready' where id=2")
    reject(a,d,'eligibility')
    inject("update timesheets set payroll_status='Paid' where id=2")
    assert counts()==(0,0)
    print('PASS role, tenant, duplicate, missing, total and eligibility checks')
    root.execute("""create function fail_link() returns trigger language plpgsql as $$
      begin if new.id=2 then raise exception 'injected failure'; end if; return new; end $$;
      create trigger fail_link before update on timesheets for each row execute function fail_link();""")
    reject(a,d,'injected failure')
    assert counts()==(0,0)
    root.execute("drop trigger fail_link on timesheets")
    print('PASS rollback after invoice insert')
    with ThreadPoolExecutor(1) as pool:
        with a.transaction():
            result=save(a,d)
            assert counts()==(0,0)
            other=pool.submit(reject,b,draft('two',3,2),'already appears')
            import time
            for _ in range(100):
                if root.execute("select cardinality(pg_blocking_pids(%s))",(b.info.backend_pid,)).fetchone()[0]:
                    break
                time.sleep(.01)
            else:
                raise AssertionError('no lock contention observed')
        other.result()
    assert counts()==(1,2)
    assert root.execute("select count(*) from staffing_scope.time_history where invoice_id is not null").fetchone()==(2,)
    print('PASS independent sessions, lock contention, no partial second draft')
    a.close()
    assert save(b,d)==result
    reject(b,dict(d,total=1),'key conflict')
    assert counts()==(1,2)
    assert save(b,draft('three',3))!=result
    assert counts()==(2,3)
    print('PASS reconnect, replay, changed request rejection and independent draft')
    inject("update timesheets set invoice_id=null where id=3")
    reject(b,draft('orphan',3),'already appears')
    assert counts()==(2,2)
    print('PASS existing partial save blocked')
    c = actor('backoffice')
    c.execute('begin')
    save(c,draft('disconnect',4))
    c.close()
    assert save(b,draft('replacement',4)) > 0
    assert counts()==(3,3)
    print('PASS connection dropped before commit, next session can claim')
    root.execute("update assignments set bill_rate=31 where id=1")
    reject(b,draft('stale',5),'eligibility')
    root.execute("update assignments set bill_rate=30 where id=1")
    inject("update timesheets set hours_mon=7 where id=5")
    reject(b,draft('stale',5),'eligibility')
    inject("update timesheets set hours_mon=8 where id=5")
    concurrent = [actor('backoffice') for _ in range(8)]
    with ThreadPoolExecutor(8) as pool:
        receipts = list(pool.map(lambda conn: save(conn, draft('retry',5,6)), concurrent))
    assert len(set(receipts)) == 1 and counts()==(4,5)
    assert root.execute("select sum(total) from invoices").fetchone()[0] == 1440
    print('PASS rate and hours conflicts, eight identical retries, exact totals')
finally:
    admin.execute('DROP DATABASE ' + db + ' WITH (FORCE)')
    for role in created_roles:
        admin.execute('drop role ' + role)
    admin.close()
