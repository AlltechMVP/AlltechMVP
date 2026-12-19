// Work dates, not current clearance, determine whether prior hours can be reported.
export function canReport(a) {
  return Boolean(a?.startDate && (a.status==='Active'||(a.status==='Ended'&&a.endDate)));
}
export function timeIssue(a,dates,hours){
  if(!canReport(a)) return 'This assignment has no confirmed work period. Check with your recruiter.';
  if(dates.length!==7||hours.length!==7) return 'Select a full week.';
  for(let i=0;i<7;i++){
    const h=Number(hours[i]);
    if(!Number.isFinite(h)||h<0||h>24) return 'Check the hours for '+dates[i]+'.';
    if(h && (!dates[i]||dates[i]<a.startDate||(a.endDate && dates[i]>a.endDate)))
      return dates[i]+' falls outside this assignment. Keep your hours and request a date correction.';
  }
  return '';
}
