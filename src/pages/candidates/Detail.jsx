import ApplicationActions from '@/components/ApplicationActions.jsx';
import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getCandidates, getCandidateById, getJobById,
  normalizeStatus, getAllowedTransitions, getRecruitingStage,
  isEmployee,
} from '@/utils/storage';
import { fetchApplication, fetchOnboardingTasks, isRlsDenied } from '@/lib/pipeline';
import { AccessDenied, Loader } from '@/components/ui';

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

function attachDemoTwin(app) {
  const demoRows = getCandidates();
  const twin = demoRows.find((d) => String(d.supabaseApplicationId) === String(app.id))
    || demoRows.find((d) => (d.email || '').trim().toLowerCase() === (app.email || '').trim().toLowerCase()
      && String(d.submittedJobId) === String(app.legacyJobId));
  return { ...app, demoCandidateId: twin ? twin.id : null };
}

function mapDemoCandidate(c) {
  const job = c.submittedJobId ? getJobById(c.submittedJobId) : null;
  return {
    id: c.id,
    demoCandidateId: c.id,
    name: c.name,
    email: c.email,
    phone: c.phone || '',
    status: normalizeStatus(c.status),
    jobTitle: job?.title || null,
    clientName: job?.client_name || null,
    rejectedReason: c.rejectedReason || null,
    history: c.statusHistory || [],
  };
}

export default function CandidateDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [candidate, setCandidate] = useState(null);
  const [usingFallback, setUsingFallback] = useState(false);
  // Slice 3: the person's onboarding progress (null until rows exist).
  const [onboardingProgress, setOnboardingProgress] = useState(null);
  // Slice 7: an RLS denial is not an outage — show the denied state and
  // never fall back to the unscoped demo store.
  const [denied, setDenied] = useState(false);
  // The detail loads async — show a loader first instead of flashing
  // "Candidate not found." before the first rows arrive.
  const [loading, setLoading] = useState(true);
  const load = async () => {
    let loaded = null;
    try {
      const app = await fetchApplication(id);
      loaded = attachDemoTwin(app);
      setCandidate(loaded);
      setUsingFallback(false);
      // Slice 3: staff see the person's onboarding completion here.
      // Rows exist only once the person has entered onboarding.
      try {
        const rows = await fetchOnboardingTasks(app.candidateId);
        setOnboardingProgress(rows.length > 0
          ? { done: rows.filter((r) => r.done).length, total: rows.length }
          : null);
      } catch {
        setOnboardingProgress(null);
      }
    } catch (err) {
      if (isRlsDenied(err)) { setCandidate(null); setDenied(true); setUsingFallback(false); return null; }
      const demo = getCandidateById(id);
      loaded = demo ? mapDemoCandidate(demo) : null;
      setCandidate(loaded);
      setUsingFallback(true);
      setOnboardingProgress(null);
    } finally {
      setLoading(false);
    }
    return loaded;
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (loading) {
    return (
      <div className="p-4">
        <Loader label="Loading candidate…" />
      </div>
    );
  }

  if (denied) {
    return <AccessDenied />;
  }

  if (!candidate) {
    return (
      <div className="p-4">
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm text-amber-800">
          Candidate not found.{' '}
          <button onClick={() => navigate('/candidates')} className="underline font-medium">Back to pipeline</button>
        </div>
      </div>
    );
  }

  const status = normalizeStatus(candidate.status);
  const allowed = getAllowedTransitions(status);
  const hasActiveAssignment = status === 'Active Assignment';
  // Placement takes over the displayed status, so show the recruiting stage
  // the candidate reached on this order alongside it.
  const recruitingStage = getRecruitingStage(candidate);
  const history = (candidate.history || []).slice().reverse();

  return (
    <div className="p-4 max-w-3xl mx-auto">
      <button onClick={() => navigate('/candidates')} className="text-blue-600 hover:underline text-sm mb-4 inline-block">&larr; Back to Pipeline</button>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now.
        </p>
      )}

      <div className="bg-white border rounded-xl p-6 space-y-5">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-semibold">{candidate.name}</h1>
            <p className="text-sm text-gray-600">{candidate.email} {candidate.phone ? `| ${candidate.phone}` : ''}</p>
          </div>
          <span className="inline-flex gap-2">
            {recruitingStage && recruitingStage !== status && (
              <span className={`px-3 py-1 rounded-full text-sm font-medium ${STATUS_COLORS[recruitingStage] || 'bg-gray-100'}`}>{recruitingStage}</span>
            )}
            <span className={`px-3 py-1 rounded-full text-sm font-medium ${STATUS_COLORS[status] || 'bg-gray-100'}`}>{status}</span>
            {isEmployee(candidate.demoCandidateId || candidate.id) && (
              <span className="px-3 py-1 rounded-full text-sm font-medium bg-emerald-100 text-emerald-800">Employee</span>
            )}
          </span>
        </div>

        {candidate.jobTitle && (
          <div className="text-sm text-gray-600">
            <span className="font-medium">Job:</span> {candidate.jobTitle} ({candidate.clientName || 'N/A'})
          </div>
        )}

        {onboardingProgress && (
          <div className="text-sm text-gray-600">
            <span className="font-medium">Onboarding:</span> {onboardingProgress.done} of {onboardingProgress.total} complete
          </div>
        )}

        {hasActiveAssignment && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
            Active assignment · review work dates before closing.
          </div>
        )}

        {status === 'Rejected' && candidate.rejectedReason && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
            <strong>Rejection reason:</strong> {candidate.rejectedReason}
          </div>
        )}

        <ApplicationActions key={candidate.id} row={candidate} refresh={load} />

        {allowed.length === 0 && !['Scheduled','No-show'].includes(status) && !hasActiveAssignment && (
          <p className="text-sm text-gray-400 italic">No pipeline actions available for this status.</p>
        )}

        <div>
          <h3 className="text-sm font-medium text-gray-700 mb-2">Status History</h3>
          {history.length === 0 ? (
            <p className="text-sm text-gray-400">No status changes recorded yet.</p>
          ) : (
            <div className="border rounded-lg divide-y">
              {history.map((h, i) => (
                <div key={i} className="px-4 py-3 text-sm flex items-start gap-3">
                  <div className="flex-shrink-0 w-2 h-2 rounded-full bg-blue-500 mt-1.5"></div>
                  <div className="flex-1">
                    <div>
                      <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[h.from] || 'bg-gray-100'}`}>{h.from}</span>
                      <span className="mx-1.5 text-gray-400">&rarr;</span>
                      <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[h.to] || 'bg-gray-100'}`}>{h.to}</span>
                    </div>
                    {h.interviewAt && <p>Interview · {new Date(h.interviewAt).toLocaleString()} · Follow up {new Date(h.followUpAt).toLocaleString()}</p>}
                    {h.replaces && <p>Replacement for absence #{h.replaces}</p>}
                    {h.endDate && <p>Last work date · {h.endDate} · {h.zone}</p>}
                    {h.previousDecision && <p>Previous client decision · {h.previousDecision}</p>}
                    {h.note && <p className="text-gray-600 mt-1 text-xs">Note: {h.note}</p>}
                    <p className="text-gray-400 text-xs mt-0.5">{new Date(h.at).toLocaleString()} by {h.by}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
