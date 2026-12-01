/**
 * @desc Dashboard for directors to monitor department performance
 * @author Replit Assistant
 * @since 2025-05-12
 *
 * Batch 5: every number on this page is derived from live data. The
 * original rendered invented metrics (85 staff, 92% utilization, $4.2M
 * revenue, 4.8/5 satisfaction) and random "Department Goals" bars, and
 * the activity feed was a stub. The cards now show real
 * counts/totals from the shared pipeline (assignments, jobs, invoices,
 * applications); the stage breakdown counts real applications; the
 * activity feed reuses the notifications derivation (real Applied
 * applications + recent client decisions). No activity → honest empty
 * state. Demo-store fallback + amber note when the shared pipeline is
 * unreachable; RLS denial → AccessDenied.
 */
import React, { useState, useEffect } from 'react';
import { format } from 'date-fns';
import {
  fetchApplications, fetchRecentClientDecisions,
  fetchSettledOrLocal, reconcileAssignments,
  reconcileJobs, reconcileInvoices, isRlsDenied,
} from '@/lib/pipeline';
import { deriveNotifications, deriveFromDemoRows } from '@/pages/NotificationCenter.jsx';
import {
  getCandidates, getAssignments, getJobs, getInvoices, normalizeStatus,
  getRecruitingStage,
} from '@/utils/storage';
import { formatMoney } from '@/utils/money';
import { AccessDenied, Loader } from '@/components/ui';

const STAGES = ['Applied', 'Reviewed', 'Submitted', 'Interview', 'Hired', 'Rejected'];

// Pure derivation, exported for unit tests: real rows in, real numbers out.
export function deriveDirectorMetrics({ assignments, jobs, invoices, applications }) {
  return {
    activeAssignments: (assignments || []).filter((a) => a.status === 'Active').length,
    openOrders: (jobs || []).filter((j) => j.status === 'Open').length,
    openAR: (invoices || [])
      .filter((i) => i.status !== 'Paid' && i.status !== 'Void' && (i.balanceDue ?? 0) > 0)
      .reduce((s, i) => s + (i.balanceDue ?? 0), 0),
    newApplicants: (applications || [])
      .filter((a) => normalizeStatus(a.status) === 'Applied').length,
  };
}

export function deriveStageCounts(applications) {
  const counts = new Map(STAGES.map((s) => [s, 0]));
  for (const a of applications || []) {
    // Count by recruiting stage, not raw status: a placed candidate's
    // status is 'Active Assignment', but the pipeline stage they reached
    // on that order (Hired, Reviewed, ...) is what the stage breakdown
    // is about. Rows with no recruiting stage (e.g. Assignment Ended
    // with no history) count in no bucket.
    const s = getRecruitingStage(a) || normalizeStatus(a.status);
    if (counts.has(s)) counts.set(s, counts.get(s) + 1);
  }
  return STAGES.map((stage) => ({ stage, count: counts.get(stage) }));
}

export default function DirectorDashboard() {
  const [metrics, setMetrics] = useState(null);
  const [stageCounts, setStageCounts] = useState([]);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [usingFallback, setUsingFallback] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const applyLive = (assignments, jobs, invoices, apps, decisions) => {
        if (!mounted) return;
        setMetrics(deriveDirectorMetrics({ assignments, jobs, invoices, applications: apps }));
        setStageCounts(deriveStageCounts(apps));
        setActivity(deriveNotifications(apps, decisions).slice(0, 8));
        setLoading(false);
      };
      const applyFallback = () => {
        if (!mounted) return;
        setUsingFallback(true);
        const apps = deriveFromDemoRows(getCandidates());
        setMetrics(deriveDirectorMetrics({
          assignments: getAssignments(),
          jobs: getJobs(),
          invoices: getInvoices(),
          applications: getCandidates(),
        }));
        setStageCounts(deriveStageCounts(getCandidates()));
        setActivity(apps.slice(0, 8));
        setLoading(false);
      };
      try {
        const [apps, decisions] = await Promise.all([
          fetchApplications(),
          fetchRecentClientDecisions(30).catch(() => []),
        ]);
        const [assignments, jobs, invoices] = await Promise.all([
          fetchSettledOrLocal(reconcileAssignments, getAssignments),
          fetchSettledOrLocal(reconcileJobs, getJobs),
          fetchSettledOrLocal(reconcileInvoices, getInvoices),
        ]);
        if (assignments.usingFallback || jobs.usingFallback || invoices.usingFallback) {
          setUsingFallback(true);
        }
        applyLive(assignments.rows, jobs.rows, invoices.rows, apps, decisions);
      } catch (err) {
        if (isRlsDenied(err)) {
          if (mounted) { setDenied(true); setLoading(false); }
          return;
        }
        applyFallback();
      }
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <div className="p-4"><Loader label="Loading director dashboard…" /></div>;
  if (denied) return <AccessDenied />;

  const maxStage = Math.max(1, ...stageCounts.map((s) => s.count));

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">Director Dashboard</h1>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Active Assignments</h3>
          <p className="text-2xl font-bold">{metrics?.activeAssignments ?? 0}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Open Orders</h3>
          <p className="text-2xl font-bold">{metrics?.openOrders ?? 0}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Open AR</h3>
          <p className="text-2xl font-bold">{formatMoney(metrics?.openAR ?? 0)}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">New Applicants</h3>
          <p className="text-2xl font-bold">{metrics?.newApplicants ?? 0}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">Pipeline by Stage</h2>
          <div className="space-y-4">
            {stageCounts.map(({ stage, count }) => (
              <div key={stage} className="border-b pb-2">
                <div className="flex justify-between mb-1">
                  <span>{stage}</span>
                  <span className="font-semibold">{count}</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2">
                  <div
                    className="bg-green-600 h-2 rounded-full"
                    style={{ width: `${(count / maxStage) * 100}%` }}
                  ></div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-6">
          <h2 className="text-lg font-semibold mb-4">Recent Activity</h2>
          {activity.length === 0 ? (
            <p className="text-gray-500 text-sm">No recent activity — new applications and client decisions will show up here.</p>
          ) : (
            <ul className="space-y-3">
              {activity.map((n) => (
                <li key={n.id} className="text-sm border-b pb-2">
                  <p className="text-gray-800">{n.message}</p>
                  {n.note && <p className="text-gray-500 text-xs">{n.note}</p>}
                  <p className="text-gray-400 text-xs">
                    {n.timestamp ? format(new Date(n.timestamp), 'MMM d, yyyy h:mm a') : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
