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
