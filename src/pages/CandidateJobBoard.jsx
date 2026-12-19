import {supabase} from '@/lib/supabase';
import ApplyForm from '@/components/ApplyForm.jsx';
import React, { useState, useEffect, useMemo } from 'react';
import { getJobs, getCandidates } from '@/utils/storage';
import {
  fetchJobs, fetchAppliedJobIds,
  reconcilePipeline, isRlsDenied,
} from '@/lib/pipeline';
import { useAuth } from '@/context/AuthContext.jsx';
import { AccessDenied, Empty } from '@/components/ui';

function splitRequirements(text) {
  if (!text) return [];
  return String(text).split(/[\n;]+/).map((s) => s.trim()).filter(Boolean);
}

export default function CandidateJobBoard() {
  const { session } = useAuth();
  const [jobs, setJobs] = useState([]);
  const [appliedJobIds, setAppliedJobIds] = useState([]);
  const [selectedJob, setSelectedJob] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [applyingJob, setApplyingJob] = useState(null);
  const [receipts,setReceipts]=useState([]);
  const [receiptIssue,setReceiptIssue]=useState(false);
  const [receipt,setReceipt]=useState(null);
  const [usingFallback, setUsingFallback] = useState(false);
  const [denied, setDenied] = useState(false);

  const userEmail = session?.user?.email || '';
  const userName = session?.user?.user_metadata?.full_name || session?.user?.user_metadata?.name || '';

  useEffect(()=>{
    let live=true;
    setReceipts([]);
    supabase.rpc('my_intake_receipts',{}).then(({data,error})=>{
      if(!live)return;
      setReceiptIssue(!!error||!Array.isArray(data));
      if(!error&&Array.isArray(data))setReceipts(data);
    }).catch(()=>{if(live)setReceiptIssue(true);});
    return ()=>{live=false;};
  },[session?.user?.id,receipt]);
  const loadJobs = async () => {
    try {
      const data = await fetchJobs();
      setJobs(data.filter((j) => (j.status || 'Open') === 'Open'));
      setUsingFallback(false);
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      setJobs(getJobs().filter((j) => (j.status || 'Open') === 'Open'));
      setUsingFallback(true);
    }
  };

  const refreshApplied = async (email) => {
    if (!email) return;
    try {
      const ids = await fetchAppliedJobIds(email);
      setAppliedJobIds(ids.map(String));
    } catch (err) {
      if (isRlsDenied(err)) { setDenied(true); return; }
      try {
        await reconcilePipeline();
        const ids = await fetchAppliedJobIds(email);
        setAppliedJobIds(ids.map(String));
      } catch {
        const normalized = email.trim().toLowerCase();
        setAppliedJobIds(
          getCandidates()
            .filter((c) => (c.email || '').trim().toLowerCase() === normalized)
            .map((c) => String(c.submittedJobId))
        );
      }
    }
  };

  useEffect(() => {
    let mounted = true;
    (async () => {
      await loadJobs();
      if (mounted) refreshApplied(userEmail);
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (userEmail) refreshApplied(userEmail);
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
    setSelectedJob(null);
  };

  const filteredJobs = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return jobs;
    return jobs.filter((job) =>
      (job.title || '').toLowerCase().includes(q)
      || (job.location || '').toLowerCase().includes(q)
      || (job.client_name || '').toLowerCase().includes(q)
    );
  }, [jobs, searchTerm]);

  if (denied) {
    return <AccessDenied />;
  }

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">Available Positions</h1>
        <input
          type="text"
          placeholder="Search jobs"
          className="px-4 py-2 border rounded-lg"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
        />
      </div>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared job board is unreachable right now. Submissions require a confirmed connection.
        </p>
      )}

      {receiptIssue && <p className="text-amber-800 mb-3">Receipt history unavailable. Check prior submissions before applying again.</p>}
      {!!receipts.length && <details className="rounded border mb-4 bg-white p-3">
        <summary className="cursor-pointer font-semibold">My submissions ({receipts.length})</summary>
        <ul className="divide-y max-h-60 overflow-auto text-sm">{receipts.map(t=>
          <li key={t.id} className="py-2">{jobs.find(j=>j.id===t.job)?.title||'Order '+t.job} · {new Date(t.at).toLocaleString()} · {t.id.slice(0,8)} · {t.reviewed?'Reviewed':'Received for review'}</li>
        )}</ul>
      </details>}
      {receipt && <p role="status" className="mb-4 rounded bg-green-50 p-3 text-green-900">
        Received for recruiter review · Receipt {String(receipt.id).slice(0,8)}
      </p>}
      {applyingJob && <ApplyForm key={applyingJob.id} job={applyingJob} name={userName} email={userEmail}
        onSaved={received} onClose={()=>setApplyingJob(null)}/>}

      {filteredJobs.length === 0 ? (
        <Empty title="No open positions found" hint="Try a different search, or check back later." />
      ) : (
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {filteredJobs.map((job) => {
            const applied = appliedJobIds.includes(String(job.id))||receipts.some(t=>t.job===job.id);
            const requirements = splitRequirements(job.requirements);
            return (
              <div key={job.id} className="border rounded-lg shadow-sm hover:shadow-md transition-shadow">
                <div className="p-4">
                  <div className="flex justify-between items-start mb-2">
                    <h2 className="text-xl font-semibold">{job.title}</h2>
                    <span className="px-2 py-1 text-xs rounded-full bg-green-100 text-green-800">
                      {job.status || 'Open'}
                    </span>
                  </div>

                  <p className="text-sm text-gray-600 mb-2">
                    {job.client_name || '—'} | {job.location || '—'}
                    {job.rate ? ` | $${job.rate}/hr` : ''}
                  </p>
                  {job.openings ? <p className="text-sm text-gray-600 mb-2">{job.openings} opening{job.openings === 1 ? '' : 's'}</p> : null}
                  {requirements.length > 0 && (
                    <p className="text-gray-700 mb-4 line-clamp-2">{requirements.join(' · ')}</p>
                  )}

                  <div className="border-t pt-4 mt-4">
                    {requirements.length > 0 && (
                      <>
                        <h3 className="font-medium mb-2">Key Requirements:</h3>
                        <ul className="text-sm text-gray-600 list-disc list-inside mb-4">
                          {requirements.slice(0, 2).map((req, i) => (
                            <li key={i}>{req}</li>
                          ))}
                        </ul>
                      </>
                    )}

                    <div className="flex justify-between items-center">
                      <button
                        className="text-blue-600 text-sm hover:underline"
                        onClick={() => setSelectedJob(job)}
                      >
                        View Details
                      </button>
                      <button
                        className={`px-4 py-2 rounded-lg ${
                          applied
                            ? 'bg-gray-100 text-gray-500'
                            : 'bg-blue-600 text-white hover:bg-blue-700'
                        }`}
                        onClick={() => openApply(job)}
                        
                      >
                        {applied ? 'Submit update' : 'Apply Now'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Job Details Modal */}
      {selectedJob && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-start mb-4">
                <h2 className="text-2xl font-bold">{selectedJob.title}</h2>
                <button
                  onClick={() => setSelectedJob(null)}
                  className="text-gray-500 hover:text-gray-700"
                >
                  ✕
                </button>
              </div>

              <div className="mb-6">
                <p className="text-lg text-gray-700 mb-2">{selectedJob.client_name || ''} — {selectedJob.location || ''}</p>
                {selectedJob.rate ? <p className="text-gray-600">Bill Rate: ${selectedJob.rate}/hr</p> : null}
                {selectedJob.openings ? <p className="text-gray-600">Openings: {selectedJob.openings}</p> : null}
              </div>

              {splitRequirements(selectedJob.requirements).length > 0 && (
                <div className="mb-6">
                  <h3 className="font-semibold mb-2">Requirements</h3>
                  <ul className="list-disc list-inside text-gray-700">
                    {splitRequirements(selectedJob.requirements).map((req, i) => (
                      <li key={i}>{req}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="pt-4 border-t">
                <button
                  className={`w-full py-2 rounded-lg ${
                    (appliedJobIds.includes(String(selectedJob.id))||receipts.some(t=>t.job===selectedJob.id))
                      ? 'bg-gray-100 text-gray-500'
                      : 'bg-blue-600 text-white hover:bg-blue-700'
                  }`}
                  onClick={() => {openApply(selectedJob);setSelectedJob(null);}}
                  
                >
                  {(appliedJobIds.includes(String(selectedJob.id))||receipts.some(t=>t.job===selectedJob.id)) ? 'Submit update' : 'Apply Now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
