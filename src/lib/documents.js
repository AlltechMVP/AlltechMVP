// Per-application metadata only. Labels must never contain identifiers.
export function documents(record){
  return record?.documents?.length ? record.documents : [
    {label:record?.through?'Previous review':'Site orientation',through:record?.through||''}
  ];
}
export function validDate(day){
  if(!/^\d{4}-\d\d-\d\d$/.test(day))return false;
  const stamp=Date.parse(day);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10)===day;
}
export function validateDocuments(rows,prior=[]){
  if(!Array.isArray(rows)||!rows.length||rows.length>30)throw Error('Enter 1 to 30 requirements.');
  const names=new Set();
  for(const item of rows){
    const name=item.label?.trim().toLowerCase();
    if(!name||name.length>80||names.has(name))throw Error('Use a different, nonempty name for each requirement.');
    if(item.through && !validDate(item.through))throw Error('Check the validity dates.');
    names.add(name);
  }
  if(prior.some((item,i)=>item.label!==rows[i]?.label))throw Error('Saved requirements must be retained.');
  return rows.some(r=>!r.through)?null:rows.map(r=>r.through).sort()[0];
}
