import React,{useEffect,useState} from 'react';
import {fetchApplications} from '@/lib/pipeline';
import {vacancies} from '@/lib/placement';

export default function Replacement({row,value,onChange}){
  const [options,setOptions]=useState(null);
  useEffect(()=>{
    let live=true;
    fetchApplications({jobId:row.jobId}).then(rows=>{
      if(live)setOptions(vacancies(rows,row));
    }).catch(()=>{if(live)setOptions(false);});
    return ()=>{live=false;};
  },[row.jobId,row.candidateId]);
  if(options===false) return <p className="text-amber-800">Could not load absences. Refresh before scheduling a replacement.</p>;
  if(!options) return <p>Checking open replacements…</p>;
  if(!options.length) return null;
  return <label className="block text-sm">Replacement for
    <select className="block border rounded p-2 w-full" value={value||''} onChange={e=>onChange(e.target.value)}>
      <option value="">Regular placement</option>
      {options.map(x=><option key={x.id} value={x.id}>{x.name} · no-show #{x.id}</option>)}
    </select>
    <span className="text-xs">Verify the new worker’s availability and terms separately.</span>
  </label>;
}
