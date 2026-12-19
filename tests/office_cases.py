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
