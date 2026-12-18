import { supabase } from '@/lib/supabase';
import { getCandidates, setCandidates, resolveDemoJobId } from '@/utils/storage';
import { saveIntake, emailKey } from './candidateIntake.js';

// Cache a confirmed receipt for legacy detail and stage controls. Avoid
// queueing a second write or changing the person's stage on another order.
export async function recruiterIntake(input, options) {
  const result = await saveIntake(supabase, input, options);
  if (result.review) return result;
  const { person, application: app, job } = result;
  const rows = getCandidates();
  const order = job ? resolveDemoJobId(job.legacy_id || job.id) : null;
  const index = rows.findIndex(r => app
    ? String(r.supabaseApplicationId) === String(app.id)
    : !r.submittedJobId && r.supabasePersonId === person.id);
  const old = rows[index];
  if (app && old && Date.parse(old.lastActionAt) > Date.parse(app.updated_at)) {
    // A local stage change still needs reconciliation. Do not discard it on a retry.
    return { ...result, candidate: old };
  }
  const candidate = {
    ...old,
    id: old?.id || (!app && !rows.some(r => r.id === person.id) ? person.id : crypto.randomUUID()),
    name: person.name, phone: person.phone || '', email: emailKey(person.email),
    supabasePersonId: person.id, submittedJobId: order,
    status: app?.status || person.status || 'Applied',
    statusHistory: app?.history || old?.statusHistory || [],
    lastActionAt: app?.updated_at || old?.lastActionAt || null,
    ...(app ? {
      supabaseApplicationId: app.id, submittedAt: app.submitted_at,
      clientDecision: app.client_decision, clientDecisionNote: app.client_decision_note,
      clientDecidedAt: app.client_decided_at, rejectedReason: app.rejected_reason,
    } : {}),
  };
  if (index >= 0) rows[index] = candidate;
  else rows.push(candidate);
  setCandidates(rows);
  return { ...result, candidate };
}
