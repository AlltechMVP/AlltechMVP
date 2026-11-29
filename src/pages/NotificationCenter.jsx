import React, { useState, useEffect } from 'react';
import { format } from 'date-fns';
import { fetchApplications, fetchRecentClientDecisions, isRlsDenied } from '@/lib/pipeline';
import { getCandidates, getJobById, normalizeStatus, resolveDemoJobId } from '@/utils/storage';
import { AccessDenied, Loader } from '@/components/ui';

// Notifications are derived from live pipeline activity — nothing here is
// seeded. Two real sources, the same ones the recruiter dashboard uses:
//  - applications still in Applied status (someone applied or was submitted
//    and nobody has started screening them yet)
//  - client decisions from the last 30 days (Approved / Rejected)
// Read/unread is the only thing stored locally, as a list of notification
// ids under 'alltech_read_notifications'. If there is no activity, the
// page says so instead of inventing people, errors, or dates.

const READ_KEY = 'alltech_read_notifications';

function readIds() {
  try {
    return new Set(JSON.parse(localStorage.getItem(READ_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function deriveFromApplications(apps) {
  const out = [];
  for (const a of apps) {
    if (normalizeStatus(a.status) === 'Applied') {
      out.push({
        id: `app-${a.id}`,
        type: 'application',
        message: `${a.name} applied for ${a.jobTitle || 'a job'}.`,
        timestamp: a.submittedAt || a.lastActionAt || a.createdAt || null,
      });
    }
  }
  return out;
}

function deriveDecisions(decisions) {
  return (decisions || []).map((d) => ({
    id: `dec-${d.applicationId}`,
    type: 'decision',
    decision: d.decision,
    message: `Client ${d.decision === 'Approved' ? 'approved' : 'rejected'} ${d.candidateName} for ${d.jobTitle || 'a job'}.`,
    note: d.note || '',
    timestamp: d.decidedAt || null,
  }));
}

export function deriveFromDemoRows(rows) {
  const out = [];
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  for (const c of rows) {
    const job = c.submittedJobId ? getJobById(resolveDemoJobId(c.submittedJobId)) : null;
    const jobTitle = job?.title || 'a job';
    if (normalizeStatus(c.status) === 'Applied') {
      out.push({
        id: `app-${c.id}`,
        type: 'application',
        message: `${c.name} applied for ${jobTitle}.`,
        timestamp: c.submittedAt || c.lastActionAt || c.createdAt || null,
      });
    }
    if (c.clientDecision && c.clientDecidedAt && new Date(c.clientDecidedAt) >= cutoff) {
      out.push({
        id: `dec-${c.id}`,
        type: 'decision',
        decision: c.clientDecision,
        message: `Client ${c.clientDecision === 'Approved' ? 'approved' : 'rejected'} ${c.name} for ${jobTitle}.`,
        note: c.clientDecisionNote || '',
        timestamp: c.clientDecidedAt || null,
      });
    }
  }
  return out;
}

export function deriveNotifications(apps, decisions) {
  const seen = new Set();
  const all = [...deriveFromApplications(apps), ...deriveDecisions(decisions)]
    .filter((n) => {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    })
    .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  return all;
}

export default function NotificationCenter() {
  const [notifications, setNotifications] = useState([]);
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [usingFallback, setUsingFallback] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const read = readIds();
      const apply = (list) => {
        if (!mounted) return;
        setNotifications(list.map((n) => ({ ...n, read: read.has(n.id) })));
        setLoading(false);
      };
      try {
        const [apps, decisions] = await Promise.all([
          fetchApplications(),
          fetchRecentClientDecisions(30).catch(() => []),
        ]);
        apply(deriveNotifications(apps, decisions));
      } catch (err) {
        if (isRlsDenied(err)) {
          if (mounted) { setDenied(true); setLoading(false); }
          return;
        }
        // Shared pipeline unreachable: derive from the local demo store
        // and say so, the same way the pipeline pages do.
        if (mounted) setUsingFallback(true);
        apply(deriveFromDemoRows(getCandidates()));
      }
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const markAsRead = (id) => {
    const updated = notifications.map((note) =>
      note.id === id ? { ...note, read: true } : note
    );
    setNotifications(updated);
    const read = readIds();
    read.add(id);
    localStorage.setItem(READ_KEY, JSON.stringify([...read]));
  };

  const getTypeIcon = (n) => {
    if (n.type === 'decision') return n.decision === 'Approved' ? '✅' : '❌';
    return '📝';
  };

  const getTypeBorder = (n) => {
    if (n.type === 'decision') return n.decision === 'Approved' ? 'border-l-green-500' : 'border-l-red-500';
    return 'border-l-blue-500';
  };

  const filterNotifications = () => {
    if (activeFilter === 'all') return notifications;
    if (activeFilter === 'unread') return notifications.filter((n) => !n.read);
    return notifications.filter((n) => n.type === activeFilter);
  };

  const FilterButton = ({ type, label }) => (
    <button
      className={`px-3 py-1 rounded ${
        activeFilter === type
          ? 'bg-blue-500 text-white'
          : 'bg-gray-100 hover:bg-gray-200'
      }`}
      onClick={() => setActiveFilter(type)}
    >
      {label}
    </button>
  );

  if (loading) return <div className="p-4"><Loader label="Loading notifications" /></div>;
  if (denied) return <AccessDenied />;

  return (
    <div className="max-w-4xl mx-auto p-6">
      <h1 className="text-2xl font-bold mb-6">Notifications</h1>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now.
        </p>
      )}

      <div className="flex gap-2 mb-6">
        <FilterButton type="all" label="All" />
        <FilterButton type="unread" label="Unread" />
        <FilterButton type="application" label="New applicants" />
        <FilterButton type="decision" label="Client decisions" />
      </div>

      <div className="overflow-y-auto max-h-[75vh] space-y-3">
        {filterNotifications().length === 0 ? (
          <p className="text-center text-gray-400 py-8">No notifications yet — new applications and client decisions will show up here.</p>
        ) : (
          filterNotifications().map((notification) => (
            <div
              key={notification.id}
              className={`bg-white shadow p-4 rounded border-l-4 ${getTypeBorder(notification)} relative ${
                notification.read ? 'opacity-75' : ''
              }`}
            >
              <div className="flex items-start gap-3">
                <span className="text-xl" role="img" aria-label={notification.type}>
                  {getTypeIcon(notification)}
                </span>
                <div className="flex-1">
                  <p className="font-medium">{notification.message}</p>
                  {notification.note && (
                    <p className="text-sm text-gray-600">{notification.note}</p>
                  )}
                  <p className="text-sm text-gray-500">
                    {notification.timestamp
                      ? format(new Date(notification.timestamp), 'MMM d, yyyy h:mm a')
                      : ''}
                  </p>
                </div>
                {!notification.read && (
                  <button
                    onClick={() => markAsRead(notification.id)}
                    className="text-sm bg-blue-50 text-blue-600 px-2 py-1 rounded hover:bg-blue-100"
                  >
                    Mark as read
                  </button>
                )}
                {notification.read && (
                  <span className="text-sm text-gray-400">Read</span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
