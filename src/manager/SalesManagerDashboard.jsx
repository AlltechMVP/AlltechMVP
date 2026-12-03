/**
 * @desc Dashboard for sales managers to track team performance
 * @author Replit Assistant
 * @since 2025-05-12
 *
 * Batch 5: every number on this page is derived from live data. The
 * original rendered invented figures ($500K target, $420K achieved,
 * $1.2M pipeline, 45 meetings, 12 proposals) and a "Team Performance"
 * section with three people who do not exist and random $K/percent bars.
 * The CRM holds no deal values, so there is no real target, achieved, or
 * pipeline value to show — those cards are gone. The cards now show real
 * CRM counts (open orders, active clients, prospects, activities logged)
 * and the team section lists the real accounts holding a sales role, each
 * with their real logged-activity count. No team members → honest empty
 * state. Demo-store fallback + amber note when the shared pipeline is
 * unreachable; RLS denial → AccessDenied.
 */
import React, { useState, useEffect } from 'react';
import {
  fetchSalesTeam,
  fetchSettledOrLocal, reconcileJobs, reconcileClients, reconcileActivities,
  isRlsDenied,
} from '@/lib/pipeline';
import { getJobs, getClients, getActivities } from '@/utils/storage';
import { AccessDenied, Loader } from '@/components/ui';

// Pure derivation, exported for unit tests: real rows in, real numbers out.
export function deriveSalesMetrics({ jobs, clients, activities, team }) {
  const teamEmails = new Set((team || []).map((m) => (m.email || '').trim().toLowerCase()));
  return {
    openOrders: (jobs || []).filter((j) => j.status === 'Open').length,
    activeClients: (clients || []).filter((c) => c.status === 'Active').length,
    prospects: (clients || []).filter((c) => c.status === 'Prospect').length,
    // Scoped to the sales team so the card always agrees with the roster
    // below: an activity logged by someone outside the team (e.g. an admin)
    // is real CRM activity, but it is not sales-team activity, and counting
    // it here made the card read 2 while the roster summed to 0.
    activitiesLogged: (activities || []).filter((a) => teamEmails.has((a.createdBy || '').trim().toLowerCase())).length,
  };
}

export function deriveTeamRows(team, activities) {
  return (team || []).map((m) => ({
    email: m.email || '',
    role: m.role === 'sales-manager' ? 'Sales Manager' : 'Sales Rep',
    activities: (activities || []).filter((a) => (a.createdBy || '') === (m.email || '')).length,
  }));
}

export default function SalesManagerDashboard() {
  const [metrics, setMetrics] = useState(null);
  const [team, setTeam] = useState([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [usingFallback, setUsingFallback] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const applyLive = (jobs, clients, activities, salesTeam) => {
        if (!mounted) return;
        setMetrics(deriveSalesMetrics({ jobs, clients, activities, team: salesTeam }));
        setTeam(deriveTeamRows(salesTeam, activities));
        setLoading(false);
      };
      const applyFallback = () => {
        if (!mounted) return;
        setUsingFallback(true);
        setMetrics(deriveSalesMetrics({
          jobs: getJobs(),
          clients: getClients(),
          activities: getActivities(),
          // No demo mirror for profiles, so the team is unknown in fallback
          // and the card is the sum of the (empty) roster — 0, consistent
          // with the roster's empty state instead of the all-staff count.
          team: [],
        }));
        // Profiles have no demo-store mirror, so the roster cannot fall
        // back locally — it shows its empty state instead of invented rows.
        setTeam([]);
        setLoading(false);
      };
      try {
        const [jobs, clients, activities, salesTeam] = await Promise.all([
          fetchSettledOrLocal(reconcileJobs, getJobs),
          fetchSettledOrLocal(reconcileClients, getClients),
          fetchSettledOrLocal(reconcileActivities, getActivities),
          fetchSalesTeam(),
        ]);
        if (jobs.usingFallback || clients.usingFallback || activities.usingFallback) {
          setUsingFallback(true);
        }
        applyLive(jobs.rows, clients.rows, activities.rows, salesTeam);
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

  if (loading) return <div className="p-4"><Loader label="Loading sales dashboard…" /></div>;
  if (denied) return <AccessDenied />;

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">Sales Manager Dashboard</h1>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now.
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Open Orders</h3>
          <p className="text-2xl font-bold">{metrics?.openOrders ?? 0}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Active Clients</h3>
          <p className="text-2xl font-bold">{metrics?.activeClients ?? 0}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Prospects</h3>
          <p className="text-2xl font-bold">{metrics?.prospects ?? 0}</p>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-gray-500 text-sm">Activities Logged</h3>
          <p className="text-2xl font-bold">{metrics?.activitiesLogged ?? 0}</p>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-6">
        <h2 className="text-lg font-semibold mb-4">Sales Team</h2>
        {team.length === 0 ? (
          <p className="text-gray-500 text-sm">No sales team members found — accounts holding a sales role will show up here.</p>
        ) : (
          <div className="space-y-4">
            {team.map((m) => (
              <div key={m.email} className="border-b pb-2">
                <div className="flex justify-between mb-1">
                  <span>{m.email}</span>
                  <span className="font-semibold">{m.role}</span>
                </div>
                <p className="text-sm text-gray-500">
                  {m.activities} {m.activities === 1 ? 'activity' : 'activities'} logged
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
