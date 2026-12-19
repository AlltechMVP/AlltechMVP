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
