import Fulfillment from '@/components/Fulfillment.jsx';
import ApplyForm from '@/components/ApplyForm.jsx';
import React, { useState, useEffect, useMemo } from 'react';
import { coverage } from '@/lib/placement';
import { Link } from 'react-router-dom';
import { getJobs, getCandidates } from '@/utils/storage';
import {
  fetchAssignments, fetchJobs, fetchApplications, fetchAppliedJobIds,
  reconcilePipeline, isRlsDenied,
} from '@/lib/pipeline';
import { useAuth } from '@/context/AuthContext.jsx';
import { useCapabilities } from '@/lib/capabilities';
import DataTable from '@/components/table/DataTable.jsx';
import { Empty, AccessDenied, Loader } from '@/components/ui';

// Applications require a server receipt even when the job list is cached.
export default function JobsList() {
  const [seats,setSeats] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [applications, setApplications] = useState([]);
  // The jobs load async — show a loader on mount instead of flashing
  // "No jobs found" before the first rows arrive.
  const [loading, setLoading] = useState(true);
  const [appliedJobIds, setAppliedJobIds] = useState([]);
  const [applyingJob, setApplyingJob] = useState(null);
  const [receipt,setReceipt]=useState(null);
  const [usingFallback, setUsingFallback] = useState(false);
  // Slice 7: an RLS denial is not an outage — show the denied state and
  // never fall back to the unscoped demo store.
  const [denied, setDenied] = useState(false);
  const { session } = useAuth();
  const { hasCapability } = useCapabilities();

  const userEmail = session?.user?.email || '';
  const userName = session?.user?.user_metadata?.full_name || session?.user?.user_metadata?.name || '';

  const loadSupabaseApplications = async (email) => {
    const apps = await fetchApplications();
    setApplications(apps);
    setUsingFallback(false);
    if (email) {
      const ids = await fetchAppliedJobIds(email);
      setAppliedJobIds(ids.map(String));
    }
  };

  const refreshApplications = async (email) => {
    try {
      await loadSupabaseApplications(email);
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      try {
        // The shared fetch failed: try the reconcile (it re-syncs and
        // re-fetches) before falling back to local demo data.
        await reconcilePipeline();
        await loadSupabaseApplications(email);
      } catch (err2) {
        if (isRlsDenied(err2)) { setDenied(true); return; }
        // Demo fallback: derive from localStorage.
        const demo = getCandidates();
        setApplications(demo.map((c) => ({ jobId: c.submittedJobId })));
        setUsingFallback(true);
        if (email) {
          const normalized = email.trim().toLowerCase();
          setAppliedJobIds(
            demo
              .filter((c) => (c.email || '').trim().toLowerCase() === normalized)
              .map((c) => String(c.submittedJobId))
          );
        }
      }
    }
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const data = await fetchJobs();
        if (mounted) setJobs(data);
        if (hasCapability('assignments.manage')) fetchAssignments()
          .then(rows=>{if(mounted) setSeats(rows);}).catch(()=>{});
      } catch (err) {
        if (isRlsDenied(err)) { if (mounted) setDenied(true); }
        else if (mounted) { setJobs(getJobs()); setUsingFallback(true); }
      }
      if (mounted) setLoading(false);
      if (mounted) refreshApplications(userEmail);
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!userEmail) return;
    refreshApplications(userEmail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userEmail]);

  const openApply = job => {
    setReceipt(null);
    setApplyingJob(job);
    window.scrollTo(0,0);
  };
  const received = result => {
    setReceipt(result);
    setAppliedJobIds(prev=>[...new Set([...prev,String(result.job)])]);
    setApplyingJob(null);
  };

  const rows = useMemo(() => {
    return jobs.map(j => {
      const counts = seats && coverage(j,seats);
      const candCount = applications.filter(a => String(a.jobId) === String(j.id)).length;
      return {
        id: j.id,
        title: j.title,
        client: j.client_name || '—',
        location: j.location || '—',
        rate: j.rate ? `$${j.rate}/hr` : '—',
        openings: j.openings ?? '—',
        coverage: counts ? [counts.reserved,counts.active,counts.available??'—'].join(' / ') : '—',
        status: j.status,
        candidates: candCount,
      };
    });
  }, [jobs, applications,seats]);

  const columns = [
    { key: 'title', header: 'Title' },
    { key: 'client', header: 'Client' },
    { key: 'location', header: 'Location' },
    { key: 'rate', header: 'Rate' },
    { key: 'openings', header: 'Seats' },
    ...(hasCapability('assignments.manage') ? [{key:'coverage',header:'Reserved / Active / Available'}] : []),
    { key: 'status', header: 'Status', render: (v) => (
      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${v === 'Open' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}>{v}</span>
    )},
    { key: 'candidates', header: 'Candidates', render: (v) => (
      <span className="font-medium">{v}</span>
    )},
    { key: 'id', header: '', render: (_, row) => (
      <span className="flex gap-3 items-center whitespace-nowrap">
        <Link to={`/jobs/${row.id}/candidates`} className="text-blue-600 hover:underline text-xs font-medium">View Candidates</Link>
        {row.status==='Open' && <button
          onClick={() => openApply(jobs.find(j=>String(j.id)===String(row.id)))}
          className="bg-green-600 text-white px-3 py-1 rounded text-xs font-medium">
          {appliedJobIds.includes(String(row.id))?'Submit update':'Apply'}
        </button>}
      </span>
    )},
  ];

  if (denied) {
    return <AccessDenied />;
  }

  if (loading) {
    return <div className="p-4"><Loader label="Loading jobs…" /></div>;
  }

  if (jobs.length === 0) {
    return <div className="p-4"><Empty title="No jobs found" /></div>;
  }

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">Jobs</h1>
        {hasCapability('jobs.manage') && (
          <Link to="/jobs/new" className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-blue-700">
            New Order
          </Link>
        )}
      </div>

      {!usingFallback&&hasCapability('assignments.manage')&&hasCapability('pipeline.manage')&&<Fulfillment/>}
      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now. Submissions require a confirmed connection.
        </p>
      )}

      {receipt && <p role="status" className="mb-4 rounded bg-green-50 p-3 text-green-900">
        Received for recruiter review · Receipt {String(receipt.id).slice(0,8)}
      </p>}
      {applyingJob && <ApplyForm key={applyingJob.id} job={applyingJob} name={userName} email={userEmail}
        onSaved={received} onClose={()=>setApplyingJob(null)}/>}

      <DataTable columns={columns} rows={rows} pageSize={10} />
    </div>
  );
}
