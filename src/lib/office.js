export const priorities=['Standard','High','Watch'];
export const accountKey=id=>'account-'+id;
export function checkAccount(input,contacts,client){
  const owner=input.owner.trim().toLowerCase();
  if(!/^\S+@\S+\.\S+$/.test(owner)||!priorities.includes(input.priority))throw Error('Enter an owner email and a priority.');
  if(input.contact&&!contacts.some(c=>String(c.clientId)===String(client)&&String(c.supabaseContactId)===String(input.contact)))
    throw Error('Choose a saved contact on this account.');
  return {...input,owner,summary:input.summary.trim()};
}
export function duplicateContact(rows,draft){
  const key=x=>String(x||'').trim().toLowerCase();
  return rows.some(c=>key(draft.email)?key(c.email)===key(draft.email):
    key(c.name)===key(draft.name)&&key(c.phone)===key(draft.phone));
}
function completeRecord(r,kind,scope){
  if(!r?.id||r.kind!==kind||r.scope==null||(scope!=null&&String(scope)!==String(r.scope))||
    !Array.isArray(r.history)||r.history.length!==r.version||!r.version)return false;
  const last=r.history.at(-1);
  return r.history.every((h,i)=>h?.version===i+1&&h.by&&Number.isFinite(Date.parse(h.at))&&h.body)
    &&last.by===r.by&&last.at===r.at&&JSON.stringify(last.body)===JSON.stringify(r.body);
}
export async function readOffice(db,kind,scope=null){
  const {data,error}=await db.rpc('office_list',{category:kind,entity:scope});
  if(error||!Array.isArray(data)||data.some(r=>!completeRecord(r,kind,scope)))
    throw Error('Records unavailable. Refresh before making changes.');
  return data;
}
export async function saveOffice(db,kind,scope,id,version,body){
  const {data,error}=await db.rpc('office_save',{category:kind,entity:scope,record_id:id,seen:version,payload:body});
  if(error?.message==='Stale')throw Error('Another user changed this record. Copy your edits before refreshing, then review the latest version.');
  if(error?.message==='Forbidden')throw Error('Check your access to this account before editing.');
  if(error||!completeRecord(data,kind,scope)||data.id!==id||data.version!==version+1)
    throw Error('Save unconfirmed. Refresh and check for another edit before retrying.');
  return data;
}

export const stages=['Discovery','Qualified','Proposal','Negotiation','Won','Lost'];
export const isOpen=stage=>stages.slice(0,4).includes(stage);
export const dollars=cents=>(cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
export function dealBody(draft){
  const title=draft.title.trim(),owner=draft.owner.trim().toLowerCase();
  if(!title||!stages.includes(draft.stage)||!/^\S+@\S+\.\S+$/.test(owner)) throw Error('Check title, stage and owner email.');
  const open=isOpen(draft.stage);
  if(open&&(!draft.next.trim()||!draft.due))throw Error('Open deals need a next action and date.');
  if(!open&&!draft.outcome.trim())throw Error('Record the reason for closing.');
  if(draft.value!==''&&!/^\d{1,10}(\.\d{1,2})?$/.test(draft.value))throw Error('Enter weekly billings in dollars or leave blank.');
  return {title,owner,stage:draft.stage,contact:draft.contact,weekly:draft.value===''?null:Math.round(Number(draft.value)*100),
    next:open?draft.next.trim():'',due:open?draft.due:'',outcome:open?'':draft.outcome.trim()};
}
export function pipelineTotals(records){
  const open=records.filter(r=>isOpen(r.body.stage));
  return {open:open.length,unknown:open.filter(r=>r.body.weekly==null).length,
    weekly:open.reduce((sum,r)=>sum+(r.body.weekly??0),0)};
}

export const channels=['Phone','Text','Email','In person'];
export function outreachBody(form,row){
  const {channel,direction}=form;
  const note=form.note.trim(),next=form.next.trim(),due=form.due,owner=form.owner.trim().toLowerCase();
  if(!note||!channels.includes(channel)||!['Inbound','Outbound'].includes(direction))throw Error('Enter a channel, direction and interaction summary.');
  if((next||due)&&(!next||!due||!/^\S+@\S+\.\S+$/.test(owner)))throw Error('Follow-ups need a task, date and owner email.');
  return {channel,direction,note,next,due,owner:next?owner:'',person:row.candidateId,job:row.jobId,done:false};
}
