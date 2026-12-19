// Resolve a site wall clock independently of the recruiter's browser zone.
// Reject skipped and repeated clock times instead of guessing a DST offset.
export function siteInstant(date,time,zone) {
  if (!zone || !/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d$/.test(time))
    throw Error('Choose the site date, time and time zone.');
  const wall = date+'T'+time;
  const base = Date.parse(wall+'Z');
  const fmt = new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const local = t => fmt.format(t).replace(' ','T');
  const hits = new Set();
  for (const delta of [-86400000,0,86400000]) {
    const probe = base + delta;
    const instant = base + probe - Date.parse(local(probe)+'Z');
    if (local(instant)===wall) hits.add(instant);
  }
  if(hits.size!==1) throw Error('Invalid or ambiguous site time. Choose a different start.');
  return new Date([...hits][0]).toISOString();
}
export function coverage(job,rows) {
  const count = status => rows.filter(r=>String(r.jobId ?? r.job_id)===String(job.id) && r.status===status).length;
  const reserved=count('Scheduled'), active=count('Active');
  const available=Number.isInteger(job.openings) ? Math.max(0,job.openings-reserved-active) : null;
  return {reserved,active,available};
}
export async function transition(db,row,action,fields) {
  const ending=action==='End';
  if(ending ? row.status!=='Active Assignment' : row.status!=='Scheduled' || !['Start','CancelSeat','NoShow'].includes(action)) throw Error('Refresh this placement.');
  const cancel=action!=='Start';
  if(cancel && !fields.reason?.trim()) throw Error('Enter a reason for releasing this seat.');
  if(!cancel && fields.cleared!==true) throw Error('Confirm clearance and arrival first.');
  const {data,error}=await db.rpc('change_scheduled_placement',{
    application:row.id,person:row.candidateId,job:row.jobId,seen:row.updatedAt,
    reservation:row.history.at(-1).assignmentId,operation:action,reason:fields.reason?.trim()||null,
    cleared:fields.cleared===true
  });
  if(error?.message==='Incomplete') throw Error('Complete and save the onboarding review for this order first.');
  if(error?.message==='Too early') throw Error('The site start time has not arrived.');
  if(error || !data?.assignment_id || data.application_id!==row.id || data.status!==(ending?'Assignment Ended':action==='NoShow'?'No-show':cancel?'Hired':'Active Assignment'))
    throw Error('Change unconfirmed. Refresh the order before retrying.');
  return data;
}

// Link only to a confirmed absence on this order. A cancelled replacement releases the link.
export function vacancies(rows,row){
  const same=rows.filter(r=>String(r.jobId)===String(row.jobId));
  const occupied=new Set(same.flatMap(r=>(r.history||[]).filter(e=>e.replaces &&
    !(r.history||[]).some(x=>x.assignmentId===e.assignmentId && x.from==='Scheduled' && x.to==='Hired'))
    .map(e=>String(e.replaces))));
  return same.filter(r=>r.status==='No-show' && r.candidateId!==row.candidateId)
    .map(r=>({name:r.name,id:r.history?.at(-1)?.assignmentId}))
    .filter(r=>r.id && !occupied.has(String(r.id)));
}
