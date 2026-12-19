import {signals} from '../lib/intakeAttempts';
import {validateDocuments} from '../lib/documents';
import {blockers,siteDate} from '../lib/readiness';
import {coverage} from '../lib/placement';
// Browser-only review client. No imports of a network client or remote credentials.
import { seedIfMissing, getCandidates, getJobs, getClients, getAssignments, getTimesheets } from '../utils/storage';
const key = 'alltech_stage_v1';
const tenant = 'review';
const now = () => new Date().toISOString();
const days = ['mon','tue','wed','thu','fri','sat','sun'];
const account = sessionStorage.getItem('review-role') === 'client' ? 'client' : 'admin';
const user = {id:'review-'+account, email:account+'@example.test',role:account,tenant_id:tenant,
  client_id:account==='client'?2:null,is_client_approver:account==='client'};
const result = data => ({data,error:null});
const fail = (message,code='REVIEW') => ({data:null,error:{message,code}});
const unsupported = async () => fail('Unavailable in browser review');
const makeProfile = id => ({candidate_id:id,tenant_id:tenant,skills:[],work_area:'',shifts:[],available_from:null,version:0});
function seed() {
  seedIfMissing();
  const map = (rows,fields) => rows.map((x,i)=>({id:i+1,legacy_id:x.id,tenant_id:tenant,...fields(x)}));
  const ref = (rows,id) => rows.find(r=>r.legacy_id===id)?.id;
  const clients=map(getClients(),x=>({name:x.name,industry:x.industry,location:x.location,status:x.status}));
  const jobs=map(getJobs(),x=>({title:x.title,status:x.status,location:x.location,rate:x.rate,pay_rate:x.payRate,
    openings:x.openings,client_id:ref(clients,x.clientId),requirements:x.requirements || (x.title==='QA Analyst'?'SQL, Excel and quality control':'')}));
  const candidates=map(getCandidates(),x=>({id:crypto.randomUUID(),name:x.name,email:x.email,phone:x.phone,status:x.status}));
  const applications=map(getCandidates().filter(x=>x.submittedJobId),x=>({candidate_id:ref(candidates,x.id),
    job_id:ref(jobs,x.submittedJobId),status:x.status,history:x.statusHistory,updated_at:x.lastActionAt||'2026-01-01T00:00:00Z'}));
  const assignments=map(getAssignments(),x=>({candidate_id:ref(candidates,x.candidateId),job_id:ref(jobs,x.jobId),
    status:x.status,start_date:x.startDate,end_date:x.endDate,bill_rate:x.billRate,pay_rate:x.payRate,updated_at:x.updatedAt}));
  const timesheets=map(getTimesheets(),x=>{
    const a=assignments.find(a=>a.legacy_id===x.assignmentId);
    return {assignment_id:a?.id,candidate_id:a?.candidate_id,status:x.status,week_ending:x.weekEnding,
      client_approval_status:x.clientApprovalStatus,payroll_status:x.payrollStatus,invoice_id:null,updated_at:x.updatedAt,
      ...Object.fromEntries(days.map((d,i)=>['hours_'+d,x.entries?.[i]?.hours||0]))};
  });
  const candidate_matching_profiles=candidates.map((c,i)=>({...makeProfile(c.id),
    ...(i===0?{skills:['SQL','Excel'],work_area:'Chicago, IL',shifts:['Day'],available_from:'2027-01-04'}:{})}));
  return {clients,jobs,candidates,applications,assignments,timesheets,candidate_matching_profiles,
    invoices:[],payments:[],contacts:[],activities:[],follow_ups:[],timecards:[],onboarding_tasks:[],onboarding_task_defs:[],kb_articles:[]};
}
function read() {
  const raw=localStorage.getItem(key);
  if(raw) return JSON.parse(raw);
  const db=seed();
  persist(db);
  return db;
}
function persist(db){ localStorage.setItem(key,JSON.stringify(db)); }
function expand(db,row){
  if(!row) return null;
  const out={...row};
  for(const name of ['client','job','candidate','assignment','invoice','contact']){
    const id=row[name+'_id'];
    if(id!=null) out[name+'s']=expand(db,db[name+'s'].find(x=>x.id===id));
  }
  return out;
}
const same=(a,b)=>a===b || (a!=null && b!=null && String(a)===String(b));
function from(table){
  const filters=[];
  let limit=Infinity,sort,action='read',values,options;
  const where=fn=>{filters.push(fn);return q;};
  const q={
    select(){return q;}, limit(n){limit=n;return q;},
    order(k,opt){sort=(a,b)=>(opt?.ascending===false?-1:1)*String(a[k]).localeCompare(String(b[k]));return q;},
    eq:(k,v)=>where(r=>same(r[k],v)), neq:(k,v)=>where(r=>!same(r[k],v)),
    is:(k,v)=>where(r=>(r[k]??null)===v), not:(k,op,v)=>where(r=>op==='is'&&(r[k]??null)!==v),
    gte:(k,v)=>where(r=>r[k]>=v), in:(k,list)=>where(r=>list.some(v=>same(r[k],v))),
    ilike:(k,v)=>where(r=>String(r[k]).toLowerCase()===v.replaceAll('\\','').toLowerCase()),
    insert(v){action='insert';values=v;return q;},update(v){action='update';values=v;return q;},
    delete(){action='delete';return q;},upsert(v,o){action='upsert';values=v;options=o;return q;},
    then(ok,bad){return run().then(ok,bad);},single(){return run('one');},maybeSingle(){return run('maybe');},
  };
  async function run(mode){
    const db=read();
    if(table==='role_capabilities') return fail('Use built-in defaults','PGRST205');
    if(action!=='read' && (account!=='admin'||table==='profiles')) return fail('Read only');
    const rows=table==='profiles'?[user]:db[table];
    if(!Array.isArray(rows)) return fail('Table not simulated');
    let found=rows.filter(r=>filters.every(f=>f(r)));
    if(sort) found.sort(sort);
    found=found.slice(0,limit);
    if(action==='insert'||action==='upsert'){
      found=[];
      for(const data of [].concat(values)){
        const unique=table==='candidates'?['email']:table==='applications'?['candidate_id','job_id']:
          options?.onConflict?.split(',') || (data.legacy_id?['legacy_id']:['id']);
        const prev=rows.find(r=>unique.every(k=>data[k]!=null&&same(r[k],data[k])));
        if(prev && action==='insert') return fail('Duplicate','23505');
        const row=prev||{id:Math.max(0,...rows.map(r=>Number(r.id)||0))+1,tenant_id:tenant,created_at:now()};
        if(!prev||!options?.ignoreDuplicates) Object.assign(row,data);
        if(!prev) rows.push(row);
        if(!prev&&table==='candidates') db.candidate_matching_profiles.push(makeProfile(row.id));
        found.push(row);
      }
    } else if(action==='update') {
      for(const r of found){
        Object.assign(r,values);
        if(table==='candidate_matching_profiles'){r.version++;r.updated_at=now();}
      }
    } else if(action==='delete') db[table]=rows.filter(r=>!found.includes(r));
    if(mode&&(found.length>1||(mode==='one'&&!found.length))) return fail('Expected one row','PGRST116');
    if(action!=='read') persist(db);
    const data=found.map(r=>expand(db,r));
    return result(mode?data[0]||null:data);
  }
  return q;
}
function readiness(db,a){
  const missing=db.onboarding_task_defs.filter(t=>t.enabled && !db.onboarding_tasks.some(r=>
    r.task_key===t.task_key && r.candidate_id===a.candidate_id && r.done===true)).map(t=>t.label);
  return {application:a.id,revision:0,packet:false,site:false,...a.reviews?.at(-1),missing};
}
async function rpc(name,args={}){
  if(['office_list','office_save'].includes(name)&&account==='admin'){
    const run=()=>{
      const db=read();
      db.office??=[];
      const {category:kind,entity:scope,record_id:id,seen,payload:body}=args;
      if(!['account','deal','outreach'].includes(kind))return fail('Unknown category');
      const sameTenant=r=>r.tenant_id===tenant;
      const owns=r=>sameTenant(r)&&r.kind===kind&&(scope==null||same(r.scope,scope));
      if(name==='office_list')return result(db.office.filter(owns));
      const client=db.clients.find(c=>sameTenant(c)&&same(c.id,scope));
      if(!id||!body)return fail('Unavailable');
      if(kind==='outreach'){
        if(!db.applications.some(a=>sameTenant(a)&&same(a.id,scope)&&a.candidate_id===body.person&&a.job_id===body.job))return fail('Wrong application');
      }else if(!client)return fail('Unavailable');
      if(body.contact&&!db.contacts.some(c=>sameTenant(c)&&same(c.id,body.contact)&&same(c.client_id,scope)))return fail('Contact mismatch');
      const prior=db.office.find(r=>sameTenant(r)&&r.id===id);
      if(prior&&!owns(prior))return fail('Unavailable');
      if(prior?.version===seen+1&&JSON.stringify(prior.body)===JSON.stringify(body))return result(prior);
      if(prior&&kind==='outreach'&&JSON.stringify({...prior.body,done:body.done})!==JSON.stringify(body))return fail('Log immutable');
      if((prior?.version||0)!==seen)return fail('Stale');
      const event={body,version:seen+1,at:now(),by:user.email};
      const saved={tenant_id:tenant,kind,id,scope,...event,history:[...(prior?.history||[]),event]};
      db.office=[saved,...db.office.filter(r=>r!==prior)];
      persist(db);
      return result(saved);
    };
    return navigator.locks?navigator.locks.request('review-placement',run):run();
  }
  if(name==='my_intake_receipts'&&account==='admin'){
    const rows=(read().attempts||[]).filter(t=>t.actor===user.id&&t.tenant_id===tenant);
    return result(rows.map(t=>({id:t.id,job:t.job,at:t.at,reviewed:t.events.at(-1)?.operation==='Publish'})).reverse());
  }
  if(['intake_queue','decide_intake'].includes(name)&&account==='admin'){
    const run=()=>{
      const db=read();
      const queue=(db.attempts||[]).filter(t=>t.tenant_id===tenant).map(t=>{
        const job=db.jobs.find(j=>j.id===t.job&&j.tenant_id===tenant);
        const matches=db.candidates.filter(c=>c.tenant_id===tenant&&signals(t.answers,c)).map(c=>({
          id:c.id,name:c.name,email:c.email,signal:signals(t.answers,c),
          stage:db.applications.find(a=>a.tenant_id===tenant&&a.candidate_id===c.id&&a.job_id===t.job)?.status
        }));
        return {...t,matches,title:job?.title||'Order unavailable'};
      });
      if(name==='intake_queue') return result(queue.reverse());
      const t=queue.find(x=>x.id===args.attempt);
      if(!t||t.events.length!==args.revision||!args.reason?.trim())return fail('Stale');
      const prev=t.events.at(-1);
      const event={operation:args.operation,reason:args.reason,at:now(),by:user.email};
      if(!prev||prev.operation==='Reopen'){
        const match=t.matches.find(x=>x.id===args.person);
        if(!(args.operation==='Link'&&match || args.operation==='Create'&&!args.person&&!t.matches.some(m=>m.signal==='Email')))
          return fail('Unavailable');
        Object.assign(event,{person:args.person,name:match?.name||t.answers.name});
      } else if(args.operation==='Reopen'){
        Object.assign(event,{person:prev.person,name:prev.name});
      } else if(args.operation==='Publish' && ['Link','Create'].includes(prev.operation)){
        if(!db.jobs.some(j=>j.tenant_id===tenant&&j.id===t.job&&j.status==='Open'))return fail('Closed');
        let person=t.matches.find(m=>m.id===prev.person);
        if(prev.operation==='Create'){
          if(t.matches.some(m=>m.signal==='Email'))return fail('Duplicate email');
          person={id:crypto.randomUUID(),name:t.answers.name.trim(),email:t.answers.email.trim().toLowerCase(),
            phone:t.answers.phone,tenant_id:tenant,created_at:event.at,status:'Applied'};
          db.candidates.push(person);
          db.candidate_matching_profiles.push(makeProfile(person.id));
        }
        if(!person)return fail('Profile changed');
        const existing=db.applications.filter(a=>a.tenant_id===tenant&&a.candidate_id===person.id&&a.job_id===t.job);
        if(existing.length>1)return fail('Ambiguous');
        let app=existing[0];
        if(!app){
          app={id:Math.max(0,...db.applications.map(a=>a.id))+1,tenant_id:tenant,candidate_id:person.id,job_id:t.job,
            status:'Applied',updated_at:event.at,created_at:event.at,
            history:[{at:event.at,by:user.email,from:'New',to:'Applied',note:'Reviewed receipt '+t.id}]};
          db.applications.push(app);
        }
        Object.assign(event,{person:person.id,name:person.name,application:app.id,created:!existing.length,stage:app.status});
      } else return fail('Invalid action');
      t.events.push(event);
      persist(db);
      return result({id:t.id,revision:t.events.length,operation:args.operation});
    };
    return navigator.locks?navigator.locks.request('review-placement',run):run();
  }
  if(name==='receive_application' && account==='admin'){
    const run=()=>{
      const db=read();
      db.attempts??=[];
      const prior=db.attempts.find(t=>t.request_id===args.request_id && t.actor===user.id);
      const receipt=t=>result({id:t.id,request_id:t.request_id,job:t.job});
      if(prior)return prior.job===args.job&&JSON.stringify(prior.answers)===JSON.stringify(args.answers)?receipt(prior):fail('Retry conflict');
      const job=db.jobs.find(j=>j.id===args.job&&j.tenant_id===tenant&&j.status==='Open');
      if(!job||!args.request_id||!args.answers?.name?.trim()||!args.answers.email?.trim())return fail('Unavailable');
      const entry={id:crypto.randomUUID(),actor:user.id,tenant_id:tenant,job:job.id,request_id:args.request_id,
        answers:args.answers,at:now(),events:[]};
      db.attempts.push(entry);
      persist(db);
      return receipt(entry);
    };
    return navigator.locks?navigator.locks.request('review-placement',run):run();
  }
  if(name==='placement_review' && account==='admin'){
    const run=()=>{
      const db=read();
      const a=db.applications.find(r=>r.id===args.application&&r.job_id===args.job&&r.candidate_id===args.person);
      if(!a||!['Hired','Scheduled','Active Assignment'].includes(a.status)) return fail('Unavailable');
      const saved=readiness(db,a);
      if(args.revision!==null){
        if(args.revision!==saved.revision) return fail('Stale');
        const through=validateDocuments(args.items,saved.documents||[]);
        a.reviews=[...(a.reviews||[]),{packet:args.packet===true,site:args.site===true,
          documents:args.items,through,revision:saved.revision+1,at:now(),by:user.email}];
        persist(db);
      }
      return result(readiness(db,a));
    };
    return navigator.locks ? navigator.locks.request('review-placement',run) : run();
  }
  if (['place_hired_application','change_scheduled_placement'].includes(name) && account==='admin') {
    const execute = () => {
      const db=read();
      const a=db.applications.find(r=>r.id===args.application&&r.candidate_id===args.person&&r.job_id===args.job);
      const job=db.jobs.find(j=>j.id===args.job);
      if(!a || !job || !args.seen) return fail('Invalid placement');
      const at=now();
      const latest=a.history?.at(-1);
      const receipt=id=>result({application_id:a.id,assignment_id:id,history:a.history,updated_at:a.updated_at,status:a.status});
      let saved, to, extra;
      if(name==='place_hired_application'){
        if(!args.cleared || !args.starts || !args.zone || !Number.isFinite(Date.parse(args.instant)) ||
          !(args.pay>0&&args.bill>0)) return fail('Invalid placement');
        saved=db.assignments.find(r=>['Active','Scheduled'].includes(r.status)&&r.job_id===a.job_id&&r.candidate_id===a.candidate_id);
        if(saved){
          if(a.status!=='Scheduled'||saved.id!==latest?.assignmentId||latest.seen!==args.seen||
            (saved.replaces??null)!==args.replaces||saved.start_date!==args.starts||latest.instant!==args.instant||latest.zone!==args.zone||
            saved.pay_rate!==args.pay||saved.bill_rate!==args.bill) return fail('Conflict');
          return receipt(saved.id);
        }
        if(a.status!=='Hired'||a.updated_at!==args.seen||a.client_decision==='Rejected'||job.status!=='Open') return fail('Stale');
        if(blockers(readiness(db,a),[args.starts,siteDate(args.zone)].sort().at(-1)).length) return fail('Incomplete');
        if(args.replaces!==null){
          const source=db.assignments.find(r=>r.id===args.replaces && r.job_id===a.job_id &&
            r.tenant_id===tenant && r.status==='No-show' && r.candidate_id!==a.candidate_id);
          if(!source || db.assignments.some(r=>r.replaces===source.id && r.status!=='Cancelled'))
            return fail('Replacement unavailable');
        }
        if(!(coverage(job,db.assignments).available>0)) return fail('Full');
        to='Scheduled';
        saved={id:Math.max(0,...db.assignments.map(r=>r.id))+1,legacy_id:'placement-'+a.id+'-'+crypto.randomUUID(),
          candidate_id:a.candidate_id,job_id:a.job_id,tenant_id:tenant,replaces:args.replaces,start_date:args.starts,
          pay_rate:args.pay,bill_rate:args.bill,status:to,updated_at:at};
        db.assignments.push(saved);
        extra={replaces:args.replaces,instant:args.instant,zone:args.zone,cleared:true};
      }else{
        const ending=args.operation==='End';
        const absent=args.operation==='NoShow';
        const cancel=ending||absent||args.operation==='CancelSeat';
        if(!cancel && args.operation!=='Start') return fail('Invalid action');
        saved=db.assignments.find(r=>r.id===args.reservation&&r.candidate_id===a.candidate_id&&r.job_id===a.job_id);
        if(!saved||latest?.assignmentId!==saved.id) return fail('Missing reservation');
        to=ending?'Assignment Ended':absent?'No-show':cancel?'Hired':'Active Assignment';
        if(latest.seen===args.seen && a.status===to && latest.note===args.reason && latest.cleared===args.cleared)
          return receipt(saved.id);
        if(a.updated_at!==args.seen||saved.status!==(ending?'Active':'Scheduled')||a.status!==(ending?'Active Assignment':'Scheduled')) return fail('Stale');
        if(cancel && !args.reason?.trim()) return fail('Reason required');
        if(absent && !(Date.parse(at)>=Date.parse(latest.instant))) return fail('Too early');
        if(!cancel){
          if(blockers(readiness(db,a),siteDate(latest.zone)).length) return fail('Incomplete');
          if(!args.cleared||!latest.cleared||job.status!=='Open'||a.client_decision==='Rejected') return fail('Not cleared');
          if(!(Date.parse(at)>=Date.parse(latest.instant))) return fail('Too early');
        }
        if(ending){
          if(!latest.zone) return fail('Missing site time zone');
          saved.end_date=siteDate(latest.zone);
          if(saved.end_date<saved.start_date) return fail('Invalid end date');
        }
        saved.status=ending?'Ended':absent?'No-show':cancel?'Cancelled':'Active';
        saved.updated_at=at;
        extra={zone:latest.zone,endDate:saved.end_date,note:args.reason,cleared:args.cleared};
      }
      a.history=[...(a.history||[]),{at,by:user.email,from:a.status,to,assignmentId:saved.id,seen:args.seen,...extra}];
      a.status=to;
      a.updated_at=at;
      persist(db);
      return receipt(saved.id);
    };
    return navigator.locks ? navigator.locks.request('review-placement',execute) : execute();
  }
  const db=read();
  if(account==='client'){
    const assigned=db.timesheets.filter(t=>expand(db,t).assignments?.jobs?.client_id===user.client_id);
    if(name==='client_time_queue') return result(assigned.map(t=>({
      id:String(t.id),version:t.updated_at,candidateName:expand(db,t).candidates?.name,
      jobTitle:expand(db,t).assignments.jobs.title,weekEnding:t.week_ending,
      totalHours:days.reduce((s,d)=>s+t['hours_'+d],0),clientStatus:t.client_approval_status,
      clientDecidedAt:t.client_decided_at,clientDecisionNote:t.approver_note,_sortDate:t.updated_at
    })));
    if(name==='decide_client_time'){
      const t=assigned.find(r=>same(r.id,args.sheet)&&r.updated_at===args.seen&&r.client_approval_status==='Submitted');
      if(!t || !['Approved','Rejected'].includes(args.decision)) return fail('Refresh the queue');
      Object.assign(t,{status:args.decision,client_approval_status:args.decision,approver_note:args.note,
        client_decided_at:now(),updated_at:now()});
      persist(db);
      return result(String(t.id));
    }
  }
  if(account==='admin'&&name==='save_paid_draft'){
    const d=args.p_draft;
    const previous=db.invoices.find(i=>i.legacy_id===d.legacy_id);
    if(previous) return JSON.stringify(previous.line_items)===JSON.stringify(d.line_items)?result(previous.id):fail('Conflict');
    const sheets=d.line_items.map(l=>db.timesheets.find(t=>same(t.legacy_id,l.timesheetId)));
    if(!sheets.length||new Set(sheets).size!==sheets.length||sheets.some(t=>!t||t.invoice_id||t.payroll_status!=='Paid'||t.status!=='Approved')) return fail('Refresh payroll');
    const id=Math.max(0,...db.invoices.map(i=>i.id))+1;
    db.invoices.push({...d,id});
    for(const t of sheets)t.invoice_id=id;
    persist(db);
    return result(id);
  }
  return unsupported();
}
export const supabase={from,rpc,auth:{
  getSession:async()=>result({session:{user}}),getUser:async()=>result({user}),
  onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
  signOut:async()=>{sessionStorage.removeItem('review-role');location.reload();return result(null);},
  signInWithPassword:unsupported,updateUser:unsupported,resetPasswordForEmail:unsupported,
}};
