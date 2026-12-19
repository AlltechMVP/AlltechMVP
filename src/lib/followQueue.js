import {isOpen} from './office.js';
export const calendarDay=(at=new Date())=>new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
export function followQueue({companies=[],tasks=[],deals=[],apps=[],outreach=[]},now=new Date()){
  const today=calendarDay(now),rows=[];
  const companiesById=new Map(companies.map(c=>[String(c.supabaseClientId),c]));
  function add(key,kind,title,name,due,owner,to,at=null){
    const bucket=!due?'Undated':due<today||(at&&Date.parse(at)<now.getTime())?'Overdue':due===today?'Today':'Upcoming';
    rows.push({key,kind,title,name,due,owner:owner||'Unassigned',to,bucket,at});
  }
  for(const t of tasks){
    const c=companiesById.get(String(t.clientId));
    if(c&&!t.done)add('task'+t.id,'Company',t.title,c.name,t.dueDate,t.ownerEmail,'/companies/'+c.id);
  }
  for(const d of deals){
    const c=companiesById.get(String(d.scope)),b=d.body;
    if(c&&isOpen(b.stage))add('deal'+d.id,'Opportunity',b.next,c.name+' · '+b.title,b.due,b.owner,'/companies/'+c.id);
  }
  for(const a of apps){
    const event=a.history?.at(-1);
    if(a.status==='Interview'&&event?.followUpAt&&Number.isFinite(Date.parse(event.followUpAt)))
      add('interview'+a.id,'Interview','Check interview outcome',a.name+' · '+a.jobTitle,
        calendarDay(new Date(event.followUpAt)),event.by,'/candidates/'+a.id,event.followUpAt);
    const latest=outreach.find(r=>String(r.scope)===String(a.id))?.body;
    if(latest?.due&&!latest.done&&!['Rejected','No-show','Assignment Ended'].includes(a.status))
      add('outreach'+a.id,'Outreach',latest.next,a.name+' · '+a.jobTitle,latest.due,latest.owner,'/candidates/'+a.id);
  }
  return rows.sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')||a.name.localeCompare(b.name));
}
export async function setTaskStatus(db,row){
  if(!row.supabaseFollowUpId||!row.updatedAt)throw Error('Reload this follow-up.');
  const {data,error}=await db.from('follow_ups').update({done:!row.done,updated_at:new Date().toISOString()})
    .eq('client_id',row.clientId).eq('id',row.supabaseFollowUpId).eq('done',row.done)
    .eq('updated_at',row.updatedAt).select('id,done,updated_at').maybeSingle();
  if(error||data?.id!==row.supabaseFollowUpId||data.done!==!row.done)throw Error('Task changed or unavailable. Reload before retrying.');
  return {...row,done:data.done,updatedAt:data.updated_at};
}
