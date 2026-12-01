import React, { useState, useMemo, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  getCandidates, getJobById, normalizeStatus, resolveDemoJobId,
  getAllowedTransitions, getRecruitingStage, changeCandidateStatus, getCandidateById,
  findCandidateByEmail, createCandidate, submitCandidateToJob, isEmployee,
} from '@/utils/storage';
import {
  fetchJobs, fetchApplications, fetchPersons, syncCandidateToSupabase, reconcilePipeline, reconcileJobs, isRlsDenied,
} from '@/lib/pipeline';
import { useAuth } from '@/context/AuthContext.jsx';
import { useCapabilities } from '@/lib/capabilities';
import DataTable from '@/components/table/DataTable.jsx';
import { Empty, AccessDenied } from '@/components/ui';
import { useToasts } from '@/components/ui/ToastProvider.jsx';
import QuickAddCandidate from '@/components/QuickAddCandidate.jsx';

const STATUS_COLORS = {
  'Applied': 'bg-gray-100 text-gray-800',
  'Reviewed': 'bg-blue-100 text-blue-800',
  'Submitted': 'bg-indigo-100 text-indigo-800',
  'Interview': 'bg-purple-100 text-purple-800',
  'Hired': 'bg-emerald-100 text-emerald-800',
  'Rejected': 'bg-red-100 text-red-800',
  'Active Assignment': 'bg-green-100 text-green-800',
  'Assignment Ended': 'bg-orange-100 text-orange-800',
};

const FILTER_OPTIONS = ['All', 'Applied', 'Reviewed', 'Submitted', 'Interview', 'Hired', 'Rejected'];

// Slice 1 (thin): per-job candidates read from Supabase (shared) with a
// demo-store fallback. Writes still go to the demo row, then sync.
function attachDemoTwins(apps) {
  const demoRows = getCandidates();
  return apps.map((a) => {
    const twin = demoRows.find((d) => String(d.supabaseApplicationId) === String(a.id))
      || demoRows.find((d) => (d.email || '').trim().toLowerCase() === (a.email || '').trim().toLowerCase()
        && String(d.submittedJobId) === String(a.legacyJobId));
    return { ...a, demoCandidateId: twin ? twin.id : null };
  });
}

export default function JobCandidates() {
  const { jobId } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToasts();
  const { session } = useAuth();
  // Slice 7: Quick Add Candidate is a candidates.quickadd action (all
  // internal staff by default). This route is auth-only, so the button is
  // hidden from client/candidate users.
  const { hasCapability } = useCapabilities();
  const [statusFilter, setStatusFilter] = useState('All');
  const [data, setData] = useState([]);
  const [job, setJob] = useState(null);
  // Slice 7: an RLS denial is not an outage — show the denied state and
  // never fall back to the unscoped demo store.
  const [denied, setDenied] = useState(false);
  // ATS/CRM milestone (slice 6): submit an EXISTING candidate to this
  // order, or Quick Add a new one with this order pre-selected.
  const [talent, setTalent] = useState([]);
  const [talentQuery, setTalentQuery] = useState('');
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  // Batch 5 (F12): rejection reason is collected inline, not via the
  // native dialog.
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectNote, setRejectNote] = useState('');

  const userEmail = session?.user?.email || '';

  const loadTalent = async () => {
    try {
      const people = await fetchPersons();
      setTalent(people.map((p) => ({ name: p.name, email: p.email || '', phone: p.phone || '' })));
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      const byEmail = new Map();
      for (const c of getCandidates()) {
        const email = (c.email || '').trim().toLowerCase();
        if (email && !byEmail.has(email)) byEmail.set(email, { name: c.name, email: c.email, phone: c.phone || '' });
      }
      setTalent([...byEmail.values()]);
    }
  };

  const loadSupabase = async () => {
    const jobs = await fetchJobs();
    const found = jobs.find((j) => String(j.id) === String(jobId));
    setJob(found || null);
    const apps = await fetchApplications({ jobId: Number(jobId) });
    setData(attachDemoTwins(apps));
  };

  const load = async () => {
    try {
      await loadSupabase();
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      try {
        // The shared fetch failed: try the reconcile (it re-syncs and
        // re-fetches) before falling back to local demo data.
        await reconcilePipeline();
        await loadSupabase();
      } catch (err2) {
        if (isRlsDenied(err2)) { setDenied(true); return; }
        // Twin Supabase jobs first (best-effort): demo rows key jobs by
        // legacy id ('job-001', or a UUID for jobs created in another
        // session) while this page's jobId is the numeric id from the URL
        // — without the twinning, the filter below matches nothing.
        try { await reconcileJobs(); } catch { /* best effort — filter still runs */ }
        const targetJobId = resolveDemoJobId(jobId);
        setJob(getJobById(targetJobId) || null);
        setData(getCandidates()
          .filter(c => resolveDemoJobId(c.submittedJobId) === targetJobId || resolveDemoJobId(c.currentJobId) === targetJobId)
          .map((c) => ({
            id: c.id,
            demoCandidateId: c.id,
            name: c.name,
            email: c.email || '-',
            status: normalizeStatus(c.status),
            lastActionAt: c.lastActionAt || null,
            history: c.statusHistory || [],
          })));
      }
    }
  };

  useEffect(() => {
    load();
    loadTalent();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  const handleSubmitExisting = async (person) => {
    // Ensure a demo row exists for this person (create the record if the
    // person only exists in the shared store), then submit to this order.
    let demo = findCandidateByEmail(person.email);
    if (!demo) {
      const created = createCandidate({ name: person.name, email: person.email, phone: person.phone });
      if (!created) {
        addToast({ type: 'error', message: 'Could not find the local record for this candidate.' });
        return;
      }
      demo = created.candidate;
    }
    const result = submitCandidateToJob(demo.id, jobId, userEmail || 'recruiter');
    if (!result) {
      addToast({ type: 'error', message: 'Could not submit the candidate. Please try again.' });
      return;
    }
    if (result.alreadySubmitted) {
      // A re-submit after a failed sync lands here (the mirror already
      // exists locally) — sync it again rather than assuming it shared.
      const syncResult = await syncCandidateToSupabase(result.candidate);
      if (syncResult === 'failed' || syncResult === 'skipped') {
        addToast({ type: 'error', message: `${person.name} is submitted locally, but the shared save did not confirm — the order will not show this submission in other sessions yet. Try again.` });
        return;
      }
      addToast({ message: `${person.name} is already on this order.`, kind: 'success' });
      return;
    }
    const syncResult = await syncCandidateToSupabase(result.candidate);
    if (syncResult === 'failed') {
      addToast({ type: 'error', message: `${person.name} is submitted locally, but the shared save failed — the order will not show this submission in other sessions yet. Try again.` });
      return;
    }
    if (syncResult === 'skipped') {
      addToast({ type: 'error', message: `${person.name} is submitted locally. The submission will sync to the shared store once the order record syncs — try again then.` });
      return;
    }
    await load();
    addToast({ message: `${person.name} submitted to ${job?.title || 'this order'} as Applied.`, kind: 'success' });
  };

  const handleAction = async (applicationId, newStatus, note) => {
    const row = data.find((r) => String(r.id) === String(applicationId));
    const demoId = row?.demoCandidateId;
    if (!demoId) {
      addToast({ type: 'error', message: 'Could not find the local record for this application.' });
      return;
    }
    const result = changeCandidateStatus(demoId, newStatus, { note });
    if (result) {
      // Batch 5 (F12): show the new status in this row right away — the
      // shared-store reload below round-trips through Supabase and can
      // return the pre-change row on its first pass, so the text would
      // otherwise lag one render behind the toast. (Same fix the
      // Candidate Pipeline list already has.)
      setData((prev) => prev.map((r) => (String(r.id) === String(applicationId)
        ? { ...r, status: normalizeStatus(result) }
        : r)));
      const updated = getCandidateById(demoId);
      if (updated) await syncCandidateToSupabase(updated);
      await load();
      addToast({ type: 'success', message: `Candidate status updated to "${result}".` });
    } else {
      addToast({ type: 'error', message: 'Status transition not allowed.' });
    }
  };

  const confirmReject = (applicationId) => {
    const note = rejectNote;
    setRejectTarget(null);
    setRejectNote('');
    handleAction(applicationId, 'Rejected', note);
  };

  const rows = useMemo(() => {
    let items = data;
    if (statusFilter !== 'All') {
      // Match the displayed stage too: a placed candidate shows Hired
      // alongside Active Assignment, so the Hired filter must find them.
      items = items.filter(c => normalizeStatus(c.status) === statusFilter || getRecruitingStage(c) === statusFilter);
    }
    return items.map(c => {
      const status = normalizeStatus(c.status);
      return {
        id: c.id,
        name: c.name,
        email: c.email || '-',
        status,
        recruitingStage: getRecruitingStage(c),
        lastAction: c.lastActionAt ? new Date(c.lastActionAt).toLocaleDateString() : '-',
        allowed: getAllowedTransitions(status),
        demoCandidateId: c.demoCandidateId,
      };
    });
  }, [data, statusFilter]);

  const columns = [
    { key: 'name', header: 'Candidate', render: (v, row) => (
      <Link to={`/candidates/${row.id}`} className="text-blue-600 hover:underline font-medium">{v}</Link>
    )},
    { key: 'email', header: 'Email' },
    { key: 'status', header: 'Status', render: (v, row) => {
      const rs = row.recruitingStage;
      return (
        <span className="inline-flex gap-1 flex-wrap">
          {rs && rs !== v && (
            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[rs] || 'bg-gray-100'}`}>{rs}</span>
          )}
          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[v] || 'bg-gray-100'}`}>{v}</span>
          {isEmployee(row.demoCandidateId) && (
            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">Employee</span>
          )}
        </span>
      );
    }},
    { key: 'lastAction', header: 'Last Action' },
    { key: 'id', header: 'Actions', render: (_, row) => {
      const quickActions = row.allowed.filter(s => ['Reviewed', 'Submitted', 'Interview', 'Hired', 'Rejected'].includes(s));
      if (quickActions.length === 0) {
        return <span className="text-xs text-gray-400 italic">No actions</span>;
      }
      const btnCls = { Reviewed: 'bg-blue-600', Submitted: 'bg-indigo-600', Interview: 'bg-purple-600', Hired: 'bg-emerald-600', Rejected: 'bg-red-600' };
      const btnLabel = { Reviewed: 'Review', Submitted: 'Submit', Interview: 'Interview', Hired: 'Hire', Rejected: 'Reject' };
      return (
        <div className="flex flex-col gap-1">
          <div className="flex gap-1 flex-wrap">
            {quickActions.map(s => {
              const isReopen = s === 'Reviewed' && row.status === 'Rejected';
              return (
                <button
                  key={s}
                  onClick={() => (s === 'Rejected' ? setRejectTarget(row.id) : handleAction(row.id, s))}
                  className={`text-white px-2 py-1 rounded text-xs font-medium ${isReopen ? 'bg-yellow-500' : (btnCls[s] || 'bg-gray-600')}`}
                >
                  {isReopen ? 'Reopen' : btnLabel[s]}
                </button>
              );
            })}
          </div>
          {rejectTarget === row.id && (
            <div className="bg-red-50 border border-red-200 rounded p-2 space-y-1">
              <input
                value={rejectNote}
                onChange={e => setRejectNote(e.target.value)}
                className="w-full border rounded px-2 py-1 text-xs"
                placeholder="Rejection reason"
              />
              <div className="flex gap-1">
                <button
                  onClick={() => confirmReject(row.id)}
                  className="bg-red-600 text-white px-2 py-1 rounded text-xs font-medium"
                >
                  Confirm
                </button>
                <button
                  onClick={() => { setRejectTarget(null); setRejectNote(''); }}
                  className="border px-2 py-1 rounded text-xs"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      );
    }},
  ];

  if (denied) {
    return <AccessDenied />;
  }

  if (!job) {
    return <div className="p-4 text-gray-500">Job not found.</div>;
  }

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <button onClick={() => navigate('/jobs')} className="text-blue-600 hover:underline text-sm mb-4 inline-block">&larr; Back to Jobs</button>

      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-semibold">{job.title}</h1>
          <p className="text-sm text-gray-600">{job.client_name} | {job.location}</p>
        </div>
        <span className="text-sm text-gray-500">{rows.length} candidate{rows.length !== 1 ? 's' : ''}</span>
      </div>

      <div className="flex items-center gap-3 mb-4">
        <label className="text-sm text-gray-600">Status:</label>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm"
        >
          {FILTER_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        {hasCapability('candidates.quickadd') && (
          <button
            onClick={() => setQuickAddOpen(true)}
            className="ml-auto bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700"
          >
            Quick Add Candidate
          </button>
        )}
      </div>

      {/* Submit an existing candidate to this order */}
      <div className="mb-6 border rounded-xl bg-white p-4">
        <h2 className="text-sm font-semibold text-gray-900 mb-1">Submit an existing candidate to this order</h2>
        <p className="text-xs text-gray-500 mb-3">Search the talent pool — submitting creates a recruiting record for this order only; the candidate&apos;s stage on other orders is untouched.</p>
        <input
          type="text"
          placeholder="Search by name, email, or phone"
          value={talentQuery}
          onChange={(e) => setTalentQuery(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm w-80 mb-3"
        />
        {(() => {
          const q = talentQuery.trim().toLowerCase();
          const onOrder = new Set(data.map((d) => (d.email || '').trim().toLowerCase()));
          const matches = talent
            .filter((p) => !onOrder.has((p.email || '').trim().toLowerCase()))
            .filter((p) => !q
              || (p.name || '').toLowerCase().includes(q)
              || (p.email || '').toLowerCase().includes(q)
              || (p.phone || '').toLowerCase().includes(q));
          if (talent.length === 0) return <p className="text-sm text-gray-500">No candidates in the talent pool yet.</p>;
          if (matches.length === 0) return <p className="text-sm text-gray-500">{q ? 'No matching candidates outside this order.' : 'Everyone in the talent pool is already on this order.'}</p>;
          return (
            <ul className="divide-y divide-gray-100 max-h-64 overflow-y-auto">
              {matches.slice(0, 10).map((p) => (
                <li key={p.email} className="py-2 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <span className="font-medium text-sm text-gray-900">{p.name}</span>
                    <span className="text-xs text-gray-500 ml-2">{p.email}{p.phone ? ` · ${p.phone}` : ''}</span>
                  </div>
                  <button
                    onClick={() => handleSubmitExisting(p)}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1 rounded text-xs font-medium shrink-0"
                  >
                    Submit to this order
                  </button>
                </li>
              ))}
            </ul>
          );
        })()}
      </div>

      {rows.length === 0 ? (
        <Empty title="No candidates for this job" hint="Candidates submitted to this job will appear here." />
      ) : (
        <DataTable columns={columns} rows={rows} pageSize={10} />
      )}

      <QuickAddCandidate
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        jobId={jobId}
        jobTitle={job?.title}
        onCreated={() => load()}
      />
    </div>
  );
}
