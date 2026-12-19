from pathlib import Path
from psycopg.types.json import Jsonb
import psycopg

def run(db,staff):
    with db.transaction():
        db.execute(Path(__file__).with_name('office.sql').read_text())
        for sql in sorted((Path(__file__).resolve().parents[1]/'supabase/rehearsals/office').glob('*.sql')):
            db.execute(sql.read_text())
    db.execute("""insert into clients values(1,'A'),(2,'A'),(3,'B');
      insert into contacts values(8,1,'A'),(9,2,'A'),(10,1,'B');
      update jobs set client_id=id where id in (1,2);
      insert into office_private.access select 'A',1,md5(u)::uuid,k,true
        from unnest(array['one','two','sales','client']) u cross join unnest(array['account','deal','outreach']) k;
      insert into office_private.access values('A',2,md5('one')::uuid,'account',true);
      insert into profiles values(md5('sales')::uuid,'A','sales-rep')""")
    def save(actor,kind,scope,key,rev,body):
        return actor.execute("select office_save(%s,%s,%s,%s,%s)",(kind,scope,key,rev,Jsonb(body))).fetchone()[0]
    def blocked(msg,*args):
        try: save(*args)
        except psycopg.Error as exc:
            assert msg in str(exc),exc
            return
        raise AssertionError('unexpected save')
    one,two=staff('one'),staff('two')
    plan=dict(priority='High',owner='a@example.test',contact='8')
    blocked('Forbidden',staff('client'),'account',1,'account-1',0,plan)
    blocked('Forbidden',staff('other'),'account',1,'account-1',0,plan)
    blocked('Contact mismatch',one,'account',2,'account-2',0,plan)
    saved=save(one,'account',1,'account-1',0,plan)
    assert save(one,'account',1,'account-1',0,plan)==saved
    blocked('Stale',two,'account',1,'account-1',0,plan)
    deal=dict(owner=plan['owner'],contact='8',title='Trial',stage='Proposal',next='Call',due='2027-01-05')
    for key in ['d1','d2']:save(one,'deal',1,key,0,deal)
    blocked('Invalid deal',two,'deal',1,'d1',1,dict(deal,stage='Lost'))
    closed=save(two,'deal',1,'d1',1,dict(deal,stage='Lost',outcome='No demand'))
    assert len(closed['history'])==2
    assert len(one.execute("select office_list('deal',1)").fetchone()[0])==2
    assert staff('other').execute("select office_list('deal',null)").fetchone()[0]==[]
    note=dict(direction='Inbound',channel='Phone',next='Reply',owner=plan['owner'],due='2027-01-05',person=str(db.execute("select md5('person')::uuid").fetchone()[0]),job=1,note='Incoming call',done=False)
    blocked('Forbidden',staff('sales'),'outreach',1,'x',0,note)
    blocked('Forbidden',one,'outreach',2,'x',0,note)
    save(one,'outreach',1,'x',0,note)
    blocked('retained',one,'outreach',1,'x',1,dict(note,note='Different'))
    assert save(two,'outreach',1,'x',1,dict(note,done=True))['version']==2
    print('PASS account and contact scopes, independent opportunities, retries, stale saves, immutable outreach')
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4
    def rows(c,k='account',scope=None):
        return c.execute('select office_list(%s,%s)',(k,scope)).fetchone()[0]
    def refused(c,statement):
        try:
            c.execute(statement)
        except psycopg.Error as e:
            assert e.sqlstate=='42501' or 'Append only' in str(e) or 'Forbidden' in str(e),e
            return
        raise AssertionError('unexpected access')
    blocked('Invalid field',one,'account',1,'account-1',1,dict(plan,by='fake'))
    blocked('Contact mismatch',one,'account',1,'account-1',1,dict(plan,contact='10'))
    blocked('Invalid deal',one,'deal',1,'d3',0,dict(deal,weekly=-1))
    refused(one,"update office_private.events set version=99")
    refused(db,"delete from office_private.events")
    refused(staff('client'),"select office_list('deal',null)")
    sales=staff('sales')
    assert len(rows(sales,'deal'))==2
    refused(sales,"select office_list('outreach',null)")
    db.execute("update office_private.access set can_edit=false where staff=md5('sales')::uuid")
    blocked('Forbidden',sales,'account',1,'account-1',1,plan)
    assert rows(sales)==[saved]
    db.execute("delete from office_private.access where staff=md5('sales')::uuid")
    assert rows(sales)==[]
    save(one,'account',2,'account-2',0,dict(plan,contact=''))
    assert len(rows(one))==2 and rows(two)==[saved] and rows(two,scope=2)==[]
    blocked('Forbidden',two,'account',2,'account-2',1,dict(plan,contact=''))
    db.execute("update jobs set client_id=2 where id=1")
    assert rows(one,'outreach')==[]
    db.execute("update jobs set client_id=1 where id=1")
    db.execute("update applications set candidate_id=md5('different')::uuid where id=1")
    assert rows(one,'outreach')==[]
    db.execute("update applications set candidate_id=md5('person')::uuid where id=1")
    assert len(rows(one,'outreach'))==1
    print('PASS read-only, revoked grants, same-tenant separation, re-linked application, protected history')

    # Two independent cluster logins. This fixture maps session_user, never a client parameter.
    names=['qa_'+uuid4().hex for _ in range(2)]
    import os, secrets
    passwords={name:secrets.token_urlsafe(30) for name in names}
    sessions=[]
    try:
        for name,who in zip(names,['one','two']):
            db.execute(psycopg.sql.SQL('create role {} login password {} in role authenticated').format(
                psycopg.sql.Identifier(name),psycopg.sql.Literal(passwords[name])))
            db.execute("insert into profiles values(md5(%s)::uuid,'A','recruiter')",(name,))
            db.execute("""insert into office_private.access select tenant_id,client_id,md5(%s)::uuid,category,can_edit
                from office_private.access where staff=md5(%s)::uuid""",(name,who))
        db.execute("create or replace function auth.uid() returns uuid language sql stable as $$select md5(session_user::text)::uuid$$")
        def login(name):
            c=psycopg.connect(host='127.0.0.1',dbname=db.info.dbname,user=name,password=passwords[name],autocommit=True)
            sessions.append(c)
            c.execute("set statement_timeout='5s'")
            return c
        left,right=map(login,names)
        if os.getenv('OFFICE_PASSWORD_QA')=='yes':
            assert all(c.pgconn.used_password for c in (left,right))
            print('PASS two separate authenticated PostgreSQL logins')
        def race(connections,kind,key,seen,bodies):
            gate=Barrier(2,timeout=5)
            def attempt(c,body):
                gate.wait()
                try:
                    return save(c,kind,1,key,seen,body)
                except psycopg.Error as e:
                    if 'Stale' in str(e):return None
                    raise
            with ThreadPoolExecutor(2) as pool:
                return list(pool.map(attempt,connections,bodies))
        with left.transaction(force_rollback=True):
            save(left,'deal',1,'rollback',0,deal)
            assert len(rows(left,'deal'))==3 and len(rows(right,'deal'))==2
        assert len(rows(left,'deal'))==2
        edits=race([left,right],'account','account-1',1,[dict(plan,summary=s) for s in ('A','B')])
        assert edits.count(None)==1
        winner=next(x for x in edits if x)
        assert winner['history'][0]==saved['history'][0] and winner['version']==2
        assert rows(right)==[winner] and rows(left,scope=1)==[winner]
        assert winner['by']==str([left,right][edits.index(winner)].execute('select auth.uid()').fetchone()[0])
        loser=[left,right][edits.index(None)]
        resolved=save(loser,'account',1,'account-1',2,dict(plan,summary='Reviewed'))
        assert [h['version'] for h in resolved['history']]==[1,2,3]
        assert resolved['by']!=winner['by']
        other=login(names[0])
        a,b=race([left,other],'deal','retry',0,[deal,deal])
        assert a==b and len(a['history'])==1
        roundtrip(other,right)
        left.close()
        assert rows(login(names[0]),scope=1)[0]['history'][:3]==resolved['history']
        assert len(rows(right,'deal'))==4
        print('PASS distinct DB logins, one concurrent winner, reload, resolved edit, simultaneous retry, reconnect')
        from branch_cases import run_branches
        run_branches(db,other,right,login(names[0]),login(names[1]))
    finally:
        for c in sessions:c.close()
        for name in names:db.execute('drop role if exists '+name)

def roundtrip(*sessions):
    import json
    import subprocess
    with subprocess.Popen(['node',str(Path(__file__).with_name('office_roundtrip.mjs'))],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as app:
        for line in app.stdout:
            req=json.loads(line)
            c=sessions[req['user']]
            args=req['args']
            try:
                if req['name']=='office_list':
                    data=c.execute('select office_list(%s,%s)',(args['category'],args['entity'])).fetchone()[0]
                else:
                    assert req['name']=='office_save'
                    data=c.execute('select office_save(%s,%s,%s,%s,%s)',(args['category'],args['entity'],
                        args['record_id'],args['seen'],Jsonb(args['payload']))).fetchone()[0]
                reply={'data':data}
            except psycopg.Error as e:
                reply={'error':{'message':e.diag.message_primary}}
            print(json.dumps(reply),file=app.stdin,flush=True)
        assert app.wait(timeout=5)==0
    print('PASS JS adapter to SQL, cross-session history, conflict messages, pipeline totals and callbacks')
