import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '@/context/AuthContext.jsx';
import { supabase } from '@/lib/supabase';
import { useCapabilities } from '@/lib/capabilities';
import DataTable from '@/components/table/DataTable.jsx';
import { Empty, AccessDenied } from '@/components/ui';
import { useToasts } from '@/components/ui/ToastProvider.jsx';

const CLIENT_STATUS_COLORS = {
  'Not Submitted': 'bg-gray-100 text-gray-800',
  'Submitted': 'bg-blue-100 text-blue-800',
  'Approved': 'bg-green-100 text-green-800',
  'Rejected': 'bg-red-100 text-red-800',
};

// A presentation role is not a real supervisor. Never load the local
// company-wide demo cache as a substitute for an authorized response.
export default function ClientTimecards() {
  const { profile, role } = useAuth();
  const { loading, hasCapability } = useCapabilities();
  if (loading) return <p>Checking access…</p>;
  if (role !== 'client' || profile?.role !== 'client' || !profile.is_client_approver ||
      profile.client_id == null || !hasCapability('timesheets.approve_client')) {
    return <AccessDenied />;
  }
  return <ApprovalQueue key={JSON.stringify([profile.id, profile.tenant_id, profile.client_id])} />;
}

function ApprovalQueue() {
  const { addToast } = useToasts();
  const [timesheets, setTimesheets] = useState([]);
  const [filter, setFilter] = useState('Pending');
  const [rejectModal, setRejectModal] = useState(null);
  const [rejectNote, setRejectNote] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const alive = useRef(false);

  useEffect(() => {
    let active = true;
    alive.current = true;
    setLoading(true);
    setError('');
    setTimesheets([]);
    (async () => {
      try {
        const { data, error } = await supabase.rpc('client_time_queue');
        if (error || !Array.isArray(data)) throw new Error();
        if (active) setTimesheets(data);
      } catch {
        if (active) setError('Unable to verify assigned timecards. Please retry.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; alive.current = false; };
  }, [revision]);

  const rows = useMemo(() => {
    let items = [...timesheets];

    if (filter === 'Pending') {
      items = items.filter(r => r.clientStatus === 'Submitted');
    } else if (filter === 'Approved') {
      items = items.filter(r => r.clientStatus === 'Approved');
    } else if (filter === 'Rejected') {
      items = items.filter(r => r.clientStatus === 'Rejected');
    }

    return items.sort((a, b) => (b._sortDate || '').localeCompare(a._sortDate || ''));
  }, [timesheets, filter]);

  async function decide(row, decision, note = '') {
    if (!row || lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('decide_client_time', {
        sheet: row.id, seen: row.version, decision, note,
      });
      if (error || data !== row.id) throw new Error();
      if (alive.current) addToast({ type: 'success', message: 'Timecard ' + decision.toLowerCase() + '.' });
    } catch {
      if (alive.current) addToast({ type: 'error',
        message: 'Decision unconfirmed. Check the refreshed timecard and your access before retrying.' });
    } finally {
      if (alive.current) {
        setRejectModal(null);
        setRejectNote('');
        setSaving(false);
        setLoading(true);
        refresh(n => n + 1);
      }
      lock.current = false;
    }
  }

  function handleRejectConfirm() {
    if (!rejectNote.trim()) {
      addToast({ type: 'error', message: 'Please provide a rejection reason.' });
      return;
    }
    decide(rejectModal, 'Rejected', rejectNote.trim());
  }

  const columns = [
    { key: 'candidateName', header: 'Candidate', render: (v) => <span className="font-medium">{v}</span> },
    { key: 'jobTitle', header: 'Job' },
    { key: 'weekEnding', header: 'Week Ending' },
    { key: 'totalHours', header: 'Total Hours', render: (v) => <span className="font-medium">{v}h</span> },
    { key: 'clientStatus', header: 'Status', render: (v) => (
      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${CLIENT_STATUS_COLORS[v] || 'bg-gray-100 text-gray-800'}`}>{v}</span>
    )},
    { key: 'id', header: 'Actions', render: (_, row) => {
      if (row.clientStatus !== 'Submitted') {
        if (row.clientStatus === 'Approved') {
          return <span className="text-xs text-green-600 italic">Approved {row.clientDecidedAt ? new Date(row.clientDecidedAt).toLocaleDateString() : ''}</span>;
        }
        if (row.clientStatus === 'Rejected') {
          return (
            <span className="text-xs text-red-600 italic" title={row.clientDecisionNote || ''}>
              Rejected {row.clientDecisionNote ? `- ${row.clientDecisionNote.slice(0, 30)}${row.clientDecisionNote.length > 30 ? '...' : ''}` : ''}
            </span>
          );
        }
        return <span className="text-xs text-gray-400">Not submitted</span>;
      }
      return (
        <div className="flex gap-2">
          <button
            disabled={saving} onClick={() => decide(row, 'Approved')}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1 rounded text-xs font-medium"
          >
            Approve
          </button>
          <button
            disabled={saving} onClick={() => { setRejectModal(row); setRejectNote(''); }}
            className="bg-red-600 hover:bg-red-700 text-white px-3 py-1 rounded text-xs font-medium"
          >
            Reject
          </button>
        </div>
      );
    }},
  ];

  if (loading) return <p role="status">Loading assigned timecards…</p>;
  if (error) return <div className="p-4"><p role="alert">{error}</p>
    <button onClick={() => refresh(n => n + 1)}>Retry</button></div>;

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <h1 className="text-xl font-semibold mb-4">Timecard Approvals</h1>
      <div className="flex items-center gap-3 mb-4">
        <label className="text-sm text-gray-600">Show:</label>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="border rounded px-3 py-1.5 text-sm"
        >
          {['All', 'Pending', 'Approved', 'Rejected'].map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <span className="text-xs text-gray-400">{rows.length} timecard(s)</span>
      </div>

      {rows.length === 0 ? (
        <Empty title="No matching timecards" hint="Only timecards assigned to you appear here." />
      ) : (
        <DataTable columns={columns} rows={rows} pageSize={10} />
      )}

      {rejectModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md">
            <h3 className="text-lg font-semibold mb-3">Reject Timecard</h3>
            <p className="text-sm text-gray-600 mb-3">Please provide a reason for rejection:</p>
            <textarea
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              className="w-full border rounded px-3 py-2 text-sm h-24 resize-none"
              placeholder="Enter rejection reason..."
              autoFocus
            />
            <div className="flex justify-end gap-2 mt-4">
              <button
                disabled={saving} onClick={() => { setRejectModal(null); setRejectNote(''); }}
                className="px-4 py-2 text-sm border rounded hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                disabled={saving} onClick={handleRejectConfirm}
                className="px-4 py-2 text-sm bg-red-600 text-white rounded hover:bg-red-700 font-medium"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
