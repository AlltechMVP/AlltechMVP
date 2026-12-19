import React,{useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {supabase} from '@/lib/supabase';
import {fetchFollowUps,fetchApplications} from '@/lib/pipeline';
import {useCapabilities} from '@/lib/capabilities';
import {readOffice} from '@/lib/office';
import {followQueue} from '@/lib/followQueue';

export default function FollowQueue({companies=[]}){
  const {hasCapability}=useCapabilities();
  const crm=companies.length>0&&hasCapability('crm.manage');
  const recruiting=hasCapability('pipeline.manage');
  const [open,setOpen]=useState(false);
  const [data,setData]=useState(null);
  const [failed,setFailed]=useState([]);
  const [filter,setFilter]=useState('All');
  const [owner,setOwner]=useState('');
  const [version,refresh]=useState(0);
  useEffect(()=>{
    if(!open)return;
    let live=true;
    const reload=()=>refresh(v=>v+1);
    const sources={};
    if(crm){sources.tasks=fetchFollowUps();sources.deals=readOffice(supabase,'deal');}
    if(recruiting){sources.apps=fetchApplications();sources.outreach=readOffice(supabase,'outreach');}
    setData(null);
    Promise.allSettled(Object.values(sources)).then(results=>{
      if(!live)return;
      const out={},errors=[];
      Object.keys(sources).forEach((k,i)=>{if(results[i].status==='fulfilled')out[k]=results[i].value;else errors.push(k);});
      setData(out);setFailed(errors);
    });
    window.addEventListener('office-saved',reload);
    window.addEventListener('focus',reload);
    return ()=>{live=false;window.removeEventListener('office-saved',reload);window.removeEventListener('focus',reload);};
  },[crm,recruiting,version,open]);
  if(!crm&&!recruiting)return null;
  const rows=followQueue({...data,companies}).filter(x=>x.owner.toLowerCase().includes(owner.trim().toLowerCase()));
  const visible=rows.filter(x=>filter==='All'||filter===x.bucket);
  return <section className="p-3 bg-white rounded-xl border mb-3 text-sm">
    <button className="font-semibold text-blue-800" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {open?'Hide':'Show'} {crm?'follow-ups':'recruiting follow-ups'}
    </button>
    {open&&<>
      <button className="underline ml-4" onClick={()=>refresh(v=>v+1)}>Refresh tasks</button>
      <div className="my-3 flex gap-2 flex-wrap">
        {['All','Overdue','Today','Upcoming','Undated'].map(k=><button key={k} className={filter===k?'rounded px-3 py-1 bg-slate-800 text-white':'rounded px-3 py-1 border'} onClick={()=>setFilter(k)}>
          {k} · {k==='All'?rows.length:rows.filter(x=>x.bucket===k).length}</button>)}
        <input className="border rounded px-2" aria-label="Filter task owner" value={owner} placeholder="Task owner" onChange={e=>setOwner(e.target.value)}/>
      </div>
      {!!failed.length&&<p role="alert">Incomplete list. Could not load {failed.join(', ')}.</p>}
      {!data?<p>Loading tasks…</p>:!visible.length?<p>No matching tasks in the available records.</p>:
        <ul className="divide-y max-h-72 overflow-auto">{visible.map(x=>
          <li key={x.key} className="py-2 flex justify-between gap-4">
            <div><Link className="font-medium text-blue-800 underline" to={x.to}>{x.name}</Link>
            <p>{x.kind} · {x.title}</p></div>
            <div className="text-right"><p className={x.bucket==='Overdue'?'font-medium text-red-700':''}>{x.at?new Date(x.at).toLocaleString():x.due||'Date missing'}</p>{x.owner}</div>
          </li>)}</ul>}
      <p className="mt-2 text-xs text-slate-600">Open the source record to update a task. Dates use your browser time zone. No reminders are sent.</p>
    </>}
  </section>;
}
