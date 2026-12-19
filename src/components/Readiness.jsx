import React,{useEffect,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {checks,blockers,review} from '@/lib/readiness';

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
  const missing=blockers(saved);
  return <details className="rounded-lg border border-slate-200 p-2 min-w-48">
    <summary className="cursor-pointer font-medium">{error?'Refresh onboarding':!saved?'Checking onboarding…':
      missing.length?'Onboarding · '+missing.length+' outstanding':'Onboarding reviewed'}</summary>
    {error && <p role="alert">{error}</p>}
    {draft && <fieldset disabled={busy||!!error} className="my-2 space-y-2">
      <p>Staff review for this order</p>
      {draft.missing.map(label=><p key={label} className="text-amber-800">Worker pending · {label}</p>)}
      {checks.map(([key,label])=><label className="block" key={key}>
        <input type="checkbox" checked={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.checked})}/> {label}
      </label>)}
      {saved.at && <p>Last review · {new Date(saved.at).toLocaleString()} · {saved.by}</p>}
      <button type="button" className="rounded bg-slate-800 text-white px-2 py-1" disabled={draft===saved} onClick={save}>Save review</button>
    </fieldset>}
    <button type="button" disabled={busy} className="underline" onClick={()=>reload(v=>v+1)}>Reload review</button>
  </details>;
}
