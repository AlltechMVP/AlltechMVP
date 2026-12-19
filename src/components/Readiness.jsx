import {documents} from '@/lib/documents';
import React,{useEffect,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {checks,blockers,review,expiry,siteDate} from '@/lib/readiness';

export default function Readiness({row}) {
  const [saved,setSaved]=useState(null);
  const [draft,setDraft]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [version,reload]=useState(0);
  useEffect(()=>{
    let current=true;
    setSaved(null);setDraft(null);setError('');
    review(supabase,row).then(r=>{if(current){setSaved(r);setDraft(r);}})
      .catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[row.id,row.updatedAt,version]);
  async function save(){
    setBusy(true);
    try {
      const r=await review(supabase,row,draft);
      setSaved(r);setDraft(r);setError('');
    } catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  const items=documents(draft);
  function change(i,patch){
    setDraft({...draft,documents:items.map((d,n)=>n===i?{...d,...patch}:d)});
  }
  const booking=row.status==='Scheduled' && row.history?.at(-1);
  const today=siteDate(booking?.zone||'UTC');
  const required=booking?.instant ? [today,siteDate(booking.zone,new Date(booking.instant))].sort().at(-1) : today;
  const missing=blockers(saved,required);
  const notice=expiry(saved,required);
  return <details className="rounded-lg border border-slate-200 p-2 min-w-48">
    <summary className="cursor-pointer font-medium">{error?'Refresh onboarding':!saved?'Checking onboarding…':
      missing.length?'Onboarding · '+missing.length+' outstanding':notice==='Renew soon'?'Onboarding · renew soon':'Onboarding reviewed'}</summary>
    {saved && <p className="my-1 text-slate-600">Required through {required} {booking?.zone||'(UTC estimate until scheduled)'}</p>}
    {saved && notice && <p className="text-amber-800">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {draft && <fieldset disabled={busy} className="my-2 space-y-2">
      <p>Staff review for this order</p>
      {draft.missing.map(label=><p key={label} className="text-amber-800">Worker pending · {label}</p>)}
      {checks.map(([key,label])=><label className="block" key={key}>
        <input type="checkbox" checked={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.checked})}/> {label}
      </label>)}
      <p className="font-medium">Order requirements</p>
      <p>Use labels only. Leave the date blank for missing or withdrawn items.</p>
      {items.map((item,i)=><div className="p-2 bg-slate-50 rounded space-y-1" key={i}>
        <label className="block">Requirement {i+1}
          <input className="block w-full border rounded p-1" maxLength={80} value={item.label}
            readOnly={!!saved.documents?.[i]} onChange={e=>change(i,{label:e.target.value})}/>
        </label>
        <label className="block">Valid through · {item.label}
          <input type="date" className="block border rounded p-1" value={item.through||''}
            onChange={e=>change(i,{through:e.target.value})}/>
        </label>
        <p className="text-amber-800">{expiry(item,required)}</p>
        {!saved.documents?.[i] && i>0 && <button type="button" onClick={()=>setDraft({...draft,documents:items.filter((_,n)=>n!==i)})}>Remove draft</button>}
      </div>)}
      {items.length<30 && <button type="button" className="underline" onClick={()=>setDraft({...draft,documents:[...items,{label:'',through:''}]})}>Add requirement</button>}
      {saved.at && <p>Last review · {new Date(saved.at).toLocaleString()} · {saved.by}</p>}
      <button type="button" className="rounded bg-slate-800 text-white px-2 py-1" disabled={draft===saved} onClick={save}>Save review</button>
    </fieldset>}
    <button type="button" disabled={busy} className="underline" onClick={()=>reload(v=>v+1)}>Reload review</button>
  </details>;
}
