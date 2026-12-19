// Separate staff review on each application. Never mark worker tasks complete here.
export const checks = [
  ['packet','Onboarding packet reviewed'],
  ['site','Site requirements verified']
];
export function blockers(record) {
  if (!record) return ['Review unavailable'];
  return [...(record.missing || []), ...checks.filter(([key])=>record[key]!==true).map(([,label])=>label)];
}
export async function review(db,row,entry=null) {
  const {data,error}=await db.rpc('placement_review',{
    application:row.id,person:row.candidateId,job:row.jobId,
    revision:entry?.revision??null,packet:entry?.packet??null,site:entry?.site??null
  });
  if(error || data?.application!==row.id || !Number.isInteger(data.revision) || !Array.isArray(data.missing))
    throw Error('Review unavailable or changed. Reload before continuing.');
  return data;
}
