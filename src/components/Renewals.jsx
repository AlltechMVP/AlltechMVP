import React,{useState,useEffect} from 'react';
import {Link} from 'react-router-dom';
import {supabase} from '@/lib/supabase';
import {review,renewalItems} from '@/lib/readiness';

export default function Renewals({rows}){
  const [open,setOpen]=useState(false);
  const [list,setList]=useState(null);
  const [version,setVersion]=useState(0);
  useEffect(()=>{
    if(!open)return;
    let current=true;
    const reload=()=>setVersion(v=>v+1);
    window.addEventListener('placement-reviewed',reload);
    setList(null);
    async function refresh(){
      const targets=rows.filter(r=>['Hired','Scheduled','Active Assignment'].includes(r.status));
      const results=[];
      for(let i=0;current && i<targets.length;i+=6){
        await Promise.all(targets.slice(i,i+6).map(async row=>{
          const record=await review(supabase,row).catch(()=>null);
          const issues=renewalItems(row,record);
          if(issues.length)results.push({row,issues,level:Math.min(...issues.map(x=>x.level))});
        }));
      }
      if(current)setList(results.sort((a,b)=>a.level-b.level||a.row.name.localeCompare(b.row.name)));
    }
    refresh();
    return ()=>{current=false;window.removeEventListener('placement-reviewed',reload);};
  },[rows,open,version]);
  return <section className="mb-4 border rounded-lg bg-white p-3 text-sm">
    <button className="text-blue-800 font-semibold" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {open?'Hide':'Show'} renewal queue
    </button>
    {open && <>
      <button className="ml-4 underline" onClick={()=>setVersion(v=>v+1)}>Refresh queue</button>
      <p className="text-slate-600 mt-2">All accessible orders · missing, expired or due within 7 days of the required date. Active workers can still report hours.</p>
      {!list?<p>Checking requirements…</p>:!list.length?<p>No outstanding reviews found.</p>:
        <ul className="max-h-80 overflow-auto divide-y">{list.map(({row,issues,level})=>
          <li key={row.id} className="py-3 flex gap-3 flex-wrap justify-between">
            <div><Link className="font-semibold text-blue-800 underline" to={'/candidates/'+row.id}>{row.name}</Link>
              <p>{row.clientName} · {row.jobTitle||row.job} · {row.status}</p>
              <p className="text-slate-500">Required through {issues[0].day} · {row.history?.at(-1)?.zone||'UTC estimate'}</p>
            </div>
            <div className={level?'text-amber-800':'text-red-800'}>
              {issues.map((x,i)=><p key={i}>{x.label} {x.through||''}</p>)}
            </div>
          </li>)}</ul>}
    </>}
  </section>;
}
