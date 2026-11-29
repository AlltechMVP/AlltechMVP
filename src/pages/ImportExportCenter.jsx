import React, { useState, useEffect } from 'react';
import { fetchPersons, fetchJobs, fetchTimesheets, isRlsDenied } from '@/lib/pipeline';
import { getCandidates, getJobs, getTimesheets } from '@/utils/storage';
import { AccessDenied, Loader } from '@/components/ui';

// Import isn't built yet — this page is export only. Exports download REAL
// live data (the same shared pipeline the lists read, with the local demo
// store as fallback when the shared store is unreachable). No mock rows
// are seeded here and nothing is downloaded from localStorage keys.

const EXPORTS = [
  {
    key: 'candidates',
    label: 'Candidates',
    fetch: fetchPersons,
    fallback: () => getCandidates(),
  },
  {
    key: 'jobs',
    label: 'Jobs',
    fetch: fetchJobs,
    fallback: () => getJobs(),
  },
  {
    key: 'timesheets',
    label: 'Timesheets',
    fetch: fetchTimesheets,
    fallback: () => getTimesheets(),
  },
];

function downloadJson(filename, rows) {
  const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ImportExportCenter() {
  const [data, setData] = useState({});
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [usingFallback, setUsingFallback] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const rows = await Promise.all(EXPORTS.map((e) => e.fetch()));
        if (!mounted) return;
        setData(Object.fromEntries(EXPORTS.map((e, i) => [e.key, rows[i] || []])));
      } catch (err) {
        if (isRlsDenied(err)) {
          if (mounted) { setDenied(true); setLoading(false); }
          return;
        }
        if (!mounted) return;
        setUsingFallback(true);
        setData(Object.fromEntries(EXPORTS.map((e) => [e.key, e.fallback() || []])));
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <div className="p-4"><Loader label="Loading export data" /></div>;
  if (denied) return <AccessDenied />;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <h1 className="text-2xl font-bold mb-2">Import/Export Center</h1>
      <p className="text-sm text-gray-500 mb-6">Import isn&apos;t built yet. Exports below download live data from the shared pipeline.</p>

      {usingFallback && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2 mb-4">
          Showing local demo data — the shared pipeline is unreachable right now.
        </p>
      )}

      <div className="bg-white shadow rounded p-4">
        <h2 className="text-lg font-semibold mb-4">Export Data</h2>

        <div className="space-y-4">
          {EXPORTS.map(({ key, label }) => {
            const rows = data[key] || [];
            return (
              <div key={key} className="border rounded p-4">
                <h3 className="font-semibold mb-2">{label} ({rows.length})</h3>
                <pre className="text-xs bg-gray-50 p-2 rounded mb-2">
                  {JSON.stringify(rows.slice(0, 3), null, 2)}
                </pre>
                <button
                  onClick={() => downloadJson(`${key}.json`, rows)}
                  className="px-3 py-1 bg-blue-500 text-white rounded hover:bg-blue-600"
                >
                  Download JSON
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
