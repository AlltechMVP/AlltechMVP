import { supabase } from '@/lib/supabase';
import { isDev, isDemoMode } from '@/config/dev';
import { compareProfile, saveProfile } from '@/lib/profileMatch';
import { OrderReview, ProfileReview } from '@/components/ProfileReview.jsx';
import { recruiterIntake } from '@/lib/recruiterIntake';
import { matchesSearch } from '@/lib/candidateIntake';
import { useCapabilities } from '@/lib/capabilities';
import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  getCandidates,
  normalizeStatus, getRecruitingStage, getJobs,
} from '@/utils/storage';
import {
  fetchPersons, fetchApplications, fetchJobs, isRlsDenied,
} from '@/lib/pipeline';
import { useAuth } from '@/context/AuthContext.jsx';
import { useToasts } from '@/components/ui/ToastProvider.jsx';
import { Empty, AccessDenied } from '@/components/ui';
import DataTable from '@/components/table/DataTable.jsx';
import QuickAddCandidate from '@/components/QuickAddCandidate.jsx';

const STATUS_COLORS = {
  'Applied': 'bg-gray-100 text-gray-800',
  'Reviewed': 'bg-blue-100 text-blue-800',
  'Submitted': 'bg-indigo-100 text-indigo-800',
  'Interview': 'bg-purple-100 text-purple-800',
  'Hired': 'bg-emerald-100 text-green-800',
  'Rejected': 'bg-red-100 text-red-800',
  'Assigned': 'bg-cyan-100 text-cyan-800',
  'Active Assignment': 'bg-green-100 text-green-800',
  'Assignment Ended': 'bg-orange-100 text-orange-800',
};

function dedupePersons(rows) {
  const byEmail = new Map();
  for (const r of rows) {
    const email = (r.email || '').trim().toLowerCase();
    if (!email) continue;
    if (!byEmail.has(email)) byEmail.set(email, r);
  }
  return [...byEmail.values()];
}

function demoPersons() {
  return dedupePersons(getCandidates()).map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email || '',
    phone: c.phone || '',
    status: normalizeStatus(c.status),
    demoCandidateId: c.id,
  }));
}

function demoApplications() {
  return getCandidates()
    .filter((c) => c.submittedJobId)
    .map((c) => ({
      id: c.id,
      email: c.email || '',
      jobId: c.submittedJobId,
      jobTitle: (getJobs().find((j) => String(j.id) === String(c.submittedJobId)) || {}).title || String(c.submittedJobId),
      status: normalizeStatus(c.status),
      history: c.statusHistory || [],
    }));
}

export default function TalentSearch() {
  const { profile, role } = useAuth();
  const key = JSON.stringify([profile?.id, profile?.tenant_id, role]);
  return <SearchSession key={key} />;
}

function SearchSession() {
  const { hasCapability } = useCapabilities();
  const { session, profile } = useAuth();
  const { addToast } = useToasts();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [persons, setPersons] = useState([]);
  const [applications, setApplications] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [submitJobId, setSubmitJobId] = useState({});
  const [usingFallback, setUsingFallback] = useState(false);
  const [denied, setDenied] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);

  const [criteria, change] = useState({ job: '', skills: '', shift: '', start: '' });
  const [profiles, setProfiles] = useState(new Map());
  const [mode, setMode] = useState('loading');
  const [revision, reload] = useState(0);
  const [editing, edit] = useState(null);
  const job = jobs.find(j => String(j.id) === criteria.job);
  const preview = mode === 'preview';
  const enabled = !usingFallback && (mode === 'shared' || preview);

  useEffect(() => {
    let active = true;
    setMode('loading');
    setProfiles(new Map());
    edit(null);
    (async () => {
      try {
        const { data, error } = await supabase.from('candidate_matching_profiles')
          .select('*').eq('tenant_id', profile.tenant_id);
        if (!active) return;
        if (error) {
          if ((isDev || isDemoMode) && ['PGRST205','42P01'].includes(error.code)) {
            setMode('preview');
            return;
          }
          throw error;
        }
        setProfiles(new Map(data.filter(row => row.tenant_id === profile.tenant_id)
          .map(row => [row.candidate_id, row])));
        setMode('shared');
      } catch { if (active) setMode('unavailable'); }
    })();
    return () => { active = false; };
  }, [revision, profile.tenant_id]);

  async function save(current, values) {
    const result = preview ? { ...current, ...values, updated_at: new Date().toISOString() }
      : await saveProfile(supabase, current, values);
    setProfiles(previous => new Map(previous).set(current.candidate_id, result));
    edit(null);
    addToast({ type: 'success', message: preview ? 'Applied to this preview only.' : 'Matching profile saved.' });
  }

  const userEmail = session?.user?.email || '';

  const load = async () => {
    try {
      const [people, apps] = await Promise.all([fetchPersons(), fetchApplications()]);
      const cached = getCandidates();
      setPersons(people.map(p => ({
        ...p, demoCandidateId: cached.find(r => r.supabasePersonId === p.id)?.id,
      })));
      setApplications(apps);
      setUsingFallback(false);
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      setPersons(demoPersons());
      setApplications(demoApplications());
      setUsingFallback(true);
    }
    try {
      setJobs((await fetchJobs()).filter(j => j.status === 'Open'));
    } catch { setJobs([]); }
  };

  useEffect(() => {
    load();
    const refresh = () => { load(); reload(n => n + 1); };
    window.addEventListener('alltech:review-candidate', refresh);
    return () => window.removeEventListener('alltech:review-candidate', refresh);
  }, []);

  const pending = React.useRef(new Set());
  const submit = async (person, jobId) => {
    if (!jobId || !person.id || !hasCapability('pipeline.manage')) {
      addToast({ type: 'error', message: 'Select an open order and verify submission access.' });
      return;
    }
    const key = JSON.stringify([person.id, jobId]);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    try {
      const result = await recruiterIntake(person, { jobId, selectedId: person.id, actor: userEmail || 'recruiter' });
      addToast({ type: 'success', message: result.alreadySubmitted
        ? 'Already on the order. Existing stage preserved.'
        : person.name + ' added to the order as Applied.' });
      await load();
    } catch (err) {
      addToast({ type: 'error', message: err?.intakeMessage || 'Save unconfirmed. Check the order and retry.' });
    } finally {
      pending.current.delete(key);
    }
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let items = persons;
    if (q) items = items.filter(p => {
      const info = enabled && profiles.get(p.id);
      return matchesSearch(p, q) || (info && [...info.skills, info.work_area, ...info.shifts]
        .some(value => value.toLowerCase().includes(q)));
    });
    const belongs = (a, p) => usingFallback
      ? Boolean(p.email && (a.email || '').trim().toLowerCase() === p.email.trim().toLowerCase())
      : a.candidateId === p.id;
    if (statusFilter !== 'All') {
      // Match the displayed stage too: a placed candidate shows Hired on
      // their order row alongside Active Assignment, so the Hired filter
      // must find them.
      items = items.filter((p) => {
        if (normalizeStatus(p.status) === statusFilter) return true;

        return applications.some((a) => belongs(a, p) && getRecruitingStage(a) === statusFilter);
      });
    }
    return items.map((p) => {

      const orders = applications.filter((a) => belongs(a, p));
      const latest = orders[0]; // applications arrive most-recent-first
      return {
        ...p,
        orders,
        viewId: latest?.id || p.demoCandidateId || p.id,
      };
    });
  }, [persons, applications, query, statusFilter, usingFallback, enabled, profiles]);

  const columns = [
    { key: 'name', header: 'Candidate', render: (v, row) => (
      <Link to={`/candidates/${row.viewId}`} className="text-blue-600 hover:underline font-medium">{v}</Link>
    )},
    { key: 'profile', header: job ? 'Order comparison' : 'Matching profile', render: (_, row) => {
      if (!enabled) return '—';
      const info = profiles.get(row.id);
      const result = job && compareProfile(info, { ...criteria, location: job.location });
      return <div className="text-xs space-y-1 min-w-44 whitespace-normal">
        {info?.updated_at && <p className="text-slate-500">Updated {new Date(info.updated_at).toLocaleDateString()}</p>}
        {result ? <>
          {!!result.matched.length && <p className="text-green-800">Listed · {result.matched.join(', ')}</p>}
          {!!result.verify.length && <p className="text-amber-800">Verify · {result.verify.join(', ')}</p>}
          {result.checks.map(check => <p key={check}>{check}</p>)}
          {!result.checks.length && !result.matched.length && !result.verify.length && <p>Select comparison criteria</p>}
        </> : <>
          <p>{info?.skills?.join(', ') || 'No skills recorded'}</p>
          <p>{[info?.work_area, info?.shifts?.join(', '), info?.available_from].filter(Boolean).join(' · ')}</p>
        </>}
        {!info && !preview ? <p>Agency link unverified</p> : hasCapability('pipeline.manage') &&
          <button type="button" className="text-blue-700 underline" onClick={() => edit(row)}>Review profile</button>}
      </div>;
    }},
    { key: 'email', header: 'Email' },
    { key: 'phone', header: 'Phone', render: (v) => v || '—' },
    { key: 'status', header: 'Status', render: (v) => (
      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[normalizeStatus(v)] || 'bg-gray-100 text-gray-800'}`}>{normalizeStatus(v)}</span>
    )},
    { key: 'orders', header: 'Orders', render: (orders) => (
      orders.length === 0
        ? <span className="text-xs text-gray-400 italic">No orders yet</span>
        : (
          <div className="flex flex-col gap-1">
            {orders.map((o) => {
              const st = normalizeStatus(o.status);
              const rs = getRecruitingStage(o);
              return (
                <span key={o.id} className="text-xs">
                  {o.jobTitle} — {rs && rs !== st ? (
                    <><span className="font-medium">{rs}</span>{' · '}<span className="font-medium">{st}</span></>
                  ) : (
                    <span className="font-medium">{st}</span>
                  )}
                </span>
              );
            })}
          </div>
        )
    )},
    { key: 'id', header: 'Submit to order', render: (_, row) => {
      if (usingFallback || !hasCapability("pipeline.manage")) return null;
      const alreadyOn = (targetJobId) => targetJobId != null && row.orders.some((o) => String(o.jobId) === String(targetJobId) || String(o.legacyJobId) === String(targetJobId));
      return (
        <div className="flex gap-2 items-center">
          <select
            value={submitJobId[row.id] || ''}
            onChange={(e) => setSubmitJobId((prev) => ({ ...prev, [row.id]: e.target.value }))}
            className="border rounded px-2 py-1 text-xs max-w-[180px]"
            aria-label={`Pick an order for ${row.name}`}
          >
            <option value="">Pick an order…</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id} disabled={alreadyOn(j.id) || alreadyOn(j.legacyId)}>
                {j.title} — {j.client_name || ''}{alreadyOn(j.id) || alreadyOn(j.legacyId) ? ' (already on)' : ''}
              </option>
            ))}
          </select>
          <button
            onClick={() => submit(row, submitJobId[row.id])}
            className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1 rounded text-xs font-medium"
          >
            Submit
          </button>
        </div>
      );
    }},
  ];

  if (denied) {
    return <AccessDenied />;
  }

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">Talent Search</h1>
        <button disabled={usingFallback || !hasCapability('candidates.quickadd')}
          onClick={() => setQuickAddOpen(true)}
          className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700"
        >
          Quick Add Candidate
        </button>
      </div>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared talent pool is unreachable right now. Order submission is unavailable.
        </p>
      )}

      {preview && !usingFallback && <p role="status" className="mb-3 text-amber-800">
        Preview only. Use synthetic data. Profiles clear when you leave this page.
      </p>}
      {!usingFallback && mode === 'unavailable' && <p role="alert">Matching profiles unavailable.</p>}
      {!usingFallback && !preview && <button type="button" disabled={mode === 'loading'}
        className="text-blue-700 text-sm mb-2" onClick={() => reload(n => n + 1)}>Reload matching profiles</button>}
      {enabled && <OrderReview jobs={jobs} criteria={criteria} change={change} />}
      {enabled && editing && hasCapability('pipeline.manage') && <ProfileReview person={editing}
        profile={profiles.get(editing.id) || { candidate_id: editing.id }}
        preview={preview} save={save} close={() => edit(null)} />}

      <div className="flex items-center gap-3 mb-4">
        <input
          type="text"
          aria-label="Search candidates" placeholder={enabled ? 'Name, contact, skill, area or shift' : 'Name, email or phone'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm w-80"
        />
        <label className="text-sm text-gray-600">Status:</label>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm"
        >
          {['All', 'Applied', 'Reviewed', 'Submitted', 'Interview', 'Hired', 'Rejected', 'Active Assignment', 'Assignment Ended'].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <span className="text-sm text-gray-500">{rows.length} candidate{rows.length !== 1 ? 's' : ''}</span>
      </div>

      {rows.length === 0 ? (
        <Empty title="No candidates found" hint="Try a different search, or add a candidate with Quick Add." />
      ) : (
        <DataTable columns={columns} rows={rows} pageSize={10} />
      )}

      <QuickAddCandidate
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        onCreated={() => { load(); reload(n => n + 1); }}
      />
    </div>
  );
}
