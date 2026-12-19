import {documents,validateDocuments} from './documents.js';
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
  const warning=day && !record.documents && expiry(record,day);
  const gaps=day && record.documents ? documents(record).flatMap(d=>{
    const state=expiry(d,day);
    return state && state!=='Renew soon' ? [d.label+' · '+state] : [];
  }):[];
  return [...gaps,...(warning && warning!=='Renew soon'?[warning]:[]),...(record.missing || []), ...checks.filter(([key])=>record[key]!==true).map(([,label])=>label)];
}
export async function review(db,row,entry=null) {
  const items=entry?documents(entry):null;
  const {data,error}=await db.rpc('placement_review',{
    application:row.id,person:row.candidateId,job:row.jobId,
    revision:entry?.revision??null,packet:entry?.packet??null,site:entry?.site??null,items,valid_until:items?validateDocuments(items):null
  });
  if(error || data?.application!==row.id || !Number.isInteger(data.revision) || !Array.isArray(data.missing))
    throw Error('Review unavailable or changed. Reload before continuing.');
  return data;
}

export function requirementDay(row,now=new Date()){
  const event=row.history?.at(-1);
  const today=siteDate(event?.zone||'UTC',now);
  if(row.status!=='Scheduled'||!event?.instant||!event.zone)return today;
  return [today,siteDate(event.zone,new Date(event.instant))].sort().at(-1);
}
export function renewalItems(row,record,now=new Date()){
  const day=requirementDay(row,now);
  if(!record)return [{label:'Review unavailable',level:0,day}];
  const gaps=blockers(record).map(label=>({label,level:0,day}));
  for(const d of documents(record)){
    const note=expiry(d,day);
    if(note) gaps.push({label:d.label+' · '+note,through:d.through,level:note==='Renew soon'?1:0,day});
  }
  return gaps;
}
