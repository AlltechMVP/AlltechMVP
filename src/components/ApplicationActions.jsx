import Outreach from './Outreach';
import Replacement from './Replacement';
import Readiness from './Readiness';
import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/context/AuthContext.jsx';
import { useCapabilities } from '@/lib/capabilities';
import { useToasts } from '@/components/ui/ToastProvider.jsx';
import { getAllowedTransitions, getCandidates, setCandidates } from '@/utils/storage';
import { supabase } from '@/lib/supabase';
import { stepPatch, saveStep, place } from '@/lib/recruitingStep';

import {transition} from '@/lib/placement';

const labels = { Reviewed:'Review', Submitted:'Submit to client', Interview:'Schedule interview',
  Rejected:'Reject', Hired:'Mark hired', Place:'Schedule assignment', Start:'Confirm start', CancelSeat:'Cancel reservation', NoShow:'Record no-show', End:'End assignment' };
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
  if (row.status==='Scheduled' && hasCapability('assignments.manage')) choices.push('Start','CancelSeat','NoShow');
  if(row.status==='Active Assignment' && latest?.assignmentId && latest.zone && hasCapability('assignments.manage')) choices.push('End');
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
      if (['Place','Start','CancelSeat','NoShow','End'].includes(action)) {
        const receipt = action==='Place' ? await place(supabase, original, fields) : await transition(supabase,original,action,fields);
        patch = {status:receipt.status,updated_at:receipt.updated_at,history:receipt.history};
      } else {
        patch = stepPatch(original,action,fields,profile?.email || profile?.id,getAllowedTransitions(original.status));
        const receipt = await saveStep(supabase, original, patch);
        patch.updated_at = receipt.updated_at;
      }
      confirmed = true;
      mirror(original,patch);
      setPending(null);
      await refresh();
      addToast({type:'success',message: action==='CancelSeat' ? 'Seat released. Candidate returned to Hired.' : 'Saved · '+patch.status});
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
    {hasCapability('pipeline.manage')&&<Outreach row={row}/>}
    {hasCapability('assignments.manage') && ['Hired','Scheduled','Active Assignment'].includes(row.status) && <Readiness row={row}/>}
    {row.status==='Scheduled' && latest?.instant && <p className="font-medium text-indigo-800">
      Seat reserved · {new Date(latest.instant).toLocaleString('en-US',{timeZone:latest.zone,dateStyle:'medium',timeStyle:'short'})} · {latest.zone}
    </p>}
    {row.status==='Scheduled' && Date.parse(latest?.instant)<=Date.now() &&
      <p className="font-medium text-amber-800">Start due · check arrival before releasing the seat</p>}
    {row.status==='No-show' && <p>Seat released · {latest?.note} · #{latest?.assignmentId}
      <a className="block underline" href={'/jobs/'+row.jobId+'/candidates'}>Review candidates on this order</a></p>}
    {latest?.replaces && <p>Replacement for absence #{latest.replaces}</p>}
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
            <Replacement row={row} value={fields.replaces} onChange={replaces=>setFields({...fields,replaces})}/>
            {input('Start date','start','date')}
            {input('Site start time','time','time')}
            <label className="block text-sm">Site time zone
              <select required value={fields.zone||''} onChange={e=>setFields({...fields,zone:e.target.value})}
                className="block w-full border rounded-lg mt-1 p-2">
                <option value="">Choose time zone</option>
                {['America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu'].map(z=><option key={z}>{z}</option>)}
              </select>
            </label>
            {input('Hourly pay ($)','pay','text')}
            {input('Hourly bill ($)','bill','text')}
            {Number(fields.bill)<Number(fields.pay) && <p className="text-amber-800">Bill rate is below pay. Check the margin.</p>}
            <p className="text-xs">This reserves one seat. Confirm the worker’s arrival at or after the site start time to activate.</p>
          </>}
          {action==='End' && <>
            <p>End today at the worksite ({latest.zone}). Existing time stays on file. Hours through the last work date can still be reported.</p>
            {input('Reason for ending assignment','reason','text')}
          </>}
          {action==='NoShow' && <>
            <p>Confirm absence with the site. If the worker is running late, keep the reservation.</p>
            {input('How was the absence verified?','reason','text')}
            <label className="block"><input required type="checkbox"/> Release this seat and record a no-show</label>
          </>}
          {action==='CancelSeat' && input('Reason for releasing this seat','reason','text')}
          {['Start','Place'].includes(action) && <label className="block text-sm">
            <input type="checkbox" required checked={!!fields.cleared} onChange={e=>setFields({...fields,cleared:e.target.checked})} />
            {action==='Start' ? ' I verified clearance and the worker has started.' : ' I verified onboarding clearance for this order.'}
          </label>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          <div className="flex justify-end gap-4"><button type="button" onClick={()=>setPending(null)}>Cancel</button>
            <button type="submit" className="bg-blue-700 text-white px-4 py-2 rounded-lg">{saving?'Saving…':'Confirm'}</button></div>
        </fieldset>
      </form>
    </div>,document.body)}
  </div>;
}
