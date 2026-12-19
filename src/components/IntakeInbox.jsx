import React,{useEffect,useRef,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {proposal,recordDecision} from '@/lib/intakeAttempts';

function IntakeCard({entry,reload}){
  const [choice,setChoice]=useState('');
  const [note,setNote]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const {answers,events,matches}=entry;
  const last=events.at(-1);
  const pending=!last||last.operation==='Reopen';
  const proposed=['Link','Create'].includes(last?.operation);
  const selected=matches.find(m=>m.id===last?.person);
  async function decide(op){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(op==='Reopen'&&!note.trim())throw Error('Enter the reason for reopening.');
      const payload=op==='Propose'?proposal(entry,choice,note):{
        attempt:entry.id,revision:events.length,operation:op,person:null,
        reason:op==='Publish'?'Verified and confirmed':note.trim()
      };
      await recordDecision(supabase,payload);
      await reload();
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  return <article className="p-4 border rounded-lg bg-white space-y-3">
    <header className="flex justify-between flex-wrap gap-2">
      <strong>{answers.name} · {entry.title}</strong>
      <span className="text-slate-600">{new Date(entry.at).toLocaleString()} · {entry.id.slice(0,8)}</span>
    </header>
    <div className="rounded bg-slate-50 p-3 break-words">
      <p>{answers.email} · {answers.phone||'No phone provided'}</p>
      <p className="whitespace-pre-wrap">{answers.answer||'No additional answer'}</p>
    </div>
    {!!events.length && <ol className="border-l-2 pl-3 space-y-2">{events.map((e,i)=>
      <li key={i}><strong>{e.operation}</strong> · {e.name||'New profile'} · {e.reason}
        {e.application && <p>Application #{e.application} · {e.stage}{e.created?' · created':''}</p>}
        <p className="text-xs text-slate-600">{e.by} · {new Date(e.at).toLocaleString()}</p>
      </li>)}</ol>}
    {last?.operation==='Publish' && <p className="font-medium text-green-800">
      {last.created?'Created application':'Linked to existing application'} #{last.application} · {last.stage} at confirmation
    </p>}
    {!pending && <fieldset disabled={busy} className="space-y-2">
      {proposed && <>
        <p className="text-blue-900">{last.operation==='Create'?'Create a separate profile':
          selected ? 'Link to '+selected.name+' · '+selected.email+' · '+(selected.stage||'New application'):'Match changed. Reopen and verify.'}</p>
        <p>Existing profile fields, stage and history will stay unchanged.</p>
        <button type="button" className="rounded bg-blue-700 text-white px-3 py-2"
          disabled={last.operation==='Link'&&!selected} onClick={()=>decide('Publish')}>Confirm match</button>
      </>}
      {last.created && <p className="text-amber-800">Reopening separates this receipt only. Review the created application separately before continuing.</p>}
      <label className="block">Correction reason
        <input className="block w-full rounded border p-2" maxLength={240} value={note} onChange={e=>setNote(e.target.value)}/>
      </label>
      <button type="button" className="text-blue-800 underline" onClick={()=>decide('Reopen')}>Reopen match</button>
    </fieldset>}
    {pending && <fieldset disabled={busy} className="space-y-2">
      <legend className="font-medium mb-1">Verify identity before linking</legend>
      {matches.map(m=><label key={m.id} className="block border p-2 rounded">
        <input type="radio" name={entry.id} checked={choice===m.id} onChange={()=>setChoice(m.id)}/>
        {' '}{m.name} · {m.email} · {m.signal} · {m.stage||'No application on this order'}
      </label>)}
      {matches.some(m=>m.signal==='Email')?<p>This email is in use. Leave pending if identity is uncertain.</p>:
        <label className="block"><input type="radio" name={entry.id} checked={choice==='new'} onChange={()=>setChoice('new')}/> Create separate profile</label>}
      <label className="block">Verification reason
        <input className="w-full block rounded border p-2" maxLength={240} value={note} onChange={e=>setNote(e.target.value)}/>
      </label>
      <button type="button" className="rounded bg-blue-700 text-white px-3 py-2" onClick={()=>decide('Propose')}>Save proposed match</button>
    </fieldset>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </article>;
}
export default function IntakeInbox({refresh}){
  const [open,setOpen]=useState(false);
  const [items,setItems]=useState(null);
  const [error,setError]=useState('');
  const [filter,setFilter]=useState('All');
  const [query,setQuery]=useState('');
  const ticket=useRef(0);
  async function load(){
    const current=++ticket.current;
    setError('');setItems(null);
    try{
      const {data,error}=await supabase.rpc('intake_queue',{});
      if(error||!Array.isArray(data))throw Error();
      if(current===ticket.current)setItems(data);
    }catch{if(current===ticket.current)setError('Could not load submissions. Retry before making decisions.');}
  }
  useEffect(()=>{if(open)load();return ()=>{ticket.current++;};},[open]);
  const visible=items?.filter(t=>{
    const op=t.events.at(-1)?.operation;
    const state=op==='Publish'?'Confirmed':!op||op==='Reopen'?'Pending':'Proposed';
    return filter==='All'||filter===state;
  }).filter(t=>[t.answers.name,t.answers.email,t.title,t.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="mb-3 rounded-lg border p-3 text-sm bg-white">
    <button type="button" className="font-semibold text-blue-800" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {open?'Hide':'Review'} applicant submissions
    </button>
    {open && <>
      <button type="button" className="ml-4 underline" onClick={load}>Reload submissions</button>
      <p className="my-2">Review each receipt separately. A shared phone alone cannot establish identity.</p>
      <label className="block mb-2">Review status <select className="border rounded p-1" value={filter} onChange={e=>setFilter(e.target.value)}>
        {['All','Pending','Proposed','Confirmed'].map(s=><option key={s}>{s}</option>)}
      </select></label>
      <input className="w-full border rounded p-2" placeholder="Search by name, email, job or receipt" value={query} onChange={e=>setQuery(e.target.value)}/>
      {error?<p role="alert">{error}</p>:!items?<p>Loading submissions…</p>:!visible.length?<p>No matching submissions.</p>:
        <div className="grid lg:grid-cols-2 gap-3 my-3 max-h-[36rem] overflow-auto bg-slate-50 p-2">
          {visible.map(entry=><IntakeCard key={entry.id} entry={entry} reload={async()=>{await load();await refresh();}}/>)}
        </div>}
    </>}
  </section>;
}
