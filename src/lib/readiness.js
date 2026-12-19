// Separate staff review on each application. Never mark worker tasks complete here.
export const checks = [
  ['packet','Onboarding packet reviewed'],
  ['site','Site requirements verified']
];
export function siteDate(zone,now=new Date()){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
export function expiry(record,day) {
  if(!record?.through) return 'Validity date missing';
  if(record.through < day) return 'Expired before required date';
  const days=(Date.parse(record.through)-Date.parse(day))/86400000;
  if(!Number.isFinite(days)) return 'Invalid validity date';
  return days<=7 ? 'Renew soon' : '';
}
export function blockers(record,day) {
  if (!record) return ['Review unavailable'];
  const warning=day && expiry(record,day);
  return [...(warning && warning!=='Renew soon'?[warning]:[]),...(record.missing || []), ...checks.filter(([key])=>record[key]!==true).map(([,label])=>label)];
}
export async function review(db,row,entry=null) {
  const {data,error}=await db.rpc('placement_review',{
    application:row.id,person:row.candidateId,job:row.jobId,
    revision:entry?.revision??null,packet:entry?.packet??null,site:entry?.site??null,valid_until:entry?.through||null
  });
  if(error || data?.application!==row.id || !Number.isInteger(data.revision) || !Array.isArray(data.missing))
    throw Error('Review unavailable or changed. Reload before continuing.');
  return data;
}
