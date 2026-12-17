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

    d = draft('one',1,2)
    reject(actor('recruiter'),d,'Billing role')
    reject(actor('admin','B'),d,'Invalid draft')
    reject(a,draft('dup',1,1),'Invalid draft')
    reject(a,draft('missing',99),'Missing or inaccessible')
    reject(a,dict(d,total=999),'total mismatch')
    root.execute("update timesheets set payroll_status='Ready' where id=2")
    reject(a,d,'eligibility')
    root.execute("update timesheets set payroll_status='Paid' where id=2")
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
    print('PASS independent sessions, lock contention, no partial second draft')
    a.close()
    assert save(b,d)==result
    reject(b,dict(d,total=1),'key conflict')
    assert counts()==(1,2)
    assert save(b,draft('three',3))!=result
    assert counts()==(2,3)
    print('PASS reconnect, replay, changed request rejection and independent draft')
    root.execute("update timesheets set invoice_id=null where id=3")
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
    root.execute("update timesheets set hours_mon=7 where id=5")
    reject(b,draft('stale',5),'eligibility')
    root.execute("update timesheets set hours_mon=8 where id=5")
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
