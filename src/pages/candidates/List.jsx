import React, { useState, useMemo, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  getCandidates, getJobById, normalizeStatus, resolveDemoJobId,
  getAllowedTransitions, getRecruitingStage, changeCandidateStatus,
  setAssignmentPrefill, getCandidateById, isEmployee,
} from '@/utils/storage';
import {
  fetchApplications, reconcilePipeline, reconcileJobs, syncCandidateToSupabase, isRlsDenied,
} from '@/lib/pipeline';
import DataTable from '@/components/table/DataTable.jsx';
import { Empty, AccessDenied, Loader } from '@/components/ui';
import { useToasts } from '@/components/ui/ToastProvider.jsx';
import { useCapabilities } from '@/lib/capabilities';
import { useNavigate } from 'react-router-dom';
import QuickAddCandidate from '@/components/QuickAddCandidate.jsx';

const FILTER_OPTIONS = ['All', 'Applied', 'Reviewed', 'Submitted', 'Interview', 'Hired', 'Rejected', 'Active Assignment', 'Assignment Ended'];

const STATUS_COLORS = {
  'Applied': 'bg-gray-100 text-gray-800',
  'Reviewed': 'bg-blue-100 text-blue-800',
  'Submitted': 'bg-indigo-100 text-indigo-800',
  'Interview': 'bg-purple-100 text-purple-800',
  'Hired': 'bg-emerald-100 text-emerald-800',
  'Rejected': 'bg-red-100 text-red-800',
  'Assigned': 'bg-cyan-100 text-cyan-800',
  'Active Assignment': 'bg-green-100 text-green-800',
  'Assignment Ended': 'bg-orange-100 text-orange-800',
};

const ACTION_LABELS = {
  'Reviewed': { label: 'Mark Reviewed', cls: 'bg-blue-600 hover:bg-blue-700' },
  'Submitted': { label: 'Submit to Client', cls: 'bg-indigo-600 hover:bg-indigo-700' },
  'Interview': { label: 'Schedule Interview', cls: 'bg-purple-600 hover:bg-purple-700' },
  'Hired': { label: 'Mark Hired', cls: 'bg-emerald-600 hover:bg-emerald-700' },
  'Rejected': { label: 'Reject', cls: 'bg-red-600 hover:bg-red-700' },
};

// Slice 1 (thin): the pipeline reads Supabase (shared across sessions) with
// a demo-store fallback when Supabase is unreachable. Writes still go to the
// demo store as today, then sync to Supabase (best-effort). Each row carries
// demoCandidateId so actions keep working on the demo row; the assignment
// prefill uses demo ids because the assignment form still reads demo store.
function attachDemoTwins(apps) {
  const demoRows = getCandidates();
  return apps.map((a) => {
    const twin = demoRows.find((d) => String(d.supabaseApplicationId) === String(a.id))
      || demoRows.find((d) => (d.email || '').trim().toLowerCase() === (a.email || '').trim().toLowerCase()
        && String(d.submittedJobId) === String(a.legacyJobId));
    return { ...a, demoCandidateId: twin ? twin.id : null };
  });
}

function mapDemoRow(c) {
  // The demo store keys jobs by legacy id, but a twin created from a
  // Supabase application can carry the UUID legacy id of a job the demo
  // store only knows after reconcileJobs runs (e.g. the Harborline
  // Warehouse order). Normalize first so the title resolves instead of
  // rendering '-'.
  const jobId = resolveDemoJobId(c.submittedJobId);
  const job = jobId ? getJobById(jobId) : null;
  return {
    id: c.id,
    demoCandidateId: c.id,
    name: c.name,
    email: c.email || '-',
    job: job?.title || '-',
    status: normalizeStatus(c.status),
    lastAction: c.lastActionAt ? new Date(c.lastActionAt).toLocaleDateString() : '-',
    _sortDate: c.lastActionAt || c.createdAt || '',
    legacyJobId: c.submittedJobId || null,
    history: c.statusHistory || [],
    clientDecision: c.clientDecision || null,
    clientDecisionNote: c.clientDecisionNote || '',
    clientDecidedAt: c.clientDecidedAt || null,
  };
}

function deriveDecisions(rows, days = 30) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  return rows
    .filter((r) => r.clientDecision && r.clientDecidedAt && new Date(r.clientDecidedAt) >= cutoff)
    .map((r) => ({
      applicationId: r.id,
      demoCandidateId: r.demoCandidateId,
      candidateName: r.name,
      jobId: r.legacyJobId,
      jobTitle: r.job,
      decision: r.clientDecision,
      note: r.clientDecisionNote,
      decidedAt: r.clientDecidedAt,
    }));
}

export default function CandidatesList() {
  const [statusFilter, setStatusFilter] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  // Batch 5 (F12): rejection reason is collected inline, not via the
  // native dialog. (The optimistic status update below already
  // exists on this page — the reload-then-toast revert was fixed here in
  // the flash-fixes batch.)
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectNote, setRejectNote] = useState('');
  const [data, setData] = useState([]);
  const [decisions, setDecisions] = useState([]);
  // The list loads async — show a loader on mount instead of flashing
  // "No candidates found" before the first rows arrive.
  const [loading, setLoading] = useState(true);
  const [showDecisions, setShowDecisions] = useState(true);
  const [usingFallback, setUsingFallback] = useState(false);
  // Slice 7: an RLS denial is not an outage — show the denied state and
  // never fall back to the unscoped demo store.
  const [denied, setDenied] = useState(false);
  const { addToast } = useToasts();
  const navigate = useNavigate();
  // Slice 7: Quick Add Candidate (candidates.quickadd) and Create Assignment
  // (assignments.manage) are capability actions. This route is auth-only,
  // so the buttons are hidden from users who lack the capability.
  const { hasCapability } = useCapabilities();

  const toRows = (list) => attachDemoTwins(list).map((a) => ({
    ...a,
    job: a.jobTitle,
    lastAction: a.lastActionAt ? new Date(a.lastActionAt).toLocaleDateString() : '-',
    _sortDate: a.lastActionAt || a.createdAt || '',
  }));

  const loadFromSupabase = async () => {
    // Render fast from Supabase, then reconcile in the background (pushes
    // this browser's demo rows up, creates missing twins) and refresh.
    const apps = await fetchApplications();
    const rows = toRows(apps);
    setData(rows);
    setDecisions(deriveDecisions(rows));
    // Twin Supabase jobs into the demo store too: fallback rows (and the
    // per-order fallback filter) resolve job titles through the demo job
    // list, and a job created in another session has no demo row until
    // this runs. Best-effort — a jobs failure must not break the pipeline.
    Promise.all([
      reconcilePipeline(),
      reconcileJobs().catch(() => null),
    ])
      .then(([fresh]) => {
        const next = toRows(fresh);
        setData(next);
        setDecisions(deriveDecisions(next));
      })
      .catch(() => {});
  };

  const loadFromDemo = () => {
    const rows = getCandidates().map(mapDemoRow);
    setData(rows);
    setDecisions(deriveDecisions(rows));
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
      try {
        await loadFromSupabase();
        if (mounted) setUsingFallback(false);
      } catch (err) {
        if (isRlsDenied(err)) { if (mounted) setDenied(true); return; }
        // The shared fetch failed: try the reconcile (it re-syncs and
        // re-fetches) before falling back to local demo data.
        try {
          const apps = await reconcilePipeline();
          if (!mounted) return;
          const rows = toRows(apps);
          setData(rows);
          setDecisions(deriveDecisions(rows));
          setUsingFallback(false);
        } catch (err2) {
          if (isRlsDenied(err2)) { if (mounted) setDenied(true); return; }
          if (mounted) { loadFromDemo(); setUsingFallback(true); }
        }
      }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreateAssignment = (demoCandidateId, legacyJobId) => {
    setAssignmentPrefill(demoCandidateId, legacyJobId);
    navigate('/assignments/new');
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
      // Show the new status in this row right away: the shared-store
      // reload below round-trips through Supabase and can return the
      // pre-change row on its first pass, so the text would otherwise
      // lag one render behind the toast. The reload still runs and
      // confirms (or corrects) the row from the server.
      setData((prev) => prev.map((r) => (String(r.id) === String(applicationId)
        ? { ...r, status: normalizeStatus(result) }
        : r)));
      const updated = getCandidateById(demoId);
      if (updated) await syncCandidateToSupabase(updated);
      try {
        const apps = await fetchApplications();
        const rows = toRows(apps);
        setData(rows);
        setDecisions(deriveDecisions(rows));
        setUsingFallback(false);
      } catch (err) {
        if (isRlsDenied(err)) { setDenied(true); return; }
        loadFromDemo();
        setUsingFallback(true);
      }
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
    // ATS/CRM milestone (slice 6): search the pipeline by name/email.
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter((c) =>
        (c.name || '').toLowerCase().includes(q)
        || (c.email || '').toLowerCase().includes(q)
      );
    }
    return items.map(c => {
      const status = normalizeStatus(c.status);
      return {
        id: c.id,
        name: c.name,
        email: c.email || '-',
        job: c.job || '-',
        status,
        recruitingStage: getRecruitingStage(c),
        lastAction: c.lastAction || '-',
        _sortDate: c._sortDate || '',
        allowed: getAllowedTransitions(status),
        demoCandidateId: c.demoCandidateId,
      };
    }).sort((a, b) => (b._sortDate || '').localeCompare(a._sortDate || ''));
  }, [data, statusFilter, searchQuery]);

  const columns = [
    { key: 'name', header: 'Candidate', render: (v, row) => (
      <Link to={`/candidates/${row.id}`} className="text-blue-600 hover:underline font-medium">{v}</Link>
    )},
    { key: 'email', header: 'Email' },
    { key: 'job', header: 'Job' },
    { key: 'status', header: 'Status', render: (v, row) => {
      const rs = row.recruitingStage;
      return (
        <span className="inline-flex gap-1 flex-wrap">
          {rs && rs !== v && (
            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[rs] || 'bg-gray-100 text-gray-800'}`}>{rs}</span>
          )}
          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[v] || 'bg-gray-100 text-gray-800'}`}>{v}</span>
          {isEmployee(row.demoCandidateId) && (
            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">Employee</span>
          )}
        </span>
      );
    }},
    { key: 'lastAction', header: 'Last Action' },
    { key: 'id', header: 'Actions', render: (_, row) => {
      if (row.allowed.length === 0) {
        return <span className="text-xs text-gray-400 italic">No actions available</span>;
      }
      return (
        <div className="flex flex-col gap-1">
          <div className="flex gap-1 flex-wrap">
            {row.allowed.map(s => {
              const isReopen = s === 'Reviewed' && row.status === 'Rejected';
              const a = isReopen
                ? { label: 'Reopen', cls: 'bg-yellow-500 hover:bg-yellow-600' }
                : ACTION_LABELS[s];
              if (!a) return null;
              return (
                <button
                  key={s}
                  onClick={() => (s === 'Rejected' ? setRejectTarget(row.id) : handleAction(row.id, s))}
                  className={`text-white px-2 py-1 rounded text-xs font-medium ${a.cls}`}
                >
                  {a.label}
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

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">Candidate Pipeline</h1>
      </div>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now. Changes here will sync when it comes back.
        </p>
      )}

      {decisions.length > 0 && showDecisions && (
        <div className="mb-6 border border-blue-200 rounded-xl bg-blue-50/50 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 bg-blue-100/60 border-b border-blue-200">
            <h2 className="text-sm font-semibold text-blue-900">Client Decisions ({decisions.length})</h2>
            <button onClick={() => setShowDecisions(false)} className="text-blue-600 hover:text-blue-800 text-xs font-medium">Dismiss</button>
          </div>
          <div className="divide-y divide-blue-100">
            {decisions.map(d => (
              <div key={d.applicationId} className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm text-gray-900">{d.candidateName}</span>
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${d.decision === 'Approved' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                      {d.decision}
                    </span>
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    {d.jobTitle} &middot; {d.decidedAt ? new Date(d.decidedAt).toLocaleDateString() : ''}
                    {d.note && <span className="ml-2 italic text-gray-400">&quot;{d.note}&quot;</span>}
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  {d.decision === 'Approved' ? (
                    hasCapability('assignments.manage') && (
                      <button
                        onClick={() => handleCreateAssignment(d.demoCandidateId, d.jobId)}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded text-xs font-medium"
                      >
                        Create Assignment
                      </button>
                    )
                  ) : (
                    <Link
                      to={`/candidates/${d.applicationId}`}
                      className="bg-gray-600 hover:bg-gray-700 text-white px-3 py-1.5 rounded text-xs font-medium"
                    >
                      View Candidate
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3 mb-4">
        <input
          type="text"
          placeholder="Search by name or email"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm w-72"
        />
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

      {loading ? (
        <div className="py-8"><Loader label="Loading candidates…" /></div>
      ) : rows.length === 0 ? (
        <Empty title="No candidates found" hint="Candidates will appear here as they enter the pipeline." />
      ) : (
        <DataTable columns={columns} rows={rows} pageSize={10} />
      )}

      <QuickAddCandidate
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        onCreated={() => {
          // Reload the pipeline so the new record shows up.
          loadFromSupabase().catch(() => loadFromDemo());
        }}
      />
    </div>
  );
}
