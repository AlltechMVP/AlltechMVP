import {calendarDay} from './followQueue.js';
import {coverage} from './placement.js';

export function orderStats(jobs,assignments){
  const rows=jobs.filter(j=>j.status==='Open').map(job=>{
    const {reserved,active,available}=coverage(job,assignments);
    const capacity=Number.isInteger(job.openings)&&job.openings>=0?job.openings:null;
    return {job,reserved,active,capacity,available:capacity==null?null:available,
      excess:capacity==null?0:Math.max(0,reserved+active-capacity)};
  });
  const known=rows.filter(r=>r.capacity!==null);
  const sum=fn=>known.reduce((s,r)=>s+fn(r),0);
  const seats=sum(r=>r.capacity),filled=sum(r=>Math.min(r.capacity,r.active));
  return {rows,seats,filled,unknown:rows.length-known.length,available:sum(r=>r.available),
    reserved:sum(r=>r.reserved),excess:sum(r=>r.excess),rate:seats?100*filled/seats:null};
}

// Credit logged actions, never infer sourcing ownership or count a cancellation as a hire.
export function activityStats(apps,outreach,from='',to=''){
  const result=new Map(),seen=new Set();
  function record(actor,at,kind,key){
    if(!at||!Number.isFinite(Date.parse(at))||seen.has(key))return;
    const day=calendarDay(new Date(at));
    if((from&&day<from)||(to&&day>to))return;
    seen.add(key);
    const by=actor||'Unknown';
    if(!result.has(by))result.set(by,{by,touches:0,submitted:0,interviews:0,hires:0,starts:0,absences:0});
    result.get(by)[kind]++;
  }
  for(const a of apps){
    for(const e of a.history||[]){
      if(e.from===e.to)continue;
      const kind=({Submitted:'submitted',Interview:'interviews',Hired:'hires','Active Assignment':'starts','No-show':'absences'})[e.to];
      if(!kind||(kind==='hires'&&e.from==='Scheduled'))continue;
      if((kind==='starts'||kind==='absences')&&(!e.assignmentId||e.from!=='Scheduled'))continue;
      const key=kind+'-'+a.id+'-'+(e.assignmentId??e.at);
      record(e.by,e.at,kind,key);
    }
  }
  const ids=new Set(apps.map(a=>String(a.id)));
  for(const item of outreach){
    if(!ids.has(String(item.scope)))continue;
    const entry=item.history?.[0];
    record(entry?.by,entry?.at,'touches','touch-'+item.id);
  }
  return [...result.values()].sort((a,b)=>b.starts-a.starts||a.by.localeCompare(b.by));
}
