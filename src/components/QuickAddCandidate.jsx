import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getCandidates } from '@/utils/storage';
import { contactWarnings } from '@/lib/candidateIntake';
import { recruiterIntake } from '@/lib/recruiterIntake';
import { useAuth } from '@/context/AuthContext.jsx';
import { useToasts } from '@/components/ui/ToastProvider.jsx';

const inputCls = 'w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';

// Quick Add Candidate: minimal required fields, live duplicate flag by
// email. Creates a candidate RECORD only — login access is provisioned
// separately by an admin, never by Quick Add. When launched inside an
// order (jobId given), the order stays selected and the new candidate is
// submitted to it immediately, so they can be worked without re-entering.
export function QuickAddCandidateForm({ jobId, jobTitle, onCancel, onCreated }) {
  const navigate = useNavigate();
  const { addToast } = useToasts();
  const { session } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', phone: '' });
  const [error, setError] = useState('');

  const [review, setReview] = useState(null);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef(null);
  const lock = useRef(false);
  const matches = useMemo(() => contactWarnings(getCandidates(), form), [form]);
  const update = (field, value) => {
    request.current = null;
    setReview(null);
    setVerified(false);
    setError('');
    setForm(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = async e => {
    e.preventDefault();
    if (lock.current || (review && !verified)) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      request.current ||= crypto.randomUUID();
      const saved = await recruiterIntake(form, {
        jobId, actor: session?.user?.email || 'recruiter',
        requestId: request.current, confirmedId: review?.id,
      });
      if (saved.review) {
        setReview(saved.review);
        return;
      }
      const { candidate, alreadyExists, alreadySubmitted } = saved;
      const message = alreadySubmitted ? 'Already on this order. Existing stage preserved.'
        : jobId ? candidate.name + ' added to the order as Applied.'
        : alreadyExists ? 'Existing profile selected.' : candidate.name + ' added to the talent pool.';
      addToast({ message, type: 'success' });
      if (onCreated) onCreated(candidate, { submitted: Boolean(jobId), alreadyExists, alreadySubmitted });
      else navigate('/candidates/' + candidate.id);
    } catch (err) {
      setReview(null);
      setVerified(false);
      setError(err?.intakeMessage || 'Save unconfirmed. Check the shared record and retry.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-4">
      {jobId && (
        <p className="text-sm text-gray-600 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
          Adding to order: <span className="font-medium text-gray-900">{jobTitle || jobId}</span> — the candidate will be submitted to this order right away.
        </p>
      )}

      <div>
        <label className={labelCls}>Full name *</label>
        <input disabled={busy}
          type="text"
          value={form.name}
          onChange={(e) => update('name', e.target.value)}
          className={inputCls}
          placeholder="e.g. Jordan Lee"
          autoFocus
        />
      </div>

      <div>
        <label className={labelCls}>Email *</label>
        <input disabled={busy}
          type="email"
          value={form.email}
          onChange={(e) => update('email', e.target.value)}
          className={inputCls}
          placeholder="jordan.lee@example.com"
        />
      </div>

      {matches.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium">Possible matches on this device</p>
          {matches.slice(0, 4).map(row => (
            <p key={row.id}>{row.reason} match · <Link className="text-blue-700 underline"
              to={'/candidates/' + row.id}>{row.name}</Link></p>
          ))}
          <p>A shared phone number alone won’t combine profiles.</p>
        </div>
      )}

      <div>
        <label className={labelCls}>Phone (optional)</label>
        <input disabled={busy}
          type="tel"
          value={form.phone}
          onChange={(e) => update('phone', e.target.value)}
          className={inputCls}
          placeholder="555-0100"
        />
      </div>

      <p className="text-xs text-gray-500">
        Quick Add creates a candidate record only. Login access is provisioned separately by an admin.
      </p>

      {review && <div role="status" className="rounded-lg bg-amber-50 p-3 text-sm">
        <strong>Confirm the shared profile</strong>
        <p>{review.name} · {review.email} · {review.phone || 'No phone on file'}</p>
        <label className="mt-2 flex items-center gap-2">
          <input type="checkbox" checked={verified} disabled={busy} onChange={e => setVerified(e.target.checked)} />
          This is the right person. Keep the existing contact details.
        </label>
      </div>}
      {error && <p role="alert" className="text-red-600 text-sm">{error}</p>}

      <div className="flex items-center gap-3 pt-2">
        <button disabled={busy || Boolean(review && !verified)} type="submit" className="bg-blue-600 text-white px-5 py-2 rounded-lg text-sm font-medium hover:bg-blue-700">
          {busy ? 'Checking…' : review ? (jobId ? 'Use profile and add to order' : 'Use existing profile') : jobId ? 'Add to order' : 'Add candidate'}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="border px-5 py-2 rounded-lg text-sm font-medium hover:bg-gray-50">
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

// Modal wrapper used from the nav, the talent search, and inside an order.
export default function QuickAddCandidate({ open, onClose, jobId, jobTitle, onCreated }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-y-auto" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-lg w-full max-w-lg mt-10 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">Quick Add Candidate</h2>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-800 text-xl leading-none" aria-label="Close">×</button>
        </div>
        <QuickAddCandidateForm
          jobId={jobId}
          jobTitle={jobTitle}
          onCancel={onClose}
          onCreated={(candidate, meta) => {
            onClose();
            if (onCreated) onCreated(candidate, meta);
          }}
        />
      </div>
    </div>
  );
}
