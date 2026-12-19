import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  getAssignments, getTimesheets, setTimesheets,
  getTimesheetById, getAssignmentById, getCandidateById, getJobById,
  uid, now, runTimesheetCompliance, applyTimesheetCompliance,
  fridayOfCurrentWeek,
} from '@/utils/storage';
import {canReport,timeIssue} from '@/lib/workDates';
import {fetchAssignments, syncTimesheetToSupabase, reconcileTimesheets } from '@/lib/pipeline';
import { useToasts } from '@/components/ui/ToastProvider.jsx';

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Local-date formatter (YYYY-MM-DD). Using toISOString() here would mix a
// local-midnight date with a UTC output and shift the day for timezones
// ahead of UTC — the same class of bug the seeded-dates fix removed.
function toISODate(d) {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

// The 7 dates of the Mon–Sun week containing `weekEnding`.
// Entries are Mon-first (entries[0] is Monday, entries[6] is Sunday) and
// weekEnding is the Friday of that week by convention — so the dates are
// Monday = weekEnding − 4 through Sunday = weekEnding + 2, NOT the 7 days
// ending on weekEnding (which would be Sat–Fri and put Monday's hours on
// a Saturday date). Resolving the Monday from weekEnding's actual weekday
// keeps the dates right even if a non-Friday ending is picked.
function generateWeekDates(weekEnding) {
  if (!weekEnding) return [];
  const end = new Date(weekEnding + 'T00:00:00');
  const monday = new Date(end);
  monday.setDate(end.getDate() - ((end.getDay() + 6) % 7));
  const dates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    dates.push(toISODate(d));
  }
  return dates;
}

export default function TimesheetForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToasts();
  const isEdit = Boolean(id);

  const [assignments, setAssignmentsList] = useState([]);
  const [assignmentId, setAssignmentId] = useState('');
  // New timesheets default to the current week's Friday ending (the same
  // helper the candidate time-entry form uses) instead of a blank field.
  // Edit mode keeps the blank initial value — the mount effect fills it
  // from the stored record.
  const [weekEnding, setWeekEnding] = useState(() => (isEdit ? '' : fridayOfCurrentWeek()));
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('Draft');
  const [approverNote, setApproverNote] = useState('');
  const [payrollStatus, setPayrollStatus] = useState('Not Ready');
  const [liveExceptions, setLiveExceptions] = useState([]);

  useEffect(() => {
    (async () => {
      const allAssign = getAssignments().filter(canReport);
      setAssignmentsList(allAssign);

      if (isEdit) {
        // Resolve the demo row: by demo id, then by its Supabase id; if
        // neither exists locally, reconcile (which creates the demo twin)
        // and look again.
        let existing = getTimesheetById(id)
          || getTimesheets().find((t) => String(t.supabaseTimesheetId) === String(id));
        if (!existing) {
          try {
            await reconcileTimesheets();
            existing = getTimesheetById(id)
              || getTimesheets().find((t) => String(t.supabaseTimesheetId) === String(id));
          } catch {
            existing = null;
          }
        }
        if (!existing) {
          addToast({ type: 'error', message: 'Timesheet not found.' });
          navigate('/timekeeping');
          return;
        }
        setAssignmentId(existing.assignmentId);
        setWeekEnding(existing.weekEnding);
        setEntries(existing.entries || []);
        setStatus(existing.status);
        setApproverNote(existing.approverNote || '');
        setPayrollStatus(existing.payrollStatus || 'Not Ready');
        setClientApproval(existing.clientApprovalStatus || 'Not Submitted');
        const { exceptions } = runTimesheetCompliance(existing);
        setLiveExceptions(exceptions);

        if (existing.assignmentId && !allAssign.find(a => a.id === existing.assignmentId)) {
          const linkedAssignment = getAssignmentById(existing.assignmentId);
          if (linkedAssignment) setAssignmentsList(prev => [...prev, linkedAssignment]);
        }
      }
    })();
  }, [id, isEdit]);

  useEffect(() => {
    if (!isEdit && weekEnding) {
      const dates = generateWeekDates(weekEnding);
      setEntries(dates.map(d => ({ date: d, hours: 0 })));
    }
  }, [weekEnding, isEdit]);

  useEffect(() => {
    if (entries.length > 0) {
      const { exceptions } = runTimesheetCompliance({ entries, weekEnding, assignmentId, totalHours });
      setLiveExceptions(exceptions);
    }
  }, [entries, weekEnding, assignmentId]);

  const totalHours = useMemo(() => entries.reduce((s, e) => s + (Number(e.hours) || 0), 0), [entries]);

  // Dates derived from weekEnding, not from stored entry dates: seed rows
  // carry no date at all, and rows saved before this fix carry Sat–Fri
  // dates from the old generateWeekDates. Deriving here makes the table
  // right for every stored row without rewriting any data.
  const weekDates = useMemo(() => generateWeekDates(weekEnding), [weekEnding]);

  const [clientApproval, setClientApproval] = useState('Not Submitted');

  // Batch 5 (F11): the compliance effect runs on mount with zero hours
  // and no assignment, so a blank form showed a red "Blocking Issues"
  // box before the user had done anything. The boxes render only once
  // the user has entered something (an assignment picked, or hours > 0);
  // the checks themselves still run, so submit validation is unchanged.
  const hasInput = Boolean(assignmentId) || totalHours > 0;
  // Batch 5 (F12): rejection reason is collected inline, not via the
  // native dialog.
  const [rejecting, setRejecting] = useState(false);
  const [rejectNote, setRejectNote] = useState('');

  const isLocked = status === 'Submitted' || status === 'Approved';
  const isDraft = status === 'Draft';
  const isRejected = status === 'Rejected';

  const blockingExceptions = liveExceptions.filter(e => e.blocking);
  const warningExceptions = liveExceptions.filter(e => !e.blocking);

  const updateHours = (idx, val) => {
    const h = Math.max(0, Math.min(24, Number(val) || 0));
    setEntries(prev => prev.map((e, i) => i === idx ? { ...e, hours: h } : e));
  };

  const saveTimesheet = async (newStatus, noteOverride) => {
    if (!assignmentId || !weekEnding) {
      addToast({ type: 'error', message: 'Assignment and Week Ending are required.' });
      return;
    }

    if (['Submitted','Approved'].includes(newStatus)) {
      try{
        const saved=getAssignmentById(assignmentId);
        const current=(await fetchAssignments()).find(a=>String(a.legacyId)===String(assignmentId) ||
          (saved?.supabaseAssignmentId!=null && String(a.id)===String(saved.supabaseAssignmentId)));
        const issue=timeIssue(current,weekDates,entries.map(e=>e.hours));
        if(issue){addToast({type:'error',message:issue});return;}
      }catch{
        addToast({type:'error',message:'Unable to verify the work period. Save as draft and retry.'});return;
      }
    }
    if (newStatus === 'Submitted' && totalHours === 0) {
      addToast({ type: 'error', message: 'Cannot submit a timesheet with 0 total hours.' });
      return;
    }

    if (newStatus === 'Submitted' && blockingExceptions.length > 0) {
      addToast({ type: 'error', message: 'Cannot submit: resolve blocking exceptions first.' });
      return;
    }

    const all = getTimesheets();
    const timestamp = now();
    const finalNote = noteOverride !== undefined ? noteOverride : approverNote;
    const record = {
      assignmentId,
      weekEnding,
      entries,
      totalHours,
      status: newStatus,
      approverNote: finalNote || null,
      updatedAt: timestamp,
    };

    if (newStatus === 'Approved') {
      record.approvedAt = timestamp;
    }

    let savedRecord;
    if (isEdit) {
      const idx = all.findIndex((t) => t.id === id || String(t.supabaseTimesheetId) === String(id));
      if (idx !== -1) {
        savedRecord = { ...all[idx], ...record };
        applyTimesheetCompliance(savedRecord);
        all[idx] = savedRecord;
      }
    } else {
      savedRecord = { id: uid(), ...record, createdAt: timestamp };
      applyTimesheetCompliance(savedRecord);
      all.push(savedRecord);
    }

    setTimesheets(all);
    if (noteOverride !== undefined) setApproverNote(noteOverride);
    if (savedRecord) {
      // Sync the timesheet row itself to Supabase before navigating, so
      // the list the user lands on re-fetches after the sync has landed
      // (a fire-and-forget sync here loses the race and the new
      // timesheet only appears after a manual reload). The form's
      // displayed status only updates after the sync confirms: a
      // Submitted status locks the form, so updating it first would
      // leave the user unable to retry after a failed save.
      const syncResult = await syncTimesheetToSupabase(savedRecord);
      if (syncResult === 'failed') {
        addToast({ type: 'error', message: 'Timesheet saved locally, but it could not be saved to the shared store. Your entries are still here — try again.' });
        return;
      }
      if (syncResult === 'skipped' && newStatus !== 'Draft') {
        addToast({ type: 'error', message: 'Timesheet saved locally. It will sync to the shared store once the assignment record syncs — your entries are still here.' });
        return;
      }
      // A skipped sync on a Draft save is not a failure: never-submitted
      // Drafts are local-only until submitted (#5), so there is nothing
      // to sync yet — the save below stands as-is.
      setStatus(newStatus);
      setPayrollStatus(savedRecord.payrollStatus || 'Not Ready');
      setLiveExceptions(savedRecord.exceptions || []);
    }

    let msg = `Timesheet ${newStatus === 'Draft' ? 'saved' : newStatus.toLowerCase()}.`;
    if (newStatus === 'Approved' && savedRecord?.payrollStatus === 'Ready') {
      msg += ' Payroll status: Ready.';
    }
    addToast({ type: 'success', message: msg });

    if (!isEdit || newStatus !== status) {
      navigate('/timekeeping');
    }
  };

  const handleApprove = () => saveTimesheet('Approved');
  const handleReject = () => setRejecting(true);
  const confirmReject = () => {
    const note = rejectNote;
    setRejecting(false);
    setRejectNote('');
    saveTimesheet('Rejected', note);
  };
  const handleReopen = () => saveTimesheet('Draft');

  const getAssignmentLabel = (a) => {
    const c = getCandidateById(a.candidateId);
    const j = getJobById(a.jobId);
    return `${c?.name || a.candidateId} - ${j?.title || a.jobId}`;
  };

  const inputCls = 'w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
  const labelCls = 'block text-sm font-medium text-gray-700 mb-1';

  const payrollColors = {
    'Not Ready': 'bg-gray-100 text-gray-800',
    'Ready': 'bg-emerald-100 text-emerald-800',
    'In Payroll': 'bg-indigo-100 text-indigo-800',
    'Paid': 'bg-green-100 text-green-800',
  };

  return (
    <div className="p-4 max-w-3xl mx-auto">
      <h1 className="text-xl font-semibold mb-4">{isEdit ? 'Edit Timesheet' : 'Create Timesheet'}</h1>

      <div className="bg-white border rounded-xl p-6 space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Assignment *</label>
            <select
              value={assignmentId}
              onChange={e => setAssignmentId(e.target.value)}
              className={inputCls}
              disabled={isLocked}
            >
              <option value="">Select an assignment</option>
              {assignments.map(a => (
                <option key={a.id} value={a.id}>{getAssignmentLabel(a)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Week Ending (Friday) *</label>
            <input
              type="date"
              value={weekEnding}
              onChange={e => setWeekEnding(e.target.value)}
              className={inputCls}
              disabled={isLocked || isEdit}
            />
          </div>
        </div>

        {isEdit && (
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600">Status:</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                status === 'Draft' ? 'bg-gray-100 text-gray-800' :
                status === 'Submitted' ? 'bg-blue-100 text-blue-800' :
                status === 'Approved' ? 'bg-green-100 text-green-800' :
                'bg-red-100 text-red-800'
              }`}>{status}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600">Client:</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                clientApproval === 'Approved' ? 'bg-green-100 text-green-800' :
                clientApproval === 'Rejected' ? 'bg-red-100 text-red-800' :
                clientApproval === 'Submitted' ? 'bg-yellow-100 text-yellow-800' :
                'bg-gray-100 text-gray-500'
              }`}>{clientApproval === 'Not Submitted' ? 'N/A' : clientApproval}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-gray-600">Payroll:</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${payrollColors[payrollStatus] || ''}`}>{payrollStatus}</span>
            </div>
          </div>
        )}

        {isEdit && clientApproval === 'Rejected' && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
            Client has rejected this timecard. Internal approval is disabled.
          </div>
        )}

        {isRejected && approverNote && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
            <strong>Rejection note:</strong> {approverNote}
          </div>
        )}

        {hasInput && blockingExceptions.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3">
            <p className="text-sm font-medium text-red-800 mb-1">Blocking Issues</p>
            <ul className="list-disc list-inside text-sm text-red-700 space-y-0.5">
              {blockingExceptions.map((e, i) => <li key={i}>{e.msg}</li>)}
            </ul>
          </div>
        )}

        {hasInput && warningExceptions.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
            <p className="text-xs font-medium text-amber-700 mb-1">Warnings</p>
            <ul className="list-disc list-inside text-xs text-amber-600 space-y-0.5">
              {warningExceptions.map((e, i) => <li key={i}>{e.msg}</li>)}
            </ul>
          </div>
        )}

        {entries.length > 0 && (
          <div>
            <label className={labelCls}>Daily Hours</label>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Day</th>
                    <th className="text-left px-3 py-2 font-medium">Date</th>
                    <th className="text-left px-3 py-2 font-medium">Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry, idx) => (
                    <tr key={weekDates[idx] || entry.date || idx} className={idx % 2 ? 'bg-white' : 'bg-gray-50/40'}>
                      <td className="px-3 py-2">{DAY_LABELS[idx] || ''}</td>
                      <td className="px-3 py-2">{weekDates[idx] || entry.date || ''}</td>
                      <td className="px-3 py-2">
                        {isLocked ? (
                          <span>{entry.hours}</span>
                        ) : (
                          <input
                            type="number"
                            min="0"
                            max="24"
                            step="0.5"
                            value={entry.hours}
                            onChange={e => updateHours(idx, e.target.value)}
                            className="w-20 border rounded px-2 py-1 text-sm"
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t bg-gray-50 font-medium">
                    <td colSpan={2} className="px-3 py-2 text-right">Total:</td>
                    <td className="px-3 py-2">{totalHours} hrs</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}

        <div className="flex items-center gap-3 pt-2 flex-wrap">
          {(isDraft || isRejected) && (
            <>
              <button
                type="button"
                onClick={() => saveTimesheet('Draft')}
                className="border px-5 py-2 rounded-lg text-sm font-medium hover:bg-gray-50"
              >
                Save Draft
              </button>
              <button
                type="button"
                onClick={() => saveTimesheet('Submitted')}
                className="bg-blue-600 text-white px-5 py-2 rounded-lg text-sm font-medium hover:bg-blue-700"
              >
                Submit
              </button>
            </>
          )}

          {status === 'Submitted' && clientApproval !== 'Rejected' && (
            <>
              <button
                type="button"
                onClick={handleApprove}
                className="bg-green-600 text-white px-5 py-2 rounded-lg text-sm font-medium hover:bg-green-700"
              >
                {clientApproval === 'Approved' ? 'Final Approve' : 'Approve'}
              </button>
              <button
                type="button"
                onClick={handleReject}
                className="bg-red-600 text-white px-5 py-2 rounded-lg text-sm font-medium hover:bg-red-700"
              >
                Reject
              </button>
            </>
          )}

          {isRejected && (
            <button
              type="button"
              onClick={handleReopen}
              className="bg-yellow-500 text-white px-5 py-2 rounded-lg text-sm font-medium hover:bg-yellow-600"
            >
              Reopen as Draft
            </button>
          )}

          <button
            type="button"
            onClick={() => navigate('/timekeeping')}
            className="border px-5 py-2 rounded-lg text-sm font-medium hover:bg-gray-50"
          >
            {status === 'Approved' ? 'Back' : 'Cancel'}
          </button>
        </div>

        {rejecting && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-2">
            <label className={labelCls}>Rejection reason</label>
            <textarea
              value={rejectNote}
              onChange={e => setRejectNote(e.target.value)}
              className={inputCls}
              rows={2}
              placeholder="Why is this timesheet being rejected?"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={confirmReject}
                className="bg-red-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-red-700"
              >
                Confirm rejection
              </button>
              <button
                type="button"
                onClick={() => { setRejecting(false); setRejectNote(''); }}
                className="border px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
