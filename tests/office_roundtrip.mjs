// The Python runner supplies two independent PostgreSQL sessions over stdio.
// Only transport is simulated. Use the application serializers and RPC adapters.
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {checkAccount,saveOffice,readOffice,dealBody,outreachBody,pipelineTotals} from '../src/lib/office.js';
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const db=user=>({async rpc(name,args){
  console.log(JSON.stringify({user,name,args}));
  return JSON.parse((await lines.next()).value);
}});
const a=db(0),b=db(1),owner='staff@example.test';
const [plan]=await readOffice(a,'account',1);
const body=checkAccount({...plan.body,owner,summary:'Confirm headcount'},[{clientId:1,supabaseContactId:8}],1);
const updated=await saveOffice(b,'account',1,plan.id,plan.version,body);
assert.deepEqual((await readOffice(a,'account',1))[0],updated);
await assert.rejects(saveOffice(a,'account',1,plan.id,plan.version,body),/changed/);
await assert.rejects(saveOffice(b,'account',2,'account-2',1,{...body,contact:''}),/access/);
const draft={title:'Weekend shift',owner,stage:'Proposal',contact:'8',value:'3600',next:'Confirm',due:'2027-02-01'};
const before=pipelineTotals(await readOffice(b,'deal'));
const offer=await saveOffice(a,'deal',1,'roundtrip',0,dealBody(draft));
assert.equal(pipelineTotals(await readOffice(b,'deal')).weekly,before.weekly+360000);
await saveOffice(b,'deal',1,offer.id,1,dealBody({...draft,stage:'Won',outcome:'Signed'}));
assert.deepEqual(pipelineTotals(await readOffice(a,'deal')),before);
const [prior]=await readOffice(a,'outreach',1);
const log=outreachBody({channel:'Phone',direction:'Inbound',note:'Question',next:'Call back',due:draft.due,owner},
  {candidateId:prior.body.person,jobId:prior.body.job});
await saveOffice(a,'outreach',1,'callback',0,log);
const done=await saveOffice(b,'outreach',1,'callback',1,{...log,done:true});
assert.notEqual(done.history[0].by,done.by);
assert.deepEqual((await readOffice(a,'outreach',1)).find(r=>r.id===done.id),done);
await lines.return();
process.stdin.destroy();
