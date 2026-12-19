import { persistPaidDraft, hasSharedLine, linkPaidSheet, matchSnapshot, sameDraft } from './draftSync.js';
import { supabase } from '@/lib/supabase';
import {
  getCandidates, setCandidates, normalizeStatus,
  getAssignments, setAssignments, getJobs, setJobs, getClients, setClients,
  getContacts, setContacts, getActivities, setActivities,
  getFollowUps, setFollowUps,
  getTimesheets, setTimesheets, getInvoices, setInvoices,
  getPayments, setPayments, ensureCurrentWeekTimesheets,
} from '@/utils/storage';

// ---------------------------------------------------------------------------
// Supabase read layer + demo <-> Supabase sync (migration slices 1-2, thin).
//
// Design (see goals/alltech-mvp-rebuild/files/supabase-migration-slice*-plan.md):
// - The demo store (localStorage) stays the canonical WRITE path.
// - Supabase is the SHARED READ store: pipeline + assignment pages read here
//   so two sessions see the same records. Reads fall back to the demo store
//   when Supabase is unreachable, so a sales presentation never breaks on wifi.
// - Every demo write to the pipeline/assignments syncs to Supabase
//   write-through, best-effort, fire-and-forget (the demo write never fails
//   because of it).
// - reconcilePipeline()/reconcileAssignments() run on page load: both-ways
//   sync with timestamp last-write-wins.
// - TEMPORARY: the sync and the demo fallback go away when the write paths
//   move to Supabase in later slices.
// ---------------------------------------------------------------------------

const APP_SELECT =
  'id,status,history,client_decision,client_decision_note,client_decided_at,' +
  'rejected_reason,submitted_at,created_at,updated_at,candidate_id,job_id,' +
  'candidates(id,name,email,phone,status,legacy_id),' +
  'jobs(id,title,legacy_id,clients(id,legacy_id,name))';

const JOB_SELECT =
  'id,title,location,rate,pay_rate,requirements,openings,status,legacy_id,client_id,clients(name)';

// Supabase reads from the browser are occasionally flaky (a response can
// drop mid-read even though the server answered). One retry before giving
// up and falling back to the demo store.
async function withRetry(fn, attempts = 2, delayMs = 800) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      // Slice 7: a denial is not transient — do not retry it.
      if (isRlsDenied(err)) throw err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

// Slice 7: an RLS denial (403 / 42501 insufficient_privilege) is a
// permission denial, NOT an outage. Pages must NOT fall back to the demo
// store on a denial — the demo store is unscoped and would leak other
// companies' rows. Network failures still fall back with the amber note.
// A denial is tagged with `denied: true` so callers can tell it apart
// from a network failure without parsing the message themselves.
export function isRlsDenied(error) {
  if (!error) return false;
  if (error.code === '42501') return true;
  const msg = String(error.message || error);
  return /permission denied|row-level security|insufficient_privilege/i.test(msg);
}

function asDeniedError(error) {
  const err = error instanceof Error ? error : new Error(String(error?.message || error));
  err.denied = true;
  if (error && error.code) err.code = error.code;
  return err;
}

// Throw on any PostgREST error; denials carry `denied: true`.
function throwChecked(error) {
  if (!error) return;
  if (isRlsDenied(error)) throw asDeniedError(error);
  throw error;
}

// Settled shared read with a silent-empty guard. A shared fetch that
// returns [] is indistinguishable from "no rows" — but the demo RLS policy
// filters unauthenticated requests with HTTP 200 and no error, so a fetch
// that goes out before the auth session settles looks exactly like "no
// rows", and a page painting only from it shows $0 (or "No timesheets
// yet") with no fallback and no retry. If the shared result is empty
// while the demo store holds rows, settle the session and try once more;
// if it is still empty (or the call times out — a hung reconcile must not
// leave the page at $0 forever), fall back to the demo store, which is the
// designed fallback for unreachable shared data. RLS denials still throw
// so callers show AccessDenied instead of leaking unscoped local rows.
export async function fetchSettledOrLocal(reconcileFn, getLocalRows, { timeoutMs = 10000 } = {}) {
  const withTimeout = (promise) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('settled-load timeout')), timeoutMs)),
  ]);
  try {
    // Settle the session BEFORE the first fetch: in a fresh browser the
    // first reconcile can go out before the client's session recovery
    // finishes, and the demo RLS policy silently filters that request to
    // [] — the page then paid for a full second reconcile. getSession
    // awaits client initialization, so one cheap call up front makes the
    // first fetch authenticated. (The empty-retry below stays as a safety
    // net for a session that settles late anyway.) The 10s timeout bounds
    // the worst case: the measured happy path is ~1-2s, so 10s is ample
    // headroom and a stalled shared read still falls back to honest
    // local data instead of hanging the page.
    try { await supabase.auth.getSession(); } catch { /* ignore — the fallback below still applies */ }
    let rows = await withTimeout(reconcileFn());
    if ((!rows || rows.length === 0) && getLocalRows().length > 0) {
      // The shared read saw nothing the demo store does not have — most
      // likely it went out before the auth session settled. Settle the
      // session (getSession awaits client initialization) and retry once.
      try { await supabase.auth.getSession(); } catch { /* ignore — the fallback below still applies */ }
      rows = await withTimeout(reconcileFn());
    }
    if (!rows || rows.length === 0) return { rows: getLocalRows(), usingFallback: true };
    return { rows, usingFallback: false };
  } catch (err) {
    if (isRlsDenied(err)) throw err;
    return { rows: getLocalRows(), usingFallback: true };
  }
}

function mapJob(j) {
  if (!j) return null;
  return {
    id: j.id,
    title: j.title,
    client_name: j.clients?.name || '—',
    clientId: j.client_id,
    location: j.location || '—',
    rate: j.rate,
    payRate: j.pay_rate ?? null,
    requirements: j.requirements || '',
    openings: j.openings,
    status: j.status,
    legacyId: j.legacy_id || null,
  };
}

function mapApplication(a) {
  const person = a.candidates || {};
  const job = a.jobs || {};
  const history = Array.isArray(a.history) ? a.history : [];
  const last = history.length ? history[history.length - 1] : null;
  return {
    id: a.id,
    candidateId: a.candidate_id,
    name: person.name || '—',
    email: person.email || '',
    phone: person.phone || '',
    jobId: a.job_id,
    jobTitle: job.title || '—',
    clientName: job.clients?.name || '—',
    clientLegacyId: job.clients?.legacy_id || null,
    legacyCandidateId: person.legacy_id || null,
    legacyJobId: job.legacy_id || null,
    status: normalizeStatus(a.status),
    history,
    clientDecision: a.client_decision || null,
    clientDecisionNote: a.client_decision_note || '',
    clientDecidedAt: a.client_decided_at || null,
    rejectedReason: a.rejected_reason || null,
    submittedAt: a.submitted_at || null,
    lastActionAt: last?.at || a.updated_at || a.created_at || null,
    createdAt: a.created_at || null,
    updatedAt: a.updated_at || null,
  };
}

// --- Reads (Supabase first, demo fallback on error) ------------------------

export async function fetchJobs() {
  const { data, error } = await withRetry(() => supabase
    .from('jobs')
    .select(JOB_SELECT)
    .order('id'));
  throwChecked(error);
  return (data || []).map(mapJob);
}

export async function fetchPersons() {
  const { data, error } = await supabase
    .from('candidates')
    .select('id,name,email,phone,status,legacy_id')
    .order('name');
  throwChecked(error);
  return data || [];
}

// Batch 5: the sales team roster for the Sales Manager dashboard — the
// real accounts holding a sales role. Roles are stored hyphenated in the
// DB ('sales-rep', 'sales-manager'). Profiles have NO demo-store mirror,
// and on production the profiles RLS may restrict who can list other
// users, so a failure here returns [] instead of throwing: the roster
// section shows its honest empty state and the rest of the page still
// renders. Callers must not treat [] as proof the team is empty.
export async function fetchSalesTeam() {
  try {
    const { data, error } = await withRetry(() => supabase
      .from('profiles')
      .select('id,email,role')
      .in('role', ['sales-rep', 'sales-manager'])
      .order('email'));
    if (error) return [];
    return (data || []).map((p) => ({ id: p.id, email: p.email || '', role: p.role || '' }));
  } catch {
    return [];
  }
}

export async function fetchApplications({ jobId } = {}) {
  const { data, error } = await withRetry(async () => {
    let query = supabase.from('applications').select(APP_SELECT).order('updated_at', { ascending: false });
    if (jobId !== undefined && jobId !== null) query = query.eq('job_id', jobId);
    return query;
  });
  throwChecked(error);
  return (data || []).map(mapApplication);
}

export async function fetchApplication(id) {
  const { data, error } = await withRetry(() => supabase
    .from('applications')
    .select(APP_SELECT)
    .eq('id', id)
    .single());
  throwChecked(error);
  return mapApplication(data);
}

export async function fetchAppliedJobIds(email) {
  const normalized = (email || '').trim().toLowerCase();
  if (!normalized) return [];
  const { data: persons, error } = await withRetry(() => supabase
    .from('candidates')
    .select('id')
    .eq('email', normalized));
  throwChecked(error);
  if (!persons || persons.length === 0) return [];
  const { data: apps, error: appError } = await withRetry(() => supabase
    .from('applications')
    .select('job_id')
    .in('candidate_id', persons.map((p) => p.id)));
  throwChecked(appError);
  return (apps || []).map((a) => a.job_id);
}

// --- Onboarding (milestone Slice 3) ---------------------------------------
// The checklist lives in Supabase (shared, auditable — spec D3): the
// portal reads/writes it directly; there is no demo-store mirror. The
// demo reset clears onboarding_tasks rows (clearSupabasePipeline); the
// defs table is config and survives resets.
export async function fetchOnboardingDefs() {
  const { data, error } = await supabase
    .from('onboarding_task_defs')
    .select('task_key,label,sort_order,enabled')
    .order('sort_order');
  throwChecked(error);
  return data || [];
}

export async function fetchOnboardingTasks(candidateId) {
  if (!candidateId) return [];
  const { data, error } = await supabase
    .from('onboarding_tasks')
    .select('task_key,done,done_at')
    .eq('candidate_id', candidateId);
  throwChecked(error);
  return data || [];
}

// Create the person's rows for any enabled defs that lack one yet.
// ignoreDuplicates keeps already-completed rows untouched.
export async function ensureOnboardingTasks(candidateId, taskKeys) {
  if (!candidateId || !taskKeys || taskKeys.length === 0) return [];
  const rows = taskKeys.map((task_key) => ({ candidate_id: candidateId, task_key, done: false }));
  const { data, error } = await supabase
    .from('onboarding_tasks')
    .upsert(rows, { onConflict: 'candidate_id,task_key', ignoreDuplicates: true })
    .select('task_key,done,done_at');
  throwChecked(error);
  return data || [];
}

export async function setOnboardingTaskDone(candidateId, taskKey, done) {
  const { data, error } = await supabase
    .from('onboarding_tasks')
    .upsert(
      { candidate_id: candidateId, task_key: taskKey, done, done_at: done ? new Date().toISOString() : null },
      { onConflict: 'candidate_id,task_key' }
    )
    .select('task_key,done,done_at')
    .single();
  throwChecked(error);
  return data;
}

// Slice 6: admin toggle for a task (onboarding_task_defs.enabled).
// The row exists (seeded in Slice 2); this flips it in place.
export async function setOnboardingTaskDefEnabled(taskKey, enabled) {
  const { data, error } = await supabase
    .from('onboarding_task_defs')
    .update({ enabled, updated_at: new Date().toISOString() })
    .eq('task_key', taskKey)
    .select('task_key,label,sort_order,enabled')
    .single();
  throwChecked(error);
  return data;
}

export async function fetchRecentClientDecisions(days = 30) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const { data, error } = await withRetry(() => supabase
    .from('applications')
    .select(APP_SELECT)
    .not('client_decision', 'is', null)
    .gte('client_decided_at', cutoff.toISOString())
    .order('client_decided_at', { ascending: false }));
  throwChecked(error);
  return (data || []).map((a) => {
    const m = mapApplication(a);
    return {
      applicationId: m.id,
      candidateId: m.candidateId,
      candidateName: m.name,
      jobId: m.jobId,
      jobTitle: m.jobTitle,
      decision: m.clientDecision,
      note: m.clientDecisionNote,
      decidedAt: m.clientDecidedAt,
    };
  });
}

// --- Sync: demo store -> Supabase (best-effort, never throws) ---------------

async function resolveJobId(demoJobId) {
  if (demoJobId === undefined || demoJobId === null) return null;
  // Supabase job ids are bigints; a numeric-looking id may already be one.
  if (/^\d+$/.test(String(demoJobId))) return Number(demoJobId);
  const { data, error } = await supabase
    .from('jobs')
    .select('id')
    .eq('legacy_id', String(demoJobId))
    .single();
  if (error || !data) return null;
  return data.id;
}

// ATS/CRM milestone (slice 6): one person row per email. Concurrent syncs
// for the same email (reconcilePipeline syncs demo rows in parallel) must
// not each insert a person row — serialize the lookup per email so all
// concurrent callers share the single find-or-create.
const personLookupInflight = new Map();

// Pick the live person row when an email matches several candidates rows.
// The apply flow can mint a second row for the same email (observed: an
// older row on prod, a newer row minted by the demo apply flow that holds
// the application), so a lookup must never assume exactly one row. The
// newest row wins: it is the one the current application flow created and
// the one applications reference. Returns null when there is no row.
export function pickPersonRow(rows) {
  if (!rows || rows.length === 0) return null;
  return [...rows].sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
}

async function findOrCreatePerson(demo) {
  const email = (demo.email || '').trim().toLowerCase();
  if (!email || email.includes('*')) return null;
  if (personLookupInflight.has(email)) return personLookupInflight.get(email);
  const lookup = (async () => {
    const { data, error: lookupError } = await supabase
      .from('candidates')
      .select('id,status,legacy_id')
      .ilike('email', email.replace(/[\\%_]/g, '\\$&'))
      .limit(2);
    if (lookupError || !Array.isArray(data) || data.length > 1) return null;
    if (data.length) return data[0];
    const id = crypto.randomUUID();
    const { data: created, error } = await supabase
      .from('candidates')
      .insert([{
        id,
        name: demo.name,
        email,
        phone: demo.phone || '',
        status: normalizeStatus(demo.status),
        legacy_id: demo.id || null,
      }])
      .select('id,status,legacy_id')
      .single();
    if (error || !created) return null;
    return created;
  })();
  personLookupInflight.set(email, lookup);
  try {
    return await lookup;
  } finally {
    personLookupInflight.delete(email);
  }
}

function demoTimestamp(demo) {
  return Date.parse(demo.lastActionAt || demo.createdAt || 0) || 0;
}

function stampDemoRow(demo, { personId, applicationId }) {
  const rows = getCandidates();
  const idx = rows.findIndex((c) => c.id === demo.id);
  if (idx === -1) return;
  rows[idx] = {
    ...rows[idx],
    supabasePersonId: personId || rows[idx].supabasePersonId || null,
    supabaseApplicationId: applicationId || rows[idx].supabaseApplicationId || null,
  };
  setCandidates(rows);
}

function applySupabaseToDemo(app, demo) {
  // Supabase is newer: adopt its state into the demo row.
  const rows = getCandidates();
  const idx = rows.findIndex((c) => c.id === demo.id);
  if (idx === -1) return;
  const m = mapApplication(app);
  rows[idx] = {
    ...rows[idx],
    status: m.status,
    statusHistory: m.history,
    clientDecision: m.clientDecision || undefined,
    clientDecisionNote: m.clientDecisionNote || undefined,
    clientDecidedAt: m.clientDecidedAt || undefined,
    rejectedReason: m.rejectedReason || undefined,
    submittedAt: m.submittedAt || undefined,
    lastActionAt: m.updatedAt || rows[idx].lastActionAt,
    supabasePersonId: app.candidate_id,
    supabaseApplicationId: app.id,
  };
  setCandidates(rows);
}

function applicationPayload(demo, personId, jobId) {
  return {
    candidate_id: personId,
    job_id: jobId,
    status: normalizeStatus(demo.status),
    history: demo.statusHistory || [],
    client_decision: demo.clientDecision || null,
    client_decision_note: demo.clientDecisionNote || null,
    client_decided_at: demo.clientDecidedAt || null,
    rejected_reason: demo.rejectedReason || null,
    submitted_at: demo.submittedAt || null,
    updated_at: demo.lastActionAt || new Date().toISOString(),
  };
}

/**
 * Ensure a candidate RECORD exists in the shared store (person only, no
 * application). Used by Quick Add Candidate so the record is visible to
 * other sessions before it is submitted to an order. Never throws.
 * Returns 'created' | 'skipped' | 'failed'.
 */
export async function syncPersonToSupabase(demo) {
  try {
    if (!demo || !demo.email) return 'skipped';
    const person = await findOrCreatePerson(demo);
    if (!person) return 'failed';
    stampDemoRow(demo, { personId: person.id });
    return 'created';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[pipeline sync] failed', err);
    }
    return 'failed';
  }
}

/**
 * Sync one demo candidate row to Supabase. Never throws: failures are
 * swallowed (dev console only) so the demo write path is unaffected.
 * Returns 'demo' | 'supabase' | 'created' | 'skipped' | 'failed'.
 */
export async function syncCandidateToSupabase(demo) {
  try {
    if (!demo || !demo.email) return 'skipped';
    const jobId = await resolveJobId(demo.submittedJobId || demo.currentJobId);
    if (!jobId) return 'skipped';
    const person = await findOrCreatePerson(demo);
    if (!person) return 'failed';

    const { data: existing, error: applicationError } = await supabase
      .from('applications')
      .select(APP_SELECT)
      .eq('candidate_id', person.id)
      .eq('job_id', jobId)
      .limit(1);
    if (applicationError || !Array.isArray(existing)) return 'failed';
    const app = existing[0] || null;

    if (!app) {
      const { data: created, error } = await supabase
        .from('applications')
        .insert([applicationPayload(demo, person.id, jobId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      await supabase.from('candidates').update({ status: normalizeStatus(demo.status) }).eq('id', person.id);
      stampDemoRow(demo, { personId: person.id, applicationId: created.id });
      return 'created';
    }

    stampDemoRow(demo, { personId: person.id, applicationId: app.id });
    const demoTime = demoTimestamp(demo);
    const appTime = Date.parse(app.updated_at || 0) || 0;
    if (demoTime >= appTime) {
      const { error } = await supabase
        .from('applications')
        .update(applicationPayload(demo, person.id, jobId))
        .eq('id', app.id);
      if (error) return 'failed';
      await supabase.from('candidates').update({ status: normalizeStatus(demo.status) }).eq('id', person.id);
      return 'demo';
    }
    // Supabase is newer: adopt it into the demo row.
    applySupabaseToDemo(app, demo);
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[pipeline sync] failed', err);
    }
    return 'failed';
  }
}

/**
 * Load-time reconcile: push this browser's demo pipeline up to Supabase,
 * and create demo twins for Supabase applications this browser has never
 * seen. Returns the fresh Supabase application list (mapped).
 */
export async function reconcilePipeline() {
  const demoRows = getCandidates().filter((c) => c.submittedJobId || c.currentJobId);
  // Rows are independent (unique per person+job), so sync in parallel.
  await Promise.all(demoRows.map((demo) => syncCandidateToSupabase(demo)));

  const apps = await fetchApplications();
  const demoByKey = new Map();
  for (const d of getCandidates()) {
    if (d.supabaseApplicationId) demoByKey.set(String(d.supabaseApplicationId), d);
    const key = `${(d.email || '').trim().toLowerCase()}|${d.submittedJobId || d.currentJobId || ''}`;
    if (!demoByKey.has(key)) demoByKey.set(key, d);
  }

  const missing = apps.filter((a) => {
    if (demoByKey.has(String(a.id))) return false;
    const key = `${(a.email || '').trim().toLowerCase()}|${a.legacyJobId || ''}`;
    return !demoByKey.has(key);
  });

  if (missing.length > 0) {
    const rows = getCandidates();
    for (const a of missing) {
      rows.push({
        id: crypto.randomUUID(),
        name: a.name,
        email: a.email,
        phone: a.phone,
        status: a.status,
        submittedJobId: a.legacyJobId || null,
        statusHistory: a.history,
        clientDecision: a.clientDecision || undefined,
        clientDecisionNote: a.clientDecisionNote || undefined,
        clientDecidedAt: a.clientDecidedAt || undefined,
        rejectedReason: a.rejectedReason || undefined,
        submittedAt: a.submittedAt || undefined,
        lastActionAt: a.updatedAt || a.createdAt || null,
        supabasePersonId: a.candidateId,
        supabaseApplicationId: a.id,
      });
    }
    setCandidates(rows);
  }

  return apps;
}

/** Demo reset support: clear Supabase pipeline rows (seeded rows are re-synced after). */
export async function clearSupabasePipeline() {
  // Onboarding rows are per-person state with no seed rows: clear them
  // all. The defs table is config and survives resets.
  const { error: obError } = await supabase.from('onboarding_tasks').delete().neq('id', 0);
  throwChecked(obError);
  const { error: appError } = await supabase.from('applications').delete().neq('id', 0);
  throwChecked(appError);
  // Remove sync-created persons (legacy_id is a crypto uuid, not a seed cand-xxx id).
  // Seeded persons (legacy_id cand-001..008) and the legacy Dd row (legacy_id null) stay.
  const { data: persons, error: personError } = await supabase
    .from('candidates')
    .select('id,legacy_id')
    .not('legacy_id', 'is', null);
  if (personError) throw personError;
  const extra = (persons || []).filter((p) => !/^cand-\d+$/.test(p.legacy_id || ''));
  if (extra.length > 0) {
    const { error } = await supabase.from('candidates').delete().in('id', extra.map((p) => p.id));
    throwChecked(error);
  }
  return { applicationsCleared: true, personsRemoved: extra.length };
}

/** Demo reset support: clear CRM rows and non-seed clients/jobs.
 * The CRM tables (contacts, activities, follow_ups) have NO seed rows, so
 * they are deleted entirely. Clients/jobs keep exactly what the demo store
 * holds after seeding (client-001..004, job-001..006) — the seed set is read
 * from the demo store, not hard-coded, so a future seed change is kept
 * automatically. Anything else (e.g. Pinnacle Staffing, Northwind Traders,
 * their orders) is removed.
 * MUST run after the other clears (assignments, applications, timesheets,
 * invoices) so no rows still reference the clients/jobs being deleted, and
 * AFTER seedDemoData() so the demo store holds the seed. The reconciles
 * after the reset re-push any seed row that was missing from Supabase.
 * Filtered in JS like clearSupabasePipeline: a PostgREST NOT IN skips NULL
 * legacy_id rows, and a NULL legacy_id is never a seed row. */
export async function clearSupabaseClientsJobsCrm() {
  // CRM tables have no seed rows: delete everything. Order: follow_ups
  // references activities, activities references contacts.
  for (const table of ['follow_ups', 'activities', 'contacts']) {
    const { error } = await supabase.from(table).delete().neq('id', 0);
    throwChecked(error);
  }
  // Non-seed jobs first (they reference clients), then non-seed clients.
  const seedJobIds = new Set(getJobs().map((j) => String(j.id)));
  const { data: jobs, error: jobError } = await supabase.from('jobs').select('id,legacy_id');
  if (jobError) throw jobError;
  const extraJobs = (jobs || []).filter((j) => !seedJobIds.has(String(j.legacy_id)));
  if (extraJobs.length > 0) {
    const { error } = await supabase.from('jobs').delete().in('id', extraJobs.map((j) => j.id));
    throwChecked(error);
  }
  const seedClientIds = new Set(getClients().map((c) => String(c.id)));
  const { data: clients, error: clientError } = await supabase.from('clients').select('id,legacy_id');
  if (clientError) throw clientError;
  const extraClients = (clients || []).filter((c) => !seedClientIds.has(String(c.legacy_id)));
  if (extraClients.length > 0) {
    const { error } = await supabase.from('clients').delete().in('id', extraClients.map((c) => c.id));
    throwChecked(error);
  }
  return { crmCleared: true, jobsRemoved: extraJobs.length, clientsRemoved: extraClients.length };
}

// --- Assignments (migration slice 2) ---------------------------------------

const ASSIGNMENT_SELECT =
  'id,status,start_date,end_date,pay_rate,bill_rate,notes,legacy_id,' +
  'created_at,updated_at,candidate_id,job_id,' +
  'candidates(id,name,email,phone,status,legacy_id),' +
  'jobs(id,title,legacy_id,clients(id,legacy_id,name))';

function mapAssignment(a) {
  const person = a.candidates || {};
  const job = a.jobs || {};
  return {
    id: a.id,
    candidateId: a.candidate_id,
    candidateName: person.name || '—',
    candidateEmail: person.email || '',
    candidateStatus: person.status ? normalizeStatus(person.status) : '—',
    legacyCandidateId: person.legacy_id || null,
    jobId: a.job_id,
    jobTitle: job.title || '—',
    clientName: job.clients?.name || '—',
    legacyJobId: job.legacy_id || null,
    status: a.status,
    startDate: a.start_date,
    endDate: a.end_date || null,
    payRate: a.pay_rate,
    billRate: a.bill_rate,
    notes: a.notes || '',
    legacyId: a.legacy_id || null,
    createdAt: a.created_at || null,
    updatedAt: a.updated_at || null,
  };
}

export async function fetchAssignments() {
  const { data, error } = await withRetry(() => supabase
    .from('assignments')
    .select(ASSIGNMENT_SELECT)
    .order('updated_at', { ascending: false }));
  throwChecked(error);
  return (data || []).map(mapAssignment);
}

export async function fetchAssignment(id) {
  const { data, error } = await withRetry(() => supabase
    .from('assignments')
    .select(ASSIGNMENT_SELECT)
    .eq('id', id)
    .single());
  throwChecked(error);
  return mapAssignment(data);
}

async function resolvePersonId(demoCandidateId) {
  const demo = getCandidates().find((c) => c.id === demoCandidateId);
  if (!demo) return null;
  if (demo.supabasePersonId) return demo.supabasePersonId;
  const person = await findOrCreatePerson(demo);
  return person ? person.id : null;
}

function assignmentPayload(demo, candidateUuid, jobId) {
  return {
    candidate_id: candidateUuid,
    job_id: jobId,
    status: demo.status || 'Active',
    start_date: demo.startDate,
    end_date: demo.endDate || null,
    pay_rate: demo.payRate ?? null,
    bill_rate: demo.billRate ?? null,
    notes: demo.notes || null,
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function stampDemoAssignment(demo, supabaseId) {
  const rows = getAssignments();
  const idx = rows.findIndex((a) => a.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseAssignmentId: supabaseId };
  setAssignments(rows);
}

function applySupabaseAssignmentToDemo(row, demo) {
  const rows = getAssignments();
  const idx = rows.findIndex((a) => a.id === demo.id);
  if (idx === -1) return;
  const m = mapAssignment(row);
  rows[idx] = {
    ...rows[idx],
    status: m.status,
    startDate: m.startDate,
    endDate: m.endDate,
    payRate: m.payRate,
    billRate: m.billRate,
    notes: m.notes,
    updatedAt: m.updatedAt || rows[idx].updatedAt,
    supabaseAssignmentId: row.id,
  };
  setAssignments(rows);
}

/**
 * Sync one demo assignment row to Supabase. Never throws. The demo id is
 * the stable key (legacy_id), so a row syncs 1:1. Returns
 * 'demo' | 'supabase' | 'created' | 'skipped' | 'failed'.
 */
export async function syncAssignmentToSupabase(demo) {
  // Managed placements only change through the placement transaction.
  if (String(demo?.id).startsWith('placement-')) return 'skipped';
  try {
    if (!demo || !demo.candidateId || !demo.jobId) return 'skipped';
    const candidateUuid = await resolvePersonId(demo.candidateId);
    if (!candidateUuid) return 'skipped';
    const jobId = await resolveJobId(demo.jobId);
    if (!jobId) return 'skipped';

    const { data: existing, error: lookupError } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    if (lookupError || !Array.isArray(existing)) return 'failed';
    const row = existing && existing.length > 0 ? existing[0] : null;

    if (!row) {
      const { data: created, error } = await supabase
        .from('assignments')
        .insert([assignmentPayload(demo, candidateUuid, jobId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      demo.supabaseAssignmentId = created.id;
      stampDemoAssignment(demo, created.id);
      return 'created';
    }

    demo.supabaseAssignmentId = row.id;
    stampDemoAssignment(demo, row.id);
    const demoTime = Date.parse(demo.updatedAt || 0) || 0;
    const rowTime = Date.parse(row.updated_at || 0) || 0;
    if (demoTime >= rowTime) {
      const { error } = await supabase
        .from('assignments')
        .update(assignmentPayload(demo, candidateUuid, jobId))
        .eq('id', row.id);
      if (error) return 'failed';
      return 'demo';
    }
    applySupabaseAssignmentToDemo(row, demo);
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[assignment sync] failed', err);
    }
    return 'failed';
  }
}

function ensureDemoCandidate(a) {
  const rows = getCandidates();
  const byPerson = rows.find((c) => c.supabasePersonId === a.candidateId);
  if (byPerson) return byPerson.id;
  const byEmail = rows.find(
    (c) => (c.email || '').trim().toLowerCase() === (a.candidateEmail || '').trim().toLowerCase()
  );
  if (byEmail) return byEmail.id;
  // Minimal reference row: no submittedJobId, so the pipeline reconcile
  // ignores it (it is not a pipeline application, just the assignment's person).
  const id = a.legacyCandidateId || crypto.randomUUID();
  rows.push({
    id,
    name: a.candidateName,
    email: a.candidateEmail,
    phone: '',
    status: a.candidateStatus || 'Applied',
    submittedJobId: null,
    statusHistory: [],
    supabasePersonId: a.candidateId,
  });
  setCandidates(rows);
  return id;
}

function ensureDemoJob(a) {
  const jobs = getJobs();
  const byLegacy = jobs.find((j) => String(j.id) === String(a.legacyJobId));
  if (byLegacy) return byLegacy.id;
  const byNumeric = jobs.find((j) => String(j.id) === String(a.jobId));
  if (byNumeric) return byNumeric.id;
  const clients = getClients();
  const client = clients.find((c) => c.name === a.clientName);
  const id = a.legacyJobId || String(a.jobId);
  jobs.push({
    id,
    title: a.jobTitle,
    clientId: client ? client.id : 'client-001',
    client_name: a.clientName,
    location: '',
    rate: null,
    openings: 1,
    status: 'Open',
  });
  setJobs(jobs);
  return id;
}

/**
 * Load-time reconcile for assignments: push this browser's demo assignments
 * up to Supabase, and create demo twins for Supabase assignments this
 * browser has never seen. Returns the fresh Supabase assignment list (mapped).
 */
export async function reconcileAssignments() {
  const demoRows = getAssignments();
  await Promise.all(demoRows.map((d) => syncAssignmentToSupabase(d)));

  const rows = await fetchAssignments();
  const demoByKey = new Map();
  for (const d of getAssignments()) {
    if (d.supabaseAssignmentId) demoByKey.set(String(d.supabaseAssignmentId), d);
    if (d.id) demoByKey.set(String(d.id), d);
  }
  // Refresh read-only local mirrors after activation or cancellation.
  for (const row of rows) {
    if (!row.legacyId?.startsWith('placement-')) continue;
    const twin = demoByKey.get(String(row.legacyId));
    if (twin && twin.status !== row.status) {
      const local = getAssignments();
      const match = local.find(d=>d.id===twin.id);
      if (match) {
        Object.assign(match,{status:row.status,endDate:row.endDate,updatedAt:row.updatedAt});
        setAssignments(local);
      }
    }
  }
  const missing = rows.filter(
    (a) => !demoByKey.has(String(a.id)) && !demoByKey.has(String(a.legacyId))
  );

  if (missing.length > 0) {
    const demoAssignments = getAssignments();
    for (const a of missing) {
      const demoCandidateId = ensureDemoCandidate(a);
      const demoJobId = ensureDemoJob(a);
      if (!demoCandidateId || !demoJobId) continue;
      demoAssignments.push({
        id: a.legacyId || crypto.randomUUID(),
        candidateId: demoCandidateId,
        jobId: demoJobId,
        status: a.status,
        startDate: a.startDate,
        endDate: a.endDate || null,
        payRate: a.payRate,
        billRate: a.billRate,
        notes: a.notes || '',
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        supabaseAssignmentId: a.id,
      });
    }
    setAssignments(demoAssignments);
  }

  return rows;
}

/** Demo reset support: clear Supabase assignments (seeded rows are re-synced after). */
export async function clearSupabaseAssignments() {
  const { error } = await supabase.from('assignments').delete().neq('id', 0);
  throwChecked(error);
  return { assignmentsCleared: true };
}

// --- CRM: companies, contacts, activities, follow-ups, job orders --------
// (ATS/CRM milestone, slice 5.) Same thin pattern as the pipeline and
// assignments syncs: demo store is the canonical write path, Supabase is
// the shared read store, write-through is best-effort fire-and-forget,
// reconcile on load is timestamp last-write-wins. The demo store row id
// (seed 'client-001' / 'job-001' ids, or a crypto uuid for new rows) is the
// Supabase legacy_id, so rows match across sessions by legacy_id.

const CLIENT_SELECT =
  'id,name,industry,location,contact_person,contact_email,billing_email,phone,' +
  'status,legacy_id';
// NOTE (Slice 5 fix): the clients table has NO created_at/updated_at
// columns on either project (live schema), so they are not selected here.
// Selecting them made every fetchClients() fail with 42703 and broke the
// whole CRM sync path (the Companies pages fell back to demo data).

const CONTACT_SELECT =
  'id,client_id,name,email,phone,title,is_primary,legacy_id,created_at,updated_at';

const ACTIVITY_SELECT =
  'id,client_id,contact_id,type,subject,body,created_by,legacy_id,created_at';

const FOLLOW_UP_SELECT =
  'id,client_id,contact_id,activity_id,title,due_date,owner_email,done,' +
  'legacy_id,created_at,updated_at';

function mapClient(c) {
  if (!c) return null;
  return {
    id: c.legacy_id || String(c.id),
    supabaseClientId: c.id,
    name: c.name || '—',
    industry: c.industry || '',
    location: c.location || '',
    contactPerson: c.contact_person || '',
    contactEmail: c.contact_email || '',
    billingEmail: c.billing_email || '',
    phone: c.phone || '',
    status: c.status || 'Active',
  };
}

function mapContact(c) {
  if (!c) return null;
  return {
    id: c.legacy_id || String(c.id),
    supabaseContactId: c.id,
    clientId: c.client_id,
    name: c.name || '—',
    email: c.email || '',
    phone: c.phone || '',
    title: c.title || '',
    isPrimary: Boolean(c.is_primary),
    createdAt: c.created_at || null,
    updatedAt: c.updated_at || null,
  };
}

function mapActivity(a) {
  if (!a) return null;
  return {
    id: a.legacy_id || String(a.id),
    supabaseActivityId: a.id,
    clientId: a.client_id,
    contactId: a.contact_id,
    type: a.type || 'note',
    subject: a.subject || '',
    body: a.body || '',
    createdBy: a.created_by || '',
    createdAt: a.created_at || null,
  };
}

function mapFollowUp(f) {
  if (!f) return null;
  return {
    id: f.legacy_id || String(f.id),
    supabaseFollowUpId: f.id,
    clientId: f.client_id,
    contactId: f.contact_id,
    activityId: f.activity_id,
    title: f.title || '',
    dueDate: f.due_date || null,
    ownerEmail: f.owner_email || '',
    done: Boolean(f.done),
    createdAt: f.created_at || null,
    updatedAt: f.updated_at || null,
  };
}

export async function fetchClients() {
  const { data, error } = await withRetry(() => supabase
    .from('clients')
    .select(CLIENT_SELECT)
    .order('id'));
  throwChecked(error);
  return (data || []).map(mapClient);
}

export async function fetchContacts(clientId) {
  let q = supabase.from('contacts').select(CONTACT_SELECT).order('id');
  if (clientId !== undefined && clientId !== null) q = q.eq('client_id', clientId);
  const { data, error } = await withRetry(() => q);
  throwChecked(error);
  return (data || []).map(mapContact);
}

export async function fetchActivities(clientId) {
  let q = supabase.from('activities').select(ACTIVITY_SELECT).order('created_at', { ascending: false });
  if (clientId !== undefined && clientId !== null) q = q.eq('client_id', clientId);
  const { data, error } = await withRetry(() => q);
  throwChecked(error);
  return (data || []).map(mapActivity);
}

export async function fetchFollowUps(clientId) {
  let q = supabase.from('follow_ups').select(FOLLOW_UP_SELECT).order('due_date', { ascending: true });
  if (clientId !== undefined && clientId !== null) q = q.eq('client_id', clientId);
  const { data, error } = await withRetry(() => q);
  throwChecked(error);
  return (data || []).map(mapFollowUp);
}

async function resolveContactId(demoContactId) {
  if (!demoContactId) return null;
  const demo = getContacts().find((c) => c.id === demoContactId);
  if (demo && demo.supabaseContactId) return demo.supabaseContactId;
  const { data } = await supabase
    .from('contacts')
    .select('id')
    .eq('legacy_id', String(demoContactId))
    .limit(1);
  return data && data.length > 0 ? data[0].id : null;
}

async function resolveActivityId(demoActivityId) {
  if (!demoActivityId) return null;
  const demo = getActivities().find((a) => a.id === demoActivityId);
  if (demo && demo.supabaseActivityId) return demo.supabaseActivityId;
  const { data } = await supabase
    .from('activities')
    .select('id')
    .eq('legacy_id', String(demoActivityId))
    .limit(1);
  return data && data.length > 0 ? data[0].id : null;
}

function clientPayload(demo) {
  // billing_email / phone are not carried by demo rows: only send them
  // when the demo row has them, so an update never nulls a value that was
  // set elsewhere.
  // NOTE (Slice 5 fix): the clients table has no updated_at column (live
  // schema on both projects) — sending it made every client INSERT fail
  // with PGRST204, so new companies never reached Supabase.
  return {
    name: demo.name,
    industry: demo.industry || null,
    location: demo.location || null,
    contact_person: demo.contactPerson || null,
    contact_email: demo.contactEmail || null,
    ...(demo.billingEmail ? { billing_email: demo.billingEmail } : {}),
    ...(demo.phone ? { phone: demo.phone } : {}),
    status: demo.status || 'Active',
    legacy_id: String(demo.id),
  };
}

function contactPayload(demo, clientSupabaseId) {
  return {
    client_id: clientSupabaseId,
    name: demo.name,
    email: demo.email || null,
    phone: demo.phone || null,
    title: demo.title || null,
    is_primary: Boolean(demo.isPrimary),
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function activityPayload(demo, clientSupabaseId, contactSupabaseId) {
  return {
    client_id: clientSupabaseId,
    contact_id: contactSupabaseId || null,
    type: demo.type || 'note',
    subject: demo.subject || null,
    body: demo.body || null,
    created_by: demo.createdBy || null,
    legacy_id: String(demo.id),
  };
}

function followUpPayload(demo, clientSupabaseId, contactSupabaseId, activitySupabaseId) {
  return {
    client_id: clientSupabaseId,
    contact_id: contactSupabaseId || null,
    activity_id: activitySupabaseId || null,
    title: demo.title,
    due_date: demo.dueDate || null,
    owner_email: demo.ownerEmail || null,
    done: Boolean(demo.done),
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function jobPayload(demo, clientSupabaseId) {
  // NOTE (Slice 5 fix): the jobs table has created_at (DB default) but no
  // updated_at column (live schema on both projects) — sending it made
  // every job INSERT fail with PGRST204, so new orders never reached
  // Supabase.
  return {
    client_id: clientSupabaseId,
    title: demo.title,
    location: demo.location || null,
    rate: demo.rate ?? null,
    pay_rate: demo.payRate ?? null,
    requirements: demo.requirements || null,
    openings: demo.openings ?? 1,
    status: demo.status || 'Open',
    legacy_id: String(demo.id),
  };
}

function stampDemoClient(demo, supabaseId) {
  const rows = getClients();
  const idx = rows.findIndex((c) => c.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseClientId: supabaseId || rows[idx].supabaseClientId || null };
  setClients(rows);
}

function stampDemoContact(demo, supabaseId) {
  const rows = getContacts();
  const idx = rows.findIndex((c) => c.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseContactId: supabaseId || rows[idx].supabaseContactId || null };
  setContacts(rows);
}

function stampDemoActivity(demo, supabaseId) {
  const rows = getActivities();
  const idx = rows.findIndex((a) => a.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseActivityId: supabaseId || rows[idx].supabaseActivityId || null };
  setActivities(rows);
}

function stampDemoFollowUp(demo, supabaseId) {
  const rows = getFollowUps();
  const idx = rows.findIndex((f) => f.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseFollowUpId: supabaseId || rows[idx].supabaseFollowUpId || null };
  setFollowUps(rows);
}

function stampDemoJob(demo, supabaseId) {
  const jobs = getJobs();
  const idx = jobs.findIndex((j) => j.id === demo.id);
  if (idx === -1) return;
  jobs[idx] = { ...jobs[idx], supabaseJobId: supabaseId || jobs[idx].supabaseJobId || null };
  setJobs(jobs);
}

// Sync one demo client row to Supabase. Never throws. Returns
// 'demo' | 'created' | 'skipped' | 'failed'.
// NOTE (Slice 5 fix): the clients table has no updated_at, so there is no
// server timestamp to compare for last-write-wins. The demo store is the
// canonical write path, so the demo row always wins on sync.
export async function syncClientToSupabase(demo) {
  try {
    if (!demo || !demo.name) return 'skipped';
    const { data: existing } = await supabase
      .from('clients')
      .select(CLIENT_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;
    if (!row) {
      const { data: created, error } = await supabase
        .from('clients')
        .insert([clientPayload(demo)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoClient(demo, created.id);
      return 'created';
    }
    stampDemoClient(demo, row.id);
    const { error } = await supabase
      .from('clients')
      .update(clientPayload(demo))
      .eq('id', row.id);
    if (error) return 'failed';
    return 'demo';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[client sync] failed', err);
    }
    return 'failed';
  }
}

export async function syncContactToSupabase(demo) {
  try {
    if (!demo || !demo.clientId || !demo.name) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    if (!clientSupabaseId) return 'skipped';
    const { data: existing } = await supabase
      .from('contacts')
      .select(CONTACT_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;
    if (!row) {
      const { data: created, error } = await supabase
        .from('contacts')
        .insert([contactPayload(demo, clientSupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoContact(demo, created.id);
      return 'created';
    }
    stampDemoContact(demo, row.id);
    const demoTime = Date.parse(demo.updatedAt || 0) || 0;
    const rowTime = Date.parse(row.updated_at || 0) || 0;
    if (demoTime >= rowTime) {
      const { error } = await supabase
        .from('contacts')
        .update(contactPayload(demo, clientSupabaseId))
        .eq('id', row.id);
      if (error) return 'failed';
      return 'demo';
    }
    const rows = getContacts();
    const idx = rows.findIndex((c) => c.id === demo.id);
    if (idx !== -1) {
      const m = mapContact(row);
      rows[idx] = { ...rows[idx], ...m, id: rows[idx].id, supabaseContactId: row.id, clientId: rows[idx].clientId };
      setContacts(rows);
    }
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[contact sync] failed', err);
    }
    return 'failed';
  }
}

// Activities are append-only log entries: sync inserts once and never
// updates (the table has no updated_at column).
export async function syncActivityToSupabase(demo) {
  try {
    if (!demo || !demo.clientId) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    if (!clientSupabaseId) return 'skipped';
    const contactSupabaseId = await resolveContactId(demo.contactId);
    const { data: existing } = await supabase
      .from('activities')
      .select('id')
      .eq('legacy_id', String(demo.id))
      .limit(1);
    if (existing && existing.length > 0) {
      stampDemoActivity(demo, existing[0].id);
      return 'skipped';
    }
    const { data: created, error } = await supabase
      .from('activities')
      .insert([activityPayload(demo, clientSupabaseId, contactSupabaseId)])
      .select('id')
      .single();
    if (error || !created) return 'failed';
    stampDemoActivity(demo, created.id);
    return 'created';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[activity sync] failed', err);
    }
    return 'failed';
  }
}

export async function syncFollowUpToSupabase(demo) {
  try {
    if (!demo || !demo.clientId || !demo.title) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    if (!clientSupabaseId) return 'skipped';
    const contactSupabaseId = await resolveContactId(demo.contactId);
    const activitySupabaseId = await resolveActivityId(demo.activityId);
    const { data: existing } = await supabase
      .from('follow_ups')
      .select(FOLLOW_UP_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;
    if (!row) {
      const { data: created, error } = await supabase
        .from('follow_ups')
        .insert([followUpPayload(demo, clientSupabaseId, contactSupabaseId, activitySupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoFollowUp(demo, created.id);
      return 'created';
    }
    stampDemoFollowUp(demo, row.id);
    const demoTime = Date.parse(demo.updatedAt || 0) || 0;
    const rowTime = Date.parse(row.updated_at || 0) || 0;
    if (demoTime >= rowTime) {
      const { error } = await supabase
        .from('follow_ups')
        .update(followUpPayload(demo, clientSupabaseId, contactSupabaseId, activitySupabaseId))
        .eq('id', row.id);
      if (error) return 'failed';
      return 'demo';
    }
    const rows = getFollowUps();
    const idx = rows.findIndex((f) => f.id === demo.id);
    if (idx !== -1) {
      const m = mapFollowUp(row);
      rows[idx] = { ...rows[idx], ...m, id: rows[idx].id, supabaseFollowUpId: row.id, clientId: rows[idx].clientId };
      setFollowUps(rows);
    }
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[follow-up sync] failed', err);
    }
    return 'failed';
  }
}

export async function syncJobToSupabase(demo) {
  try {
    if (!demo || !demo.clientId || !demo.title) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    if (!clientSupabaseId) return 'skipped';
    const { data: existing } = await supabase
      .from('jobs')
      .select(JOB_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;
    if (!row) {
      const { data: created, error } = await supabase
        .from('jobs')
        .insert([jobPayload(demo, clientSupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoJob(demo, created.id);
      return 'created';
    }
    stampDemoJob(demo, row.id);
    // NOTE (Slice 5 fix): the jobs table has no updated_at, so there is
    // no server timestamp to compare for last-write-wins. The demo store
    // is the canonical write path, so the demo row always wins on sync.
    const { error } = await supabase
      .from('jobs')
      .update(jobPayload(demo, clientSupabaseId))
      .eq('id', row.id);
    if (error) return 'failed';
    return 'demo';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[job sync] failed', err);
    }
    return 'failed';
  }
}

// Load-time reconcile for companies: push this browser's demo companies
// up to Supabase, and create demo twins for Supabase companies this
// browser has never seen. Returns the fresh Supabase company list (mapped).
export async function reconcileClients() {
  const demoRows = getClients();
  await Promise.all(demoRows.map((d) => syncClientToSupabase(d)));
  const rows = await fetchClients();
  const demoByKey = new Map();
  for (const d of getClients()) {
    demoByKey.set(String(d.id), d);
    if (d.supabaseClientId) demoByKey.set(String(d.supabaseClientId), d);
  }
  const missing = rows.filter(
    (c) => !demoByKey.has(String(c.id)) && !demoByKey.has(String(c.supabaseClientId))
  );
  if (missing.length > 0) {
    const clients = getClients();
    for (const c of missing) {
      clients.push({
        id: c.id,
        name: c.name,
        industry: c.industry,
        location: c.location,
        contactPerson: c.contactPerson,
        contactEmail: c.contactEmail,
        billingEmail: c.billingEmail,
        phone: c.phone,
        status: c.status,
        supabaseClientId: c.supabaseClientId,
      });
    }
    setClients(clients);
  }
  return rows;
}

export async function reconcileContacts() {
  const demoRows = getContacts();
  await Promise.all(demoRows.map((d) => syncContactToSupabase(d)));
  const rows = await fetchContacts();
  const demoByKey = new Map();
  for (const d of getContacts()) {
    demoByKey.set(String(d.id), d);
    if (d.supabaseContactId) demoByKey.set(String(d.supabaseContactId), d);
  }
  const missing = rows.filter(
    (c) => !demoByKey.has(String(c.id)) && !demoByKey.has(String(c.supabaseContactId))
  );
  if (missing.length > 0) {
    const contacts = getContacts();
    for (const c of missing) {
      // The Supabase contact's client_id is numeric; map it back to the
      // demo client id (legacy key) so the detail page can join on it.
      const demoClient = getClients().find((cl) => String(cl.supabaseClientId) === String(c.clientId));
      contacts.push({
        id: c.id,
        clientId: demoClient ? demoClient.id : String(c.clientId),
        name: c.name,
        email: c.email,
        phone: c.phone,
        title: c.title,
        isPrimary: c.isPrimary,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        supabaseContactId: c.supabaseContactId,
      });
    }
    setContacts(contacts);
  }
  return rows;
}

export async function reconcileActivities() {
  const demoRows = getActivities();
  await Promise.all(demoRows.map((d) => syncActivityToSupabase(d)));
  const rows = await fetchActivities();
  const demoByKey = new Map();
  for (const d of getActivities()) {
    demoByKey.set(String(d.id), d);
    if (d.supabaseActivityId) demoByKey.set(String(d.supabaseActivityId), d);
  }
  const missing = rows.filter(
    (a) => !demoByKey.has(String(a.id)) && !demoByKey.has(String(a.supabaseActivityId))
  );
  if (missing.length > 0) {
    const activities = getActivities();
    for (const a of missing) {
      const demoClient = getClients().find((cl) => String(cl.supabaseClientId) === String(a.clientId));
      const demoContact = getContacts().find((ct) => String(ct.supabaseContactId) === String(a.contactId));
      activities.push({
        id: a.id,
        clientId: demoClient ? demoClient.id : String(a.clientId),
        contactId: demoContact ? demoContact.id : null,
        type: a.type,
        subject: a.subject,
        body: a.body,
        createdBy: a.createdBy,
        createdAt: a.createdAt,
        supabaseActivityId: a.supabaseActivityId,
      });
    }
    setActivities(activities);
  }
  return rows;
}

export async function reconcileFollowUps() {
  const demoRows = getFollowUps();
  await Promise.all(demoRows.map((d) => syncFollowUpToSupabase(d)));
  const rows = await fetchFollowUps();
  const demoByKey = new Map();
  for (const d of getFollowUps()) {
    demoByKey.set(String(d.id), d);
    if (d.supabaseFollowUpId) demoByKey.set(String(d.supabaseFollowUpId), d);
  }
  const missing = rows.filter(
    (f) => !demoByKey.has(String(f.id)) && !demoByKey.has(String(f.supabaseFollowUpId))
  );
  if (missing.length > 0) {
    const followUps = getFollowUps();
    for (const f of missing) {
      const demoClient = getClients().find((cl) => String(cl.supabaseClientId) === String(f.clientId));
      const demoContact = getContacts().find((ct) => String(ct.supabaseContactId) === String(f.contactId));
      const demoActivity = getActivities().find((ac) => String(ac.supabaseActivityId) === String(f.activityId));
      followUps.push({
        id: f.id,
        clientId: demoClient ? demoClient.id : String(f.clientId),
        contactId: demoContact ? demoContact.id : null,
        activityId: demoActivity ? demoActivity.id : null,
        title: f.title,
        dueDate: f.dueDate,
        ownerEmail: f.ownerEmail,
        done: f.done,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
        supabaseFollowUpId: f.supabaseFollowUpId,
      });
    }
    setFollowUps(followUps);
  }
  return rows;
}

// Load-time reconcile for job orders: push this browser's demo jobs up to
// Supabase, and create demo twins for Supabase jobs this browser has never
// seen. Returns the fresh Supabase job list (mapped).
export async function reconcileJobs() {
  const demoRows = getJobs();
  await Promise.all(demoRows.map((d) => syncJobToSupabase(d)));
  const rows = await fetchJobs();
  const demoByKey = new Map();
  for (const d of getJobs()) {
    demoByKey.set(String(d.id), d);
    if (d.supabaseJobId) demoByKey.set(String(d.supabaseJobId), d);
  }
  const missing = rows.filter(
    (j) => !demoByKey.has(String(j.id)) && !demoByKey.has(String(j.supabaseJobId))
  );
  if (missing.length > 0) {
    const jobs = getJobs();
    for (const j of missing) {
      const demoClient = getClients().find((cl) => String(cl.supabaseClientId) === String(j.clientId));
      jobs.push({
        id: j.legacyId || String(j.id),
        title: j.title,
        client_name: j.client_name,
        clientId: demoClient ? demoClient.id : 'client-001',
        location: j.location === '—' ? '' : j.location,
        rate: j.rate,
        payRate: j.payRate,
        requirements: j.requirements,
        openings: j.openings,
        status: j.status,
        createdAt: j.createdAt,
        updatedAt: j.updatedAt,
        supabaseJobId: j.id,
      });
    }
    setJobs(jobs);
  }
  return rows;
}

// --- Timesheets (migration slice 3) ----------------------------------------

const TIMESHEET_SELECT =
  'id,status,client_approval_status,payroll_status,approver_note,week_ending,' +
  'hours_mon,hours_tue,hours_wed,hours_thu,hours_fri,hours_sat,hours_sun,' +
  'submitted_at,approved_at,payroll_ready_at,client_decided_at,' +
  'exceptions,compliance,legacy_id,created_at,updated_at,candidate_id,assignment_id,invoice_id,' +
  'candidates(id,name,email,legacy_id),' +
  'invoices(id,legacy_id),' +
  `assignments(${ASSIGNMENT_SELECT})`;

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function mapTimesheet(t) {
  const person = t.candidates || {};
  const asg = t.assignments || {};
  const job = asg.jobs || {};
  const hours = [t.hours_mon, t.hours_tue, t.hours_wed, t.hours_thu, t.hours_fri, t.hours_sat, t.hours_sun]
    .map((h) => Number(h) || 0);
  const entries = hours.map((h, i) => ({
    date: t.week_ending ? addDays(t.week_ending, i - 6) : null,
    hours: h,
  }));
  return {
    id: t.id,
    assignmentId: asg.legacy_id || null,
    assignmentSupabaseId: t.assignment_id || null,
    candidateId: person.legacy_id || null,
    candidateName: person.name || '—',
    candidateEmail: person.email || '',
    jobId: job.legacy_id || null,
    jobTitle: job.title || '—',
    clientName: job.clients?.name || '—',
    clientLegacyId: job.clients?.legacy_id || null,
    weekEnding: t.week_ending || null,
    entries,
    totalHours: hours.reduce((s, h) => s + h, 0),
    status: t.status,
    clientApprovalStatus: t.client_approval_status || 'Not Submitted',
    payrollStatus: t.payroll_status || 'Not Ready',
    approverNote: t.approver_note || '',
    exceptions: Array.isArray(t.exceptions) ? t.exceptions : [],
    compliance: t.compliance || {},
    submittedAt: t.submitted_at || null,
    approvedAt: t.approved_at || null,
    payrollReadyAt: t.payroll_ready_at || null,
    clientDecidedAt: t.client_decided_at || null,
    invoiceId: t.invoices?.legacy_id || null,
    legacyId: t.legacy_id || null,
    createdAt: t.created_at || null,
    updatedAt: t.updated_at || null,
  };
}

export async function fetchTimesheets() {
  const { data, error } = await withRetry(() => supabase
    .from('timesheets')
    .select(TIMESHEET_SELECT)
    .order('updated_at', { ascending: false }));
  throwChecked(error);
  return dedupeTimesheets((data || []).map(mapTimesheet));
}

// One timesheet per assignment + week by design (#5: a single Draft per
// Active assignment per current week; the submit path fills that Draft
// rather than minting another). Legacy Supabase rows can still hold
// several 0-hour Drafts for the same assignment + week — each fresh
// browser minted its own before the sync guard in syncTimesheetToSupabase
// — so collapse them here. Within a key the submitted row wins over a
// Draft regardless of updated_at (a Draft is the placeholder for the
// timesheet the submitted row already is); among rows of the same kind
// the first — the list arrives updated_at-descending, so the newest —
// wins. Rows with no assignment or week pass through untouched.
function dedupeTimesheets(rows) {
  const best = new Map();
  const unkeyed = [];
  for (const t of rows) {
    // Key on the LEGACY assignment id first: mapped rows carry it as
    // assignmentId (mapTimesheet sets assignmentId = asg.legacy_id) and
    // demo-store rows carry it as assignmentId too, so the two shapes
    // collapse. Keying on assignmentSupabaseId first (the 2026-11-23
    // aging+flicker fix) broke this: mapped rows key on the Supabase
    // bigint while demo rows key on the legacy id (their assignment has
    // no supabaseAssignmentId stamp), so nothing collapsed and the
    // reconcile painted every timesheet twice. The bigint is only a
    // fallback for rows whose assignment join failed (assignmentId null).
    const asg = t.assignmentId || t.assignmentSupabaseId;
    if (!asg || !t.weekEnding) { unkeyed.push(t); continue; }
    const key = `${asg}|${t.weekEnding}`;
    const prev = best.get(key);
    if (!prev) { best.set(key, t); continue; }
    const prevSubmitted = prev.status !== 'Draft' || prev.submittedAt;
    const curSubmitted = t.status !== 'Draft' || t.submittedAt;
    if (curSubmitted && !prevSubmitted) best.set(key, t);
  }
  return [...best.values(), ...unkeyed];
}

export async function fetchTimesheet(id) {
  const { data, error } = await withRetry(() => supabase
    .from('timesheets')
    .select(TIMESHEET_SELECT)
    .eq('id', id)
    .single());
  throwChecked(error);
  return mapTimesheet(data);
}

async function resolveAssignmentSupabaseId(demoAssignmentId) {
  const demo = getAssignments().find((a) => a.id === demoAssignmentId);
  if (demo && demo.supabaseAssignmentId) return demo.supabaseAssignmentId;
  const { data } = await supabase
    .from('assignments')
    .select('id')
    .eq('legacy_id', String(demoAssignmentId))
    .limit(1);
  return data && data.length > 0 ? data[0].id : null;
}

function timesheetPayload(demo, candidateUuid, assignmentSupabaseId, invoiceSupabaseId) {
  const hours = [0, 0, 0, 0, 0, 0, 0];
  (demo.entries || []).forEach((e, i) => {
    if (i < 7) hours[i] = Number(e.hours) || 0;
  });
  return {
    candidate_id: candidateUuid,
    assignment_id: assignmentSupabaseId,
    invoice_id: invoiceSupabaseId || null,
    week_ending: demo.weekEnding || null,
    hours_mon: hours[0],
    hours_tue: hours[1],
    hours_wed: hours[2],
    hours_thu: hours[3],
    hours_fri: hours[4],
    hours_sat: hours[5],
    hours_sun: hours[6],
    status: demo.status || 'Draft',
    payroll_status: demo.payrollStatus || 'Not Ready',
    client_approval_status: demo.clientApprovalStatus || 'Not Submitted',
    approver_note: demo.approverNote || null,
    submitted_at: demo.submittedAt || null,
    approved_at: demo.approvedAt || null,
    payroll_ready_at: demo.payrollReadyAt || null,
    client_decided_at: demo.clientDecidedAt || null,
    exceptions: demo.exceptions || [],
    compliance: demo.compliance || {},
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function stampDemoTimesheet(demo, supabaseId) {
  const rows = getTimesheets();
  const idx = rows.findIndex((t) => t.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseTimesheetId: supabaseId };
  setTimesheets(rows);
}

function applySupabaseTimesheetToDemo(row, demo) {
  const rows = getTimesheets();
  const idx = rows.findIndex((t) => t.id === demo.id);
  if (idx === -1) return;
  const m = mapTimesheet(row);
  rows[idx] = {
    ...rows[idx],
    status: m.status,
    clientApprovalStatus: m.clientApprovalStatus,
    payrollStatus: m.payrollStatus,
    approverNote: m.approverNote,
    entries: m.entries,
    totalHours: m.totalHours,
    weekEnding: m.weekEnding,
    exceptions: m.exceptions,
    compliance: m.compliance,
    submittedAt: m.submittedAt,
    approvedAt: m.approvedAt,
    payrollReadyAt: m.payrollReadyAt,
    clientDecidedAt: m.clientDecidedAt,
    invoiceId: m.invoiceId || rows[idx].invoiceId || null,
    updatedAt: m.updatedAt || rows[idx].updatedAt,
    supabaseTimesheetId: row.id,
  };
  setTimesheets(rows);
}

// Derived mirror: the CEO/CFO Weekly Hours chart reads timecards, so each
// synced timesheet keeps a matching timecard row (keyed by assignment+week).
async function syncTimecardMirror(demo, assignmentSupabaseId) {
  try {
    if (!assignmentSupabaseId || !demo.weekEnding) return;
    const weekStart = addDays(demo.weekEnding, -6);
    const totalHours = (demo.entries || []).reduce((s, e) => s + (Number(e.hours) || 0), 0);
    const payload = {
      assignment_id: assignmentSupabaseId,
      week_start: weekStart,
      total_hours: totalHours,
      status: demo.status || 'Draft',
    };
    const { data: existing } = await supabase
      .from('timecards')
      .select('id')
      .eq('assignment_id', assignmentSupabaseId)
      .eq('week_start', weekStart)
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;
    if (row) {
      await supabase.from('timecards').update(payload).eq('id', row.id);
    } else {
      await supabase.from('timecards').insert([payload]);
    }
  } catch {
    // Mirror failure must not fail the timesheet sync.
  }
}

/**
 * Sync one demo timesheet row to Supabase. Never throws. The demo id is the
 * stable key (legacy_id). Returns 'demo' | 'supabase' | 'created' |
 * 'skipped' | 'failed'.
 */
export async function syncTimesheetToSupabase(demo) {
  try {
    if (!demo || !demo.assignmentId || !demo.weekEnding) return 'skipped';
    const assignment = getAssignments().find((a) => a.id === demo.assignmentId);
    if (!assignment) return 'skipped';
    const candidateUuid = await resolvePersonId(assignment.candidateId);
    if (!candidateUuid) return 'skipped';
    const assignmentSupabaseId = await resolveAssignmentSupabaseId(demo.assignmentId);
    if (!assignmentSupabaseId) return 'skipped';
    // #5: a never-submitted Draft is local-only until the candidate submits
    // it. The reconcile push-up used to sync every demo Draft to Supabase,
    // so each fresh browser minted its own shared Draft row for the same
    // assignment + week (three 0-hour Drafts per assignment in the live
    // demo DB). A Draft syncs up only when no shared row exists yet for
    // that assignment + week — the first browser creates the one shared
    // copy (and a demo reset re-creates the seed), later browsers skip and
    // keep their Draft local. A Draft this browser already synced (same
    // legacy_id) still updates normally, and a reopened row (submittedAt
    // set) is not a never-submitted Draft, so it syncs too.
    if (demo.status === 'Draft' && !demo.submittedAt) {
      const { data: sameWeek, error: sameWeekError } = await withRetry(() => supabase
        .from('timesheets')
        .select('id,legacy_id')
        .eq('assignment_id', assignmentSupabaseId)
        .eq('week_ending', demo.weekEnding)
        .limit(5));
      if (sameWeekError) throw sameWeekError;
      if (sameWeek && sameWeek.some((r) => String(r.legacy_id) !== String(demo.id))) return 'skipped';
    }
    // Slice 5: carry the invoice stamp (null when uninvoiced).
    const invoiceSupabaseId = demo.invoiceId
      ? await resolveBillingLink(demo.invoiceId, demo)
      : null;

    if (demo.invoiceId && !invoiceSupabaseId) return 'failed';
    const { data: existing, error: lookupError } = await supabase
      .from('timesheets')
      .select(TIMESHEET_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    if (lookupError) return 'failed';
    const row = existing && existing.length > 0 ? existing[0] : null;

    if (demo.invoiceId) {
      if (!row || row.assignment_id !== assignmentSupabaseId || row.week_ending !== demo.weekEnding) return 'failed';
      return linkPaidSheet(supabase, row, invoiceSupabaseId, demo);
    }
    if (row?.invoice_id) {
      applySupabaseTimesheetToDemo(row, demo);
      return 'supabase';
    }
    if (!row) {
      const { data: created, error } = await supabase
        .from('timesheets')
        .insert([timesheetPayload(demo, candidateUuid, assignmentSupabaseId, invoiceSupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoTimesheet(demo, created.id);
      await syncTimecardMirror(demo, assignmentSupabaseId);
      return 'created';
    }

    stampDemoTimesheet(demo, row.id);
    const demoTime = Date.parse(demo.updatedAt || 0) || 0;
    const rowTime = Date.parse(row.updated_at || 0) || 0;
    if (demoTime >= rowTime) {
      const query = supabase
        .from('timesheets')
        .update(timesheetPayload(demo, candidateUuid, assignmentSupabaseId, invoiceSupabaseId))
        .eq('id', row.id).is('invoice_id', null);
      const { data: saved, error } = await matchSnapshot(query, row).select('id');
      if (error || saved?.length !== 1) return 'failed';
      await syncTimecardMirror(demo, assignmentSupabaseId);
      return 'demo';
    }
    applySupabaseTimesheetToDemo(row, demo);
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[timesheet sync] failed', err);
    }
    return 'failed';
  }
}

export function ensureDemoAssignment(mapped) {
  const rows = getAssignments();
  const bySupabase = rows.find((a) => String(a.supabaseAssignmentId) === String(mapped.id));
  if (bySupabase) return bySupabase.id;
  const byLegacy = rows.find((a) => String(a.id) === String(mapped.legacyId));
  if (byLegacy) return byLegacy.id;
  const demoCandidateId = ensureDemoCandidate(mapped);
  const demoJobId = ensureDemoJob(mapped);
  if (!demoCandidateId || !demoJobId) return null;
  const id = mapped.legacyId || crypto.randomUUID();
  rows.push({
    id,
    candidateId: demoCandidateId,
    jobId: demoJobId,
    status: mapped.status || 'Active',
    startDate: mapped.startDate,
    endDate: mapped.endDate || null,
    payRate: mapped.payRate,
    billRate: mapped.billRate,
    notes: mapped.notes || '',
    createdAt: mapped.createdAt,
    updatedAt: mapped.updatedAt,
    supabaseAssignmentId: mapped.id,
  });
  setAssignments(rows);
  return id;
}

/**
 * Load-time reconcile for timesheets: push this browser's demo timesheets
 * up to Supabase, and create demo twins for Supabase timesheets this
 * browser has never seen. Returns the fresh Supabase timesheet list (mapped).
 */
export async function reconcileTimesheets() {
  const demoRows = getTimesheets();
  await Promise.all(demoRows.map((d) => syncTimesheetToSupabase(d)));

  let rows = await fetchTimesheets();
  const demoByKey = new Map();
  for (const d of getTimesheets()) {
    if (d.supabaseTimesheetId) demoByKey.set(String(d.supabaseTimesheetId), d);
    if (d.id) demoByKey.set(String(d.id), d);
  }
  const missing = rows.filter(
    (t) => !demoByKey.has(String(t.id)) && !demoByKey.has(String(t.legacyId))
  );

  if (missing.length > 0) {
    const demoTimesheets = getTimesheets();
    // The demo store may already hold a row for this assignment + week
    // (its own local Draft, or a twin from an earlier reconcile) — a
    // second row for the same week is a duplicate, not a missing row, so
    // no twin is created for it. The submitted row still reaches
    // Supabase-rendered pages through the deduped fetch above; the local
    // Draft stays until it is submitted, which is the #5 local-only rule.
    const demoWeekKeys = new Set(
      demoTimesheets.map((d) => `${d.assignmentId}|${d.weekEnding}`)
    );
    for (const t of missing) {
      // fetchAssignment already returns the mapped assignment shape.
      const mappedAsg = t.assignmentSupabaseId
        ? await fetchAssignment(t.assignmentSupabaseId)
        : null;
      if (!mappedAsg) continue;
      const demoAssignmentId = ensureDemoAssignment(mappedAsg);
      if (!demoAssignmentId) continue;
      if (demoWeekKeys.has(`${demoAssignmentId}|${t.weekEnding}`)) continue;
      demoTimesheets.push({
        id: t.legacyId || crypto.randomUUID(),
        assignmentId: demoAssignmentId,
        weekEnding: t.weekEnding,
        entries: t.entries,
        totalHours: t.totalHours,
        status: t.status,
        clientApprovalStatus: t.clientApprovalStatus,
        payrollStatus: t.payrollStatus,
        approverNote: t.approverNote || null,
        exceptions: t.exceptions,
        compliance: t.compliance,
        submittedAt: t.submittedAt,
        approvedAt: t.approvedAt,
        payrollReadyAt: t.payrollReadyAt,
        clientDecidedAt: t.clientDecidedAt,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        supabaseTimesheetId: t.id,
      });
      demoWeekKeys.add(`${demoAssignmentId}|${t.weekEnding}`);
    }
    setTimesheets(demoTimesheets);
  }

  // Current-week Drafts for assignments twinned in this load did not exist
  // when App's ensureCurrentWeekTimesheets ran on mount — the twinned
  // assignment was not in the demo store yet — so the fetched set is
  // missing them on first paint (the Warehouse 11-27 Draft appeared only
  // after a reload). Mint them now that the twins exist, and include any
  // demo-store row the fetch does not already hold, so the first paint is
  // the settled set. The Draft stays local-only until submitted (#5); the
  // next reconcile syncs it up the way a reload does today.
  ensureCurrentWeekTimesheets();
  // Same id space as the dedupe above: the fetched (mapped) rows and the
  // demo-store rows must be keyed on the legacy assignment id, or every
  // demo row looks "missing" and gets merged on top of the fetched set.
  const fetchedKeys = new Set(
    rows.map((t) => `${t.assignmentId || t.assignmentSupabaseId}|${t.weekEnding}`)
  );
  const extras = getTimesheets()
    .filter((d) => d.assignmentId && d.weekEnding && !fetchedKeys.has(`${d.assignmentId || d.assignmentSupabaseId}|${d.weekEnding}`))
    .map(enrichDemoTimesheet);
  if (extras.length > 0) {
    rows = dedupeTimesheets([...rows, ...extras]);
  }

  return rows;
}

// A demo-store timesheet minted after the fetch (a current-week Draft) has
// no candidate/job names on it — the mapped rows carry them. Resolve the
// names from the demo store so every consumer (PayrollView, Queue,
// Timecards) sees one shape.
function enrichDemoTimesheet(d) {
  const assignment = getAssignments().find((a) => a.id === d.assignmentId);
  const candidate = assignment ? getCandidates().find((c) => c.id === assignment.candidateId) : null;
  const job = assignment ? getJobs().find((j) => j.id === assignment.jobId) : null;
  const client = job ? getClients().find((c) => c.id === job.clientId) : null;
  return {
    ...d,
    candidateName: candidate?.name || '—',
    candidateEmail: candidate?.email || '',
    jobTitle: job?.title || '—',
    clientName: client?.name || '—',
    clientLegacyId: job?.clientId || null,
    assignmentSupabaseId: assignment?.supabaseAssignmentId || null,
    legacyId: d.id,
  };
}

/** Demo reset support: clear Supabase timesheets + timecards (re-synced after). */
export async function clearSupabaseTimesheets() {
  const { error: tsError } = await supabase.from('timesheets').delete().neq('id', 0);
  if (tsError) throw tsError;
  const { error: tcError } = await supabase.from('timecards').delete().neq('id', 0);
  if (tcError) throw tcError;
  return { timesheetsCleared: true, timecardsCleared: true };
}

// --- Invoices + payments (migration slice 5) --------------------------------

const INVOICE_SELECT =
  'id,invoice_number,issued_at,due_date,total,amount_paid,balance_due,status,' +
  'paid_at,line_items,legacy_id,created_at,updated_at,client_id,' +
  'clients(id,name,legacy_id)';

const PAYMENT_SELECT =
  'id,amount,method,received_date,memo,legacy_id,created_at,updated_at,' +
  'client_id,invoice_id,' +
  'clients(id,name,legacy_id),' +
  'invoices(id,invoice_number,legacy_id)';

function mapInvoice(inv) {
  const client = inv.clients || {};
  return {
    id: inv.id,
    clientId: client.legacy_id || null,
    clientName: client.name || '—',
    invoiceNumber: inv.invoice_number || '—',
    issuedAt: inv.issued_at || null,
    dueDate: inv.due_date || null,
    total: Number(inv.total) || 0,
    amountPaid: Number(inv.amount_paid) || 0,
    balanceDue: inv.balance_due == null ? (Number(inv.total) || 0) - (Number(inv.amount_paid) || 0) : Number(inv.balance_due),
    status: inv.status,
    paidAt: inv.paid_at || null,
    lineItems: Array.isArray(inv.line_items) ? inv.line_items : [],
    legacyId: inv.legacy_id || null,
    createdAt: inv.created_at || null,
    updatedAt: inv.updated_at || null,
  };
}

function mapPayment(p) {
  const client = p.clients || {};
  const inv = p.invoices || {};
  return {
    id: p.id,
    clientId: client.legacy_id || null,
    clientName: client.name || '—',
    invoiceId: inv.legacy_id || null,
    invoiceNumber: inv.invoice_number || '—',
    amount: Number(p.amount) || 0,
    method: p.method || '',
    receivedDate: p.received_date || null,
    memo: p.memo || '',
    legacyId: p.legacy_id || null,
    createdAt: p.created_at || null,
    updatedAt: p.updated_at || null,
  };
}

export async function fetchInvoices() {
  const { data, error } = await withRetry(() => supabase
    .from('invoices')
    .select(INVOICE_SELECT)
    .order('issued_at', { ascending: false }));
  throwChecked(error);
  return (data || []).map(mapInvoice);
}

export async function fetchInvoice(id) {
  // Route ids are demo ids (inv-001) most of the time; fall back to the
  // numeric Supabase id when the param is numeric.
  let query = supabase.from('invoices').select(INVOICE_SELECT).eq('legacy_id', String(id));
  let { data, error } = await withRetry(() => query.single());
  if ((error || !data) && /^\d+$/.test(String(id))) {
    ({ data, error } = await withRetry(() => supabase
      .from('invoices')
      .select(INVOICE_SELECT)
      .eq('id', Number(id))
      .single()));
  }
  throwChecked(error);
  return mapInvoice(data);
}

export async function fetchPaymentsForInvoice(invoiceSupabaseId) {
  const { data, error } = await withRetry(() => supabase
    .from('payments')
    .select(PAYMENT_SELECT)
    .eq('invoice_id', invoiceSupabaseId)
    .order('received_date', { ascending: true }));
  throwChecked(error);
  return (data || []).map(mapPayment);
}

async function resolveClientSupabaseId(demoClientId) {
  const { data } = await supabase
    .from('clients')
    .select('id')
    .eq('legacy_id', String(demoClientId))
    .limit(1);
  return data && data.length > 0 ? data[0].id : null;
}

async function resolveInvoiceSupabaseId(demoInvoiceId) {
  const demo = getInvoices().find((i) => i.id === demoInvoiceId);
  if (demo && demo.supabaseInvoiceId) return demo.supabaseInvoiceId;
  const { data } = await supabase
    .from('invoices')
    .select('id')
    .eq('legacy_id', String(demoInvoiceId))
    .limit(1);
  return data && data.length > 0 ? data[0].id : null;
}

async function resolveBillingLink(demoInvoiceId, sheet) {
  const demo = getInvoices().find(i => i.id === demoInvoiceId);
  if (!demo || !demo.lineItems?.some(line => String(line.timesheetId) === String(sheet.id) &&
    Number(line.hours) === Number(sheet.totalHours))) return null;
  const clientId = await resolveClientSupabaseId(demo.clientId);
  if (!clientId) return null;
  const { data, error } = await supabase.from('invoices').select(INVOICE_SELECT)
    .eq('legacy_id', String(demoInvoiceId)).limit(1);
  return !error && data?.[0] && sameDraft(data[0], demo, clientId) ? data[0].id : null;
}

function invoicePayload(demo, clientSupabaseId) {
  return {
    client_id: clientSupabaseId,
    invoice_number: demo.invoiceNumber,
    issued_at: demo.issuedAt || null,
    due_date: demo.dueDate || null,
    total: demo.total || 0,
    amount_paid: demo.amountPaid || 0,
    balance_due: demo.balanceDue ?? ((demo.total || 0) - (demo.amountPaid || 0)),
    status: demo.status || 'Draft',
    paid_at: demo.paidAt || null,
    line_items: demo.lineItems || [],
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function stampDemoInvoice(demo, supabaseId) {
  const rows = getInvoices();
  const idx = rows.findIndex((i) => i.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabaseInvoiceId: supabaseId };
  setInvoices(rows);
}

function applySupabaseInvoiceToDemo(row, demo) {
  const rows = getInvoices();
  const idx = rows.findIndex((i) => i.id === demo.id);
  if (idx === -1) return;
  const m = mapInvoice(row);
  rows[idx] = {
    ...rows[idx],
    clientId: m.clientId || rows[idx].clientId,
    clientName: m.clientName,
    invoiceNumber: m.invoiceNumber,
    issuedAt: m.issuedAt,
    dueDate: m.dueDate,
    total: m.total,
    amountPaid: m.amountPaid,
    balanceDue: m.balanceDue,
    status: m.status,
    paidAt: m.paidAt,
    lineItems: m.lineItems,
    updatedAt: m.updatedAt || rows[idx].updatedAt,
    supabaseInvoiceId: row.id,
  };
  setInvoices(rows);
}

/**
 * Sync one demo invoice row to Supabase. Never throws. Returns
 * 'demo' | 'supabase' | 'created' | 'skipped' | 'failed'.
 */
export async function syncInvoiceToSupabase(demo, { draftOnly = false } = {}) {
  try {
    if (!demo || !demo.clientId || !demo.invoiceNumber) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    if (!clientSupabaseId) return 'skipped';

    // Both interactive submission and background replay of an unsynced
    // payroll draft must use the same transaction. No insert fallback.
    const fromPayroll = demo.lineItems?.some(line => line.timesheetId != null);
    if (draftOnly || (fromPayroll && !demo.supabaseInvoiceId && demo.status === 'Draft')) {
      const id = await persistPaidDraft(supabase, invoicePayload(demo, clientSupabaseId));
      if (!id) return 'failed';
      stampDemoInvoice(demo, id);
      return 'atomic';
    }

    const { data: existing, error: lookupError } = await supabase
      .from('invoices')
      .select(INVOICE_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    if (lookupError) return 'failed';
    const row = existing && existing.length > 0 ? existing[0] : null;

    if (!row) {
      if (fromPayroll) return 'failed';
      if (await hasSharedLine(supabase, demo.lineItems)) return 'failed';
      const { data: created, error } = await supabase
        .from('invoices')
        .insert([invoicePayload(demo, clientSupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoInvoice(demo, created.id);
      return 'created';
    }

    if (!sameDraft(row, demo, clientSupabaseId)) return 'failed';
    stampDemoInvoice(demo, row.id);
    const demoTime = Date.parse(demo.updatedAt || 0) || 0;
    const rowTime = Date.parse(row.updated_at || 0) || 0;
    if (demoTime >= rowTime) {
      const query = supabase
        .from('invoices')
        .update(invoicePayload(demo, clientSupabaseId))
        .eq('id', row.id);
      const { data: saved, error } = await matchSnapshot(query, row).select('id');
      if (error || saved?.length !== 1) return 'failed';
      return 'demo';
    }
    applySupabaseInvoiceToDemo(row, demo);
    return 'supabase';
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[invoice sync] failed', err);
    }
    return 'failed';
  }
}

function paymentPayload(demo, clientSupabaseId, invoiceSupabaseId) {
  return {
    client_id: clientSupabaseId,
    invoice_id: invoiceSupabaseId,
    amount: demo.amount || 0,
    method: demo.method || null,
    received_date: demo.receivedDate || null,
    memo: demo.memo || null,
    legacy_id: String(demo.id),
    updated_at: demo.updatedAt || new Date().toISOString(),
  };
}

function stampDemoPayment(demo, supabaseId) {
  const rows = getPayments();
  const idx = rows.findIndex((p) => p.id === demo.id);
  if (idx === -1) return;
  rows[idx] = { ...rows[idx], supabasePaymentId: supabaseId };
  setPayments(rows);
}

/**
 * Sync one demo payment row to Supabase, then re-sync its parent invoice
 * (amountPaid/balanceDue/status are derived from payments). Never throws.
 */
export async function syncPaymentToSupabase(demo) {
  try {
    if (!demo || !demo.invoiceId || demo.amount == null) return 'skipped';
    const clientSupabaseId = await resolveClientSupabaseId(demo.clientId);
    const invoiceSupabaseId = await resolveInvoiceSupabaseId(demo.invoiceId);
    if (!clientSupabaseId || !invoiceSupabaseId) return 'skipped';

    const { data: existing } = await supabase
      .from('payments')
      .select(PAYMENT_SELECT)
      .eq('legacy_id', String(demo.id))
      .limit(1);
    const row = existing && existing.length > 0 ? existing[0] : null;

    let result;
    if (!row) {
      const { data: created, error } = await supabase
        .from('payments')
        .insert([paymentPayload(demo, clientSupabaseId, invoiceSupabaseId)])
        .select('id')
        .single();
      if (error || !created) return 'failed';
      stampDemoPayment(demo, created.id);
      result = 'created';
    } else {
      stampDemoPayment(demo, row.id);
      const demoTime = Date.parse(demo.updatedAt || 0) || 0;
      const rowTime = Date.parse(row.updated_at || 0) || 0;
      if (demoTime >= rowTime) {
        const { error } = await supabase
          .from('payments')
          .update(paymentPayload(demo, clientSupabaseId, invoiceSupabaseId))
          .eq('id', row.id);
        if (error) return 'failed';
        result = 'demo';
      } else {
        result = 'supabase';
      }
    }

    // The parent invoice's totals derive from its payments — sync it too.
    const parent = getInvoices().find((i) => i.id === demo.invoiceId);
    if (parent) await syncInvoiceToSupabase(parent);
    return result;
  } catch (err) {
    if (import.meta.env.MODE !== 'production') {
      // eslint-disable-next-line no-console
      console.warn('[payment sync] failed', err);
    }
    return 'failed';
  }
}

/**
 * Load-time reconcile for invoices + payments: push this browser's demo
 * rows up, and create demo twins for Supabase rows this browser has never
 * seen. Returns the fresh Supabase invoice list (mapped).
 */
export async function reconcileInvoices() {
  const demoInvoices = getInvoices();
  await Promise.all(demoInvoices.map((d) => syncInvoiceToSupabase(d)));
  const demoPayments = getPayments();
  await Promise.all(demoPayments.map((d) => syncPaymentToSupabase(d)));

  const rows = await fetchInvoices();
  const demoByKey = new Map();
  for (const d of getInvoices()) {
    if (d.supabaseInvoiceId) demoByKey.set(String(d.supabaseInvoiceId), d);
    if (d.id) demoByKey.set(String(d.id), d);
  }
  const missing = rows.filter(
    (inv) => !demoByKey.has(String(inv.id)) && !demoByKey.has(String(inv.legacyId))
  );

  if (missing.length > 0) {
    const demoRows = getInvoices();
    for (const inv of missing) {
      demoRows.push({
        id: inv.legacyId || `inv-${inv.id}`,
        clientId: inv.clientId,
        clientName: inv.clientName,
        invoiceNumber: inv.invoiceNumber,
        issuedAt: inv.issuedAt,
        dueDate: inv.dueDate,
        total: inv.total,
        amountPaid: inv.amountPaid,
        balanceDue: inv.balanceDue,
        status: inv.status,
        paidAt: inv.paidAt,
        lineItems: inv.lineItems,
        createdAt: inv.createdAt,
        updatedAt: inv.updatedAt,
        supabaseInvoiceId: inv.id,
      });
    }
    setInvoices(demoRows);

    // Twin the payments belonging to those invoices.
    const demoPayRows = getPayments();
    for (const inv of missing) {
      const payments = await fetchPaymentsForInvoice(inv.id);
      for (const p of payments) {
        if (demoPayRows.some((d) => String(d.id) === String(p.legacyId) || String(d.supabasePaymentId) === String(p.id))) continue;
        demoPayRows.push({
          id: p.legacyId || `pmt-${p.id}`,
          clientId: p.clientId,
          invoiceId: inv.legacyId || `inv-${inv.id}`,
          amount: p.amount,
          method: p.method,
          receivedDate: p.receivedDate,
          memo: p.memo,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          supabasePaymentId: p.id,
        });
      }
    }
    setPayments(demoPayRows);
  }

  return rows;
}

/** Demo reset support: clear Supabase payments + invoices (re-synced after). */
export async function clearSupabaseInvoices() {
  const { error: pmtError } = await supabase.from('payments').delete().neq('id', 0);
  if (pmtError) throw pmtError;
  const { error: invError } = await supabase.from('invoices').delete().neq('id', 0);
  if (invError) throw invError;
  return { paymentsCleared: true, invoicesCleared: true };
}
