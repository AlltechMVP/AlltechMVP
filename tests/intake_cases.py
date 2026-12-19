"""Additional cases invoked solely by the disposable placement fixture."""
from pathlib import Path
from uuid import uuid4
import psycopg

def run(db,staff):
    db.execute(Path(__file__).with_name('intake.sql').read_text())
    db.execute("insert into profiles values(md5('applicant')::uuid,'A','candidate')")
    worker=staff('applicant')
    def submit(c,token,answer,job=1):
        return c.execute("""select receive_application(%s,%s,jsonb_build_object('name','Sample One',
          'email','one@example.test','phone','5550100200','answer',%s::text))""",(job,token,answer)).fetchone()[0]
    def reject(msg,func,*args):
        try: func(*args)
        except psycopg.Error as exc:
            assert msg in str(exc),exc
            return
        raise AssertionError('unexpected success')
    token=uuid4()
    a=submit(worker,token,'AM')
    assert a==submit(worker,token,'AM')
    reject('Retry conflict',submit,worker,token,'PM')
    reject('No access',submit,staff('client'),token,'PM')
    reject('Unavailable',submit,staff('other'),token,'PM')
    b=submit(worker,uuid4(),'PM')
    assert a['id']!=b['id']
    reject('permission denied',worker.execute,"delete from intake_attempts")
    assert db.execute("select answers->>'answer' from intake_attempts order by at").fetchall()==[('AM',),('PM',)]
    print('PASS applicant replay, changed answer, direct write denial, tenant and role')
    first,second=staff('one'),staff('two')
    db.execute("""insert into intake_people values
      (md5('person')::uuid,'A','Original','one@example.test','5550100200'),
      (md5('wrong')::uuid,'A','Shared phone','other@example.test','5550100200'),
      (md5('outside')::uuid,'B','Unrelated','one@example.test','5550100200')""")
    def queue(c): return c.execute("select intake_queue()").fetchone()[0]
    assert queue(worker)==queue(staff('other'))==[]
    assert len(queue(first)[0]['matches'])==2
    def decide(c,receipt,v,op,who=None,why='Checked contact'):
        return c.execute("select decide_intake(%s,%s,%s,md5(%s)::uuid,%s)",(receipt['id'],v,op,who,why)).fetchone()[0]
    reject('Unavailable',decide,worker,a,0,'Link','person')
    reject('No match',decide,first,a,0,'Link','outside')
    reject('Duplicate email',decide,first,a,0,'Create')
    assert decide(first,a,0,'Link','wrong')['revision']==1
    reject('Stale',decide,second,a,0,'Link','person')
    print('PASS cross-agency exclusion, shared phone and stale match')
    initial=db.execute("select * from applications order by id").fetchall()
    decide(second,a,1,'Reopen',None,'Wrong phone match')
    decide(first,a,2,'Link','person')
    decide(second,a,3,'Publish')
    reject('Stale',decide,first,a,3,'Publish')
    decide(first,b,0,'Link','person')
    decide(first,b,1,'Publish')
    decide(second,b,2,'Reopen',None,'Verify corrected surname')
    decide(first,b,3,'Link','person')
    decide(first,b,4,'Publish')
    assert initial==db.execute("select * from applications order by id").fetchall()
    assert all(item['events'][-1]['application']==1 for item in queue(second))
    assert {item['answers']['answer'] for item in queue(second)}=={'AM','PM'}
    c=worker.execute("""select receive_application(2,gen_random_uuid(),
      '{"name":"Sample Two","email":"two@example.test","phone":"5550100200","answer":"Night"}')""").fetchone()[0]
    decide(first,c,0,'Create')
    decide(first,c,1,'Publish')
    assert db.execute("select count(*) from intake_people where tenant_id='A'").fetchone()==(3,)
    assert db.execute("select count(*) from applications where job_id=2").fetchone()==(2,)
    print('PASS proposal reversal, repeated application, new person, shared phone, history integrity')
    def receipts(c):return c.execute('select my_intake_receipts()').fetchone()[0]
    assert all(r['reviewed'] and set(r)=={'id','job','at','reviewed'} for r in receipts(worker))
    assert receipts(first)==receipts(staff('other'))==[]
    from concurrent.futures import ThreadPoolExecutor
    from time import sleep
    actor2=staff('applicant')
    worker.execute('begin')
    again=uuid4()
    once=submit(worker,again,'Final')
    with ThreadPoolExecutor(1) as pool:
        retry=pool.submit(submit,actor2,again,'Final')
        try:
            for _ in range(100):
                if db.execute('select cardinality(pg_blocking_pids(%s))',(actor2.info.backend_pid,)).fetchone()[0]: break
                sleep(.01)
            else: raise AssertionError('expected simultaneous requests')
        finally: worker.execute('commit')
        assert once==retry.result()
    assert len(receipts(worker))==4 and not receipts(worker)[0]['reviewed']
    print('PASS two concurrent sessions, one receipt, no other applicant or staff access')
