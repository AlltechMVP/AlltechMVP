import React,{useRef,useState} from 'react';
import {supabase} from '@/lib/supabase';
import {attemptPayload,submitAttempt} from '@/lib/intakeAttempts';

export default function ApplyForm({job,name,email,onClose,onSaved}){
  const [form,setForm]=useState({name,email,phone:'',answer:''});
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef(null);
  const lock=useRef(false);
  function field(key){
    return {value:form[key],onChange:e=>{
      setForm({...form,[key]:e.target.value});
      setError('');
    }};
  }
  async function send(e){
    e.preventDefault();
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const snapshot=JSON.stringify([job.id,form]);
      if(pending.current?.snapshot!==snapshot) pending.current={snapshot,id:crypto.randomUUID()};
      const receipt=await submitAttempt(supabase,attemptPayload(form,job.id,pending.current.id));
      onSaved(receipt);
    }catch(e){setError(e.message||'Could not confirm receipt. Retry with the same answers.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <form onSubmit={send} className="mb-5 p-4 bg-white border rounded-xl shadow-sm text-sm">
    <h2 className="text-lg font-semibold">Apply to {job.title}</h2>
    <p>{job.client_name} · {job.location}</p>
    <p className="text-slate-600 my-2">Each submission goes to recruiter review. Updates keep your earlier answers on file.</p>
    <fieldset className="space-y-3" disabled={busy}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label>Full name<input className="block w-full border rounded p-2" required maxLength={120} {...field('name')}/></label>
        <label>Email<input className="block w-full border rounded p-2" type="email" required maxLength={254} {...field('email')}/></label>
        <label>Phone (optional)<input className="block w-full border rounded p-2" type="tel" maxLength={40} {...field('phone')}/></label>
      </div>
      <label className="block">Availability or changes (optional)
        <textarea className="block w-full border rounded p-2" maxLength={500} {...field('answer')}/>
      </label>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <button type="submit" className="rounded bg-blue-700 px-4 py-2 text-white">{busy?'Saving…':'Submit application'}</button>
      <button type="button" className="ml-4 underline" onClick={onClose}>Cancel</button>
    </fieldset>
  </form>;
}
