import React,{useState,useEffect,useRef} from 'react';
import {supabase} from '@/lib/supabase';
import {accountKey,checkAccount,priorities,readOffice,saveOffice} from '@/lib/office';

export const field='block w-full mt-1 px-3 py-2 border rounded-lg bg-white text-slate-900';
export const button='rounded-lg bg-blue-700 text-white px-4 py-2 font-medium disabled:opacity-50';
export function useOffice(kind,scope=null){
  const [rows,setRows]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let live=true;
    setRows(null);setError('');
    readOffice(supabase,kind,scope).then(data=>{if(live)setRows(data);}).catch(e=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[scope,kind,revision]);
  async function save(id,version,body){
    if(lock.current||scope==null||!rows)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const record=await saveOffice(supabase,kind,scope,id,version,body);
      setRows(prev=>[record,...prev.filter(r=>r.id!==id)]);
      window.dispatchEvent(new Event('office-saved'));
      return record;
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  return {rows,error,busy,save,refresh:()=>reload(v=>v+1)};
}
export function Notice({state}){
  return state.error?<p role="alert" className="text-red-700 my-2">{state.error} <button type="button" className="underline" onClick={state.refresh}>Refresh records</button></p>:
    !state.rows?<p>Loading records…</p>:null;
}
export function AccountPlan({company,contacts,email}){
  const scope=company.supabaseClientId;
  const state=useOffice('account',scope);
  const saved=state.rows?.[0];
  const [draft,setDraft]=useState(null);
  const [warning,warn]=useState('');
  useEffect(()=>{if(!state.rows)setDraft(null);},[state.rows]);
  function change(key){return {value:draft[key],onChange:e=>setDraft({...draft,[key]:e.target.value})};}
  const primary=contacts.find(c=>String(c.supabaseContactId)===saved?.body.contact);
  return <section className="bg-white border rounded-xl p-4 mb-4 text-sm">
    <div className="flex justify-between items-center"><h2 className="font-semibold text-base">Account plan</h2>
      {!draft&&state.rows&&<button className="text-blue-700 font-medium" onClick={()=>setDraft(saved?.body||{owner:email,priority:'Standard',contact:'',summary:''})}>
        {saved?'Edit plan':'Set account owner'}</button>}
    </div>
    <Notice state={state}/>
    {saved&&!draft&&<div className="space-y-1 mt-2">
      <p>{saved.body.priority} priority · {saved.body.owner}</p>
      <p>Decision contact · {primary?.name||'Unconfirmed'} {primary?.title}</p>
      <p className="whitespace-pre-wrap">{saved.body.summary}</p>
      <p className="text-xs text-slate-500">Updated by {saved.by} · {new Date(saved.at).toLocaleString()}</p>
    </div>}
    {draft&&state.rows&&<form className="mt-3 space-y-3" onSubmit={async e=>{
      e.preventDefault();warn('');
      try{
        const body=checkAccount(draft,contacts,scope);
        if(await state.save(accountKey(scope),saved?.version||0,body))setDraft(null);
      }catch(err){warn(err.message);}
    }}>
      <div className="grid md:grid-cols-3 gap-3">
        <label>Account owner email<input type="email" required className={field} {...change('owner')}/></label>
        <label>Priority<select className={field} {...change('priority')}>{priorities.map(p=><option key={p}>{p}</option>)}</select></label>
        <label>Decision contact<select className={field} {...change('contact')}><option value="">Unconfirmed</option>
          {contacts.filter(c=>c.supabaseContactId).map(c=><option key={c.id} value={c.supabaseContactId}>{c.name} · {c.title||c.email}</option>)}</select></label>
      </div>
      <label className="block">Staffing needs and decision process<textarea className={field} maxLength={1200} {...change('summary')}/></label>
      {warning&&<p role="alert">{warning}</p>}
      <button className={button} disabled={state.busy}>Save account plan</button>
      <button type="button" className="ml-4 underline" onClick={()=>setDraft(null)}>Cancel</button>
    </form>}
  </section>;
}
