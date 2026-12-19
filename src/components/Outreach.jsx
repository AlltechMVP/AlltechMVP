import React,{useState} from 'react';
import {createPortal} from 'react-dom';
import {channels,outreachBody} from '@/lib/office';
import {button,field,Notice,useOffice} from './Office';
import {useAuth} from '@/context/AuthContext.jsx';

function Journal({row,close}){
  const state=useOffice('outreach',row.id);
  const {profile,session}=useAuth();
  const initial={channel:'Phone',direction:'Outbound',note:'',next:'',due:'',owner:profile?.email||session?.user?.email||''};
  const [form,setForm]=useState(initial);
  const [warning,warn]=useState('');
  const [id,setId]=useState(()=>crypto.randomUUID());
  const bind=k=>({value:form[k],onChange:e=>setForm({...form,[k]:e.target.value})});
  async function log(e){
    e.preventDefault();warn('');
    try{
      if(await state.save(id,0,outreachBody(form,row))){setForm(initial);setId(crypto.randomUUID());}
    }catch(err){warn(err.message);}
  }
  return createPortal(<div className="fixed inset-0 bg-slate-950/50 z-50 overflow-y-auto p-4">
    <section role="dialog" aria-modal="true" aria-label="Communication history" className="max-w-2xl mx-auto my-6 rounded-xl bg-white text-sm text-slate-900 p-5 space-y-3">
      <div className="flex justify-between"><h2 className="text-lg font-semibold">{row.name} · {row.jobTitle||row.job}</h2>
        <button disabled={state.busy} className="underline" onClick={close}>Close history</button></div>
      <p>Record past conversations for this application. Saving does not send a message.</p>
      <Notice state={state}/>
      {state.rows&&<>
        <form onSubmit={log}><fieldset disabled={state.busy} className="grid grid-cols-2 gap-3">
          <label>Channel<select className={field} {...bind('channel')}>{channels.map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Direction<select className={field} {...bind('direction')}><option>Outbound</option><option>Inbound</option></select></label>
          <label className="col-span-2">Interaction summary<textarea className={field} required maxLength={1500} {...bind('note')}/></label>
          <label className="col-span-2">Follow-up action (optional)<input className={field} maxLength={240} {...bind('next')}/></label>
          <label>Follow-up date<input type="date" className={field} {...bind('due')}/></label>
          <label>Assigned to<input type="email" className={field} {...bind('owner')}/></label>
          {warning&&<p className="text-red-700 col-span-2" role="alert">{warning}</p>}
          <button className={button}>Log interaction</button>
        </fieldset></form>
        <h3 className="font-semibold">Communication history ({state.rows.length})</h3>
        <ul className="divide-y">{state.rows.map(r=><li key={r.id} className="py-3 space-y-1">
          <p className="font-medium">{r.body.direction} · {r.body.channel}</p>
          <p className="whitespace-pre-wrap break-words">{r.body.note}</p>
          <p className="text-slate-600 text-xs">Logged by {r.history[0].by} · {new Date(r.history[0].at).toLocaleString()}</p>
          {r.body.due&&<div className="bg-slate-50 p-2 rounded">
            <p>{r.body.next} · {r.body.due} · {r.body.owner}</p>
            {r.body.done&&<p>Completed by {r.by} · {new Date(r.at).toLocaleString()}</p>}
            <button disabled={state.busy} className="underline" onClick={()=>state.save(r.id,r.version,{...r.body,done:!r.body.done})}>
              {r.body.done?'Reopen follow-up':'Complete follow-up'}
            </button>
          </div>}
        </li>)}</ul>
      </>}
    </section>
  </div>,document.body);
}
export default function Outreach({row}){
  const [open,setOpen]=useState(false);
  return <><button type="button" className="font-medium underline text-blue-800" onClick={()=>setOpen(true)}>Communications</button>
    {open&&<Journal key={row.id} row={row} close={()=>setOpen(false)}/>}</>;
}
