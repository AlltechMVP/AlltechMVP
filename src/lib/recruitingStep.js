export function stepPatch(row, to, fields, actor, allowed, now = new Date()) {
  if (!actor || !row.candidateId || !row.jobId || !row.updatedAt) throw Error('Refresh the application first.');
  if (!allowed.includes(to) && !(row.status === 'Interview' && to === 'Interview')) {
    throw Error('This stage is unavailable.');
  }
  const at = new Date(Math.max(now.getTime(), Date.parse(row.updatedAt) + 1)).toISOString();
  const event = { at, from: row.status, to, by: actor };
  const patch = { status: to, updated_at: at };
  if (to === 'Rejected') {
    const reason = fields.reason?.trim();
    if (!reason) throw Error('Enter a rejection reason.');
    event.note = reason;
    patch.rejected_reason = reason;
  }
  if (row.status === 'Rejected' && to === 'Reviewed') {
    patch.rejected_reason = null;
    event.note = 'Reopened for review';
  }
  if (to === 'Submitted') {
    patch.submitted_at = at;
    // Decisions belong to one submission. Preserve the prior round in history.
    if (row.clientDecision) {
      event.previousDecision = row.clientDecision;
      event.previousDecisionAt = row.clientDecidedAt;
    }
    patch.client_decision = null;
    patch.client_decided_at = null;
    patch.client_decision_note = null;
  }
  if (to === 'Interview') {
    const interview = new Date(fields.interview);
    const follow = new Date(fields.follow);
    if (!(interview > now)) throw Error('Choose a future interview time.');
    if (!(follow > interview)) throw Error('Follow-up must be after the interview.');
    event.interviewAt = interview.toISOString();
    event.followUpAt = follow.toISOString();
    event.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    event.note = row.status === to ? 'Interview rescheduled' : 'Interview scheduled';
  }
  if (to === 'Hired' && row.clientDecision === 'Rejected') throw Error('Resolve the client rejection first.');
  patch.history = [...(row.history || []), event];
  return patch;
}

export async function saveStep(db, row, patch) {
  const update = db.from('applications').update(patch)
    .eq('id', row.id).eq('candidate_id', row.candidateId).eq('job_id', row.jobId)
    .eq('status', row.status).eq('updated_at', row.updatedAt);
  if (row.clientDecision) update.eq('client_decision',row.clientDecision);
  else update.is('client_decision',null);
  const { data, error } = await update.select('id,status,updated_at').maybeSingle();
  if (error || data?.id !== row.id || data.status !== patch.status || !data.updated_at)
    throw Error('Change unconfirmed. Refresh to check for edits by another user.');
  return data;
}

import {siteInstant} from './placement.js';

export async function place(db, row, fields) {
  if (row.status !== 'Hired' || !row.updatedAt || !row.candidateId || !row.jobId)
    throw Error('Refresh and verify this hire first.');
  if (!fields.start || ![fields.pay,fields.bill].every(x => /^\d+(\.\d{1,2})?$/.test(x) && Number(x)>0))
    throw Error('Enter a start date and positive pay and bill rates.');
  if(fields.cleared!==true) throw Error('Confirm onboarding clearance before reserving a seat.');
  const instant=siteInstant(fields.start,fields.time,fields.zone);
  const { data, error } = await db.rpc('place_hired_application', {
    application: row.id, person: row.candidateId, job: row.jobId, seen: row.updatedAt,
    replaces:fields.replaces?Number(fields.replaces):null, starts: fields.start, instant, zone:fields.zone, cleared:true, pay: Number(fields.pay), bill: Number(fields.bill),
  });
  if(error?.message==='Incomplete') throw Error('Complete and save the onboarding review for this order first.');
  if(error?.message==='Replacement unavailable') throw Error('That absence is no longer available. Refresh this order.');
  if(error?.message==='Full') throw Error('Order full · 0 seats available. Refresh to see current coverage.');
  if (error || data?.status!=='Scheduled' || !data?.assignment_id || data.application_id !== row.id)
    throw Error('Placement unconfirmed. Check the order and existing assignments before retrying.');
  return data;
}
