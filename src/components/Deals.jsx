import React,{useState,useEffect} from 'react';
import {Link} from 'react-router-dom';
import {button,field,useOffice,Notice} from './Office';
import {dealBody,stages,isOpen,dollars,pipelineTotals} from '@/lib/office';

export default function Deals({company,contacts=[],email='',companies=[]}){
  const state=useOffice('deal',company?.supabaseClientId);
  const [draft,setDraft]=useState(null);
  const [warning,warn]=useState('');
  const [filter,setFilter]=useState('Open');
  const [owner,setOwner]=useState('');
  useEffect(()=>{if(!state.rows)setDraft(null);},[state.rows]);
  const visible=(state.rows||[]).filter(r=>(company||companies.some(c=>c.supabaseClientId===r.scope))&&
    r.body.owner.includes(owner.trim().toLowerCase()));
  const totals=pipelineTotals(visible);
  const rows=visible.filter(r=>filter==='All'||(filter==='Open'?isOpen(r.body.stage):filter===r.body.stage));
  function edit(r){
    warn('');
    const b=r?.body;
    setDraft({id:r?.id||crypto.randomUUID(),version:r?.version||0,title:'',stage:'Discovery',owner:email,
      next:'',due:'',outcome:'',contact:'',...b,value:b?.weekly==null?'':(b.weekly/100).toFixed(2)});
  }
  const bind=k=>({value:draft[k],onChange:e=>setDraft({...draft,[k]:e.target.value})});
  async function save(e){
    e.preventDefault();warn('');
    try{
      const body=dealBody(draft);
      if(await state.save(draft.id,draft.version,body)){
        setDraft(null);setFilter('All');setOwner('');
      }
    }catch(err){warn(err.message);}
  }
  return <section className="p-4 border rounded-xl bg-white mb-4 text-sm space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold text-base">Sales opportunities</h2>
      {company&&state.rows&&!draft&&<button className={button} onClick={()=>edit()}>New opportunity</button>}
    </div>
    <Notice state={state}/>
    {state.rows&&<>
      <div className="flex flex-wrap gap-3 items-center">
        <label>Stage filter <select className="border rounded p-1" value={filter} onChange={e=>setFilter(e.target.value)}>
          {['Open','All',...stages].map(s=><option key={s}>{s}</option>)}</select></label>
        <input className="border rounded p-1" aria-label="Filter by deal owner" placeholder="Filter by owner" value={owner} onChange={e=>setOwner(e.target.value)}/>
        <span className="text-slate-600">All open stages · {totals.open} open · {dollars(totals.weekly)} estimated weekly billings · {totals.unknown} unpriced</span>
      </div>
      {draft&&<form onSubmit={save} className="p-3 bg-slate-50 rounded-lg">
        <fieldset disabled={state.busy} className="grid md:grid-cols-3 gap-3">
          <label>Opportunity name<input required className={field} maxLength={120} {...bind('title')}/></label>
          <label>Deal stage<select className={field} {...bind('stage')}>{stages.map(s=><option key={s}>{s}</option>)}</select></label>
          <label>Deal owner email<input required type="email" className={field} {...bind('owner')}/></label>
          <label>Buyer<select className={field} {...bind('contact')}><option value="">Unconfirmed</option>
            {contacts.filter(c=>c.supabaseContactId).map(c=><option key={c.id} value={c.supabaseContactId}>{c.name}</option>)}</select></label>
          <label>Estimated weekly billings ($)<input type="number" min="0" step="0.01" placeholder="Unknown" className={field} {...bind('value')}/></label>
          {isOpen(draft.stage)?<>
            <label>Next action due<input type="date" required className={field} {...bind('due')}/></label>
            <label className="md:col-span-3">Next action<input maxLength={240} required className={field} {...bind('next')}/></label>
          </>:<label>Closing reason<input required maxLength={240} className={field} {...bind('outcome')}/></label>}
          {warning&&<p role="alert" className="text-red-700">{warning}</p>}
          <button className={button}>Save opportunity</button>
          <button type="button" onClick={()=>setDraft(null)}>Cancel</button>
        </fieldset>
      </form>}
      {!rows.length&&!draft&&<p className="text-slate-500">No matching opportunities. Add one from a company record.</p>}
      <ul className="divide-y">{rows.map(r=>{
        const b=r.body,c=company||companies.find(c=>c.supabaseClientId===r.scope);
        return <li key={r.id} className="py-3">
          <div className="flex flex-wrap gap-3 items-center">
            <Link className="font-medium text-blue-800 underline" to={'/companies/'+c.id}>{c.name}</Link>
            <strong>{b.title}</strong><span className="bg-blue-50 text-blue-900 px-2 py-1 rounded">{b.stage}</span>
            <span>{b.weekly==null?'Unpriced':dollars(b.weekly)+'/week'}</span>
            {company&&!draft&&<button className="ml-auto underline" onClick={()=>edit(r)}>Edit opportunity</button>}
          </div>
          <p className="mt-1">{b.owner} · {b.due?b.due+' · '+b.next:b.outcome}</p>
          <details className="text-xs text-slate-600 mt-1"><summary className="cursor-pointer">History ({r.version})</summary>
            {r.history.map(h=><p key={h.version}>{new Date(h.at).toLocaleString()} · {h.by} · {h.body.stage} · {h.body.next||h.body.outcome}</p>)}
          </details>
        </li>;
      })}</ul>
    </>}
  </section>;
}
