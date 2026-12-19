import React from 'react';
import { Link } from 'react-router-dom';

export default function StagingBanner() {
  const client = sessionStorage.getItem('review-role') === 'client';
  function change() {
    sessionStorage.setItem('review-role', client ? 'admin' : 'client');
    localStorage.removeItem('alltech_role_override');
    localStorage.removeItem('alltech_role_override_for');
    const route = client ? '/candidates/search' : '/client/timecards';
    if (location.protocol === 'file:') {
      location.hash = route;
      location.reload();
    } else window.location.assign(route);
  }
  return <section className="bg-slate-900 text-white print:hidden">
    <div className="mx-auto max-w-7xl px-4 py-3 flex flex-wrap items-center gap-4 text-sm">
      <strong className="text-teal-200">Alltech · Review 19</strong>
      <span className="text-slate-200">Synthetic data only · Saved in this browser · Simulated roles</span>
      {!client && <>
        <Link className="underline" to="/companies">Companies</Link>
        <Link className="underline" to="/sales">Sales</Link>
        <Link className="underline" to="/candidates">Pipeline</Link>
        <Link className="underline" to="/assignments">Assignments</Link>
        <Link className="underline" to="/candidates/search">Talent Search</Link>
        <Link className="underline" to="/jobs">Orders</Link>
        <Link className="underline" to="/payroll-queue">Payroll</Link>
      </>}
      <button className="bg-white text-slate-900 px-3 py-1 rounded ml-auto" onClick={change}>
        {client ? 'Return to staff' : 'Review as client'}
      </button>
    </div>
  </section>;
}
