from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4
import psycopg
from psycopg.types.json import Jsonb

def run_branches(db,manager,worker,manager2,worker2):
    def uid(c):
        return str(c.execute('select auth.uid()').fetchone()[0])
    def denied(message,fn):
        try:
            fn()
        except psycopg.Error as e:
            assert message in str(e),e
        else:
            raise AssertionError('Unexpected success: '+message)
    admin,user=uid(manager),uid(worker)
    with db.transaction():
        for path in sorted((Path(__file__).resolve().parents[1]/'supabase/rehearsals/branches').glob('*.sql')):
            db.execute(path.read_text())
        db.execute("update profiles set role='admin' where id=%s",(admin,))
        db.execute("insert into office_private.staff values('A',%s,true,true)",(admin,))
    def review(c=manager):
        return c.execute('select branch_review()').fetchone()[0]
    def read(category,c=worker):
        return c.execute('select office_list(%s,null)',(category,)).fetchone()[0]
    def apply(op,args,c=manager,seen=None,request=None):
        if seen is None:seen=review()['revision']
        return c.execute("select branch_apply(%s,%s,%s,%s,'QA change')",
                         (seen,request or uuid4(),op,Jsonb(args))).fetchone()[0]
    def edit():
        row=read('account')[0]
        return worker.execute("select office_save('account',1,'account-1',%s,%s)",
            (row['version'],Jsonb(dict(row['body'],summary='Shared account')))).fetchone()[0]
    east={'branch':'EAST'}
    west={'branch':'WEST'}
    target={'person':user}
    denied('Manager required',lambda:review(worker))
    denied('Manager required',lambda:apply('enable',target,worker,0))
    denied('Forbidden',lambda:read('account'))
    denied('Protected administrator',lambda:apply('disable',{'person':admin}))
    denied('Invalid employee',lambda:apply('enable',{'person':str(db.execute("select md5('other')::uuid").fetchone()[0])}))
    req=uuid4()
    assert apply('create',dict(east,label='East'),manager,0,req)==1
    assert apply('create',dict(east,label='East'),manager2,0,req)==1
    denied('Request mismatch',lambda:apply('create',dict(east,label='Wrong'),manager,0,req))
    apply('create',dict(west,label='West'))
    denied('Invalid company',lambda:apply('cover',dict(east,client=3,category='deal')))
    assert review()['revision']==2
    apply('enable',target)
    assert read('account')==[]
    for site in [east,west]:
        apply('join',target|site)
        for k in ['account','deal','outreach']:
            apply('cover',dict(site,client=1,category=k))
    assert read('deal')==[]
    apply('read',dict(target|east,category='account'))
    assert len(read('account'))==1
    denied('Forbidden',edit)
    apply('edit',dict(target|west,category='account'))
    assert edit()['body']['summary']=='Shared account'
    apply('read',dict(target|east,category='deal'))
    assert len(read('deal'))==4 and read('outreach')==[]
    apply('read',dict(target|west,category='outreach'))
    assert len(read('outreach',worker2))==2
    apply('leave',target|west)
    assert not read('outreach',worker2) and len(read('deal'))==4
    denied('Forbidden',edit)
    print('PASS branch overlap, partial transfer, shared company, independent outreach, account downgrade')
    apply('uncover',dict(east,category='deal',client=1))
    assert read('deal')==[]
    apply('revoke',dict(target|east,category='account'))
    assert read('account')==[]
    apply('read',dict(target|east,category='account'))
    apply('disable',target)
    for session in [worker,worker2]:
        denied('Forbidden',lambda:read('account',session))
    apply('enable',target)
    assert read('account')==[] and review()['memberships']==[]
    apply('join',target|east)
    assert read('account')==[]
    apply('read',dict(target|east,category='account'))
    checkpoint=review()
    denied('Inactive branch',lambda:apply('transfer',dict(target|east,destination='MISSING')))
    assert review()['revision']==checkpoint['revision'] and len(read('account'))==1
    apply('transfer',dict(target|east,destination='WEST'))
    assert read('account',worker2)==[] and read('outreach',worker2)==[]
    assert review()['memberships']==[target|west]
    apply('transfer',dict(target|west,destination='EAST'))
    assert read('account')==[]
    apply('read',dict(target|east,category='account'))
    print('PASS transfer rollback, explicit destination grants, no revived permissions on return')
    before=review()
    def rename(c):
        try:return apply('rename',dict(east,label='New East'),c,before['revision'])
        except psycopg.Error as e:
            assert 'Stale administration' in str(e),e
            return None
    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(rename,[manager,manager2])).count(None)==1
    assert review()['revision']==before['revision']+1
    apply('archive',east)
    assert read('account')==[]
    denied('Inactive branch',lambda:apply('join',target|east))
    final=review()
    assert final['history'][0]['operation']=='archive' and final['effective']==[]
    assert len(final['history'])==final['revision']
    assert all(e['actor']==admin and e['reason']=='QA change' for e in final['history'])
    denied('Append only',lambda:db.execute('delete from office_private.changes'))
    print('PASS deactivation across sessions, no inherited reactivation grants, retry, race, archive, audit')
