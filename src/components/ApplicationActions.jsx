import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/context/AuthContext.jsx';
import { useCapabilities } from '@/lib/capabilities';
import { useToasts } from '@/components/ui/ToastProvider.jsx';
import { getAllowedTransitions, getCandidates, setCandidates } from '@/utils/storage';
import { supabase } from '@/lib/supabase';
import { stepPatch, saveStep, place } from '@/lib/recruitingStep';

const labels = { Reviewed:'Review', Submitted:'Submit to client', Interview:'Schedule interview',
  Rejected:'Reject', Hired:'Mark hired', Place:'Create assignment' };
const display = stamp => new Date(stamp).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});

function mirror(row, patch) {
  const rows = getCandidates();
  const target = rows.find(r => r.supabaseApplicationId != null && String(r.supabaseApplicationId) === String(row.id))
    || rows.find(r => r.id === row.demoCandidateId && !r.supabaseApplicationId && row.legacyJobId &&
      String(r.submittedJobId) === String(row.legacyJobId) && r.email?.toLowerCase() === row.email?.toLowerCase());
  if (!target) return;
  Object.assign(target, { status:patch.status, statusHistory:patch.history, lastActionAt:patch.updated_at,
    supabasePersonId:row.candidateId, supabaseApplicationId:row.id,
    rejectedReason:patch.rejected_reason === undefined ? row.rejectedReason : patch.rejected_reason });
  if (patch.submitted_at) Object.assign(target,{ submittedAt:patch.submitted_at,clientDecision:null,
    clientDecisionNote:null,clientDecidedAt:null });
  setCandidates(rows);
}

export default function ApplicationActions({ row, refresh }) {
  const { profile } = useAuth();
  const { hasCapability } = useCapabilities();
  const { addToast } = useToasts();
  const [pending, setPending] = useState(null);
  const [fields,setFields] = useState({});
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const lock = useRef(false);
  const latest = row.history?.at(-1);
  const choices = hasCapability('pipeline.manage') ? [...getAllowedTransitions(row.status)] : [];
  if (row.status === 'Interview' && hasCapability('pipeline.manage')) choices.unshift('Interview');
  if (row.status === 'Hired' && hasCapability('assignments.manage')) choices.unshift('Place');
  const action = pending?.action;
  function open(next) {
    setFields({});
    setError('');
    setPending({action:next,row});
  }
  async function confirm(e) {
    e.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError('');
    let confirmed = false;
    try {
      const original = pending.row;
      if (!choices.includes(action) || original.id !== row.id || original.updatedAt !== row.updatedAt)
        throw Error('Record changed. Close and refresh before continuing.');
      let patch;
      if (action === 'Place') {
        const receipt = await place(supabase, original, fields);
        patch = {status:'Active Assignment',updated_at:receipt.updated_at,history:receipt.history};
      } else {
        patch = stepPatch(original,action,fields,profile?.email || profile?.id,getAllowedTransitions(original.status));
        const receipt = await saveStep(supabase, original, patch);
        patch.updated_at = receipt.updated_at;
      }
      confirmed = true;
      mirror(original,patch);
      setPending(null);
      await refresh();
      addToast({type:'success',message: action === 'Place' ? 'Assignment confirmed.' : 'Saved · ' + action});
    } catch (err) {
      if (confirmed) {
        setPending(null);
        addToast({type:'error',message:'Saved. Refresh to see the latest application.'});
      } else setError(err.message || 'Save unconfirmed. Refresh and check the record.');
    } finally { lock.current=false; setSaving(false); }
  }
  function input(label,key,type) {
    return <label className="block text-sm font-medium">{label}
      <input type={type} required value={fields[key] || ''} maxLength={240}
        onChange={e=>setFields({...fields,[key]:e.target.value})}
        className="block w-full border rounded-lg mt-1 p-2" />
    </label>;
  }
  if (!row.candidateId || !row.jobId || !row.updatedAt) return <span className="text-xs">Refresh shared record to edit</span>;
  return <div className="space-y-2 whitespace-normal text-xs">
    {row.clientDecision && <p>Client · {row.clientDecision} {row.clientDecisionNote}</p>}
    {row.rejectedReason && <p>Reason · {row.rejectedReason}</p>}
    {row.status==='Interview' && latest?.interviewAt && <div>
      <p>Interview · {display(latest.interviewAt)}</p>
      <p className={Date.parse(latest.followUpAt)<Date.now()?'text-red-700':'text-slate-600'}>
        Follow up · {display(latest.followUpAt)} · {latest.by}
      </p>
    </div>}
    <div className="flex flex-wrap gap-1">{choices.map(next=>
      <button type="button" key={next} onClick={()=>open(next)}
        className={next==='Rejected'?'rounded border border-red-200 text-red-700 px-2 py-1':'rounded bg-blue-700 text-white px-2 py-1'}>
        {row.status==='Rejected' && next==='Reviewed' ? 'Reopen' : row.status===next ? 'Reschedule' : labels[next]}
      </button>)}</div>
    {pending && createPortal(<div className="fixed inset-0 z-50 bg-slate-950/40 p-4 overflow-auto">
      <form onSubmit={confirm} role="dialog" aria-modal="true" aria-label={labels[action]}
        className="bg-white max-w-md mx-auto my-12 p-6 rounded-xl space-y-4 text-slate-900">
        <h2 className="font-semibold text-lg">{labels[action]}</h2>
        <p>{row.name} · {row.jobTitle || row.job}</p>
        <fieldset disabled={saving} className="space-y-3">
          {action==='Rejected' && input('Rejection reason','reason','text')}
          {action==='Interview' && <>
            {input('Interview','interview','datetime-local')}
            {input('Recruiter follow-up','follow','datetime-local')}
            <p className="text-xs">Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}. Recorded in Alltech only. No invitation or reminder is sent.</p>
          </>}
          {action==='Submitted' && <p>Record this submission in Alltech. No external message will be sent.</p>}
          {action==='Place' && <>
            {input('Start date','start','date')}
            {input('Hourly pay ($)','pay','text')}
            {input('Hourly bill ($)','bill','text')}
            {Number(fields.bill)<Number(fields.pay) && <p className="text-amber-800">Bill rate is below pay. Check the margin.</p>}
            <p className="text-xs">This creates an active assignment. Verify onboarding and start readiness first. Other orders stay unchanged.</p>
          </>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <div className="flex justify-end gap-4"><button type="button" onClick={()=>setPending(null)}>Cancel</button>
            <button type="submit" className="bg-blue-700 text-white px-4 py-2 rounded-lg">{saving?'Saving…':'Confirm'}</button></div>
        </fieldset>
      </form>
    </div>,document.body)}
  </div>;
}
