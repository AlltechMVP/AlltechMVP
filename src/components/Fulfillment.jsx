import React,{useState,useEffect} from 'react';
import {Link} from 'react-router-dom';
import {fetchAssignments,fetchApplications,fetchJobs} from '@/lib/pipeline';
import {supabase} from '@/lib/supabase';
import {readOffice} from '@/lib/office';
import {orderStats,activityStats} from '@/lib/fulfillment';

export default function Fulfillment(){
  const [open,toggle]=useState(false);
  const [version,reload]=useState(0);
  const [data,setData]=useState(null);
  const [query,search]=useState('');
  const [from,start]=useState('');
  const [to,end]=useState('');
  useEffect(()=>{
    if(!open)return;
    let current=true;
    setData(null);
    Promise.all([fetchJobs(),fetchAssignments(),fetchApplications(),readOffice(supabase,'outreach').catch(()=>null)])
      .then(([jobs,assignments,apps,logs])=>{if(current)setData({jobs,assignments,apps,logs,at:new Date()});})
      .catch(()=>{if(current)setData(false);});
    return ()=>{current=false;};
  },[open,version]);
  const jobs=data?data.jobs.filter(j=>[j.client_name,j.title,j.location].join(' ').toLowerCase().includes(query.trim().toLowerCase())):[];
  const counts=orderStats(jobs,data?.assignments||[]);
  const ids=new Set(jobs.map(j=>String(j.id)));
  const staff=activityStats((data?.apps||[]).filter(a=>ids.has(String(a.jobId))),data?.logs||[],from,to);
  return <section className="rounded-xl border bg-white mb-4 p-4 text-sm space-y-3">
    <button className="font-semibold text-blue-800" aria-expanded={open} onClick={()=>toggle(!open)}>
      {open?'Hide':'Show'} fulfillment and recruiter activity
    </button>
    {open&&<>
      <button className="ml-4 underline" onClick={()=>reload(v=>v+1)}>Refresh report</button>
      {!data?<p>{data===false?'Order data unavailable. Refresh before using this report.':'Loading report…'}</p>:<>
        <div className="flex flex-wrap justify-between gap-2 items-center">
          <input className="border rounded p-2 w-72" aria-label="Filter report" placeholder="Client, order or location" value={query} onChange={e=>search(e.target.value)}/>
          <span className="text-slate-600">Snapshot · {data.at.toLocaleString()}</span>
        </div>
        <h2 className="font-semibold">Open orders · current staffing</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {[[counts.seats,'Requested seats'],[counts.rate==null?'—':counts.rate.toFixed(1)+'%','Active fill'],[counts.reserved,'Reserved'],[counts.available,'Still available']].map(([v,k])=>
            <div key={k} className="rounded-lg bg-slate-50 p-3"><strong className="block text-xl">{v}</strong>{k}</div>)}
        </div>
        <p>Active fill counts {counts.filled} active seats, capped at each order’s request. Reservations reduce availability. {counts.unknown} orders with unknown capacity excluded from totals.</p>
        {counts.excess>0&&<p className="text-red-700">{counts.excess} placements above requested capacity. Review flagged orders.</p>}
        <div className="overflow-auto max-h-64">
          <table className="w-full text-left"><thead><tr>{['Client / order','Requested','Active','Reserved','Available'].map(k=><th key={k} className="p-2">{k}</th>)}</tr></thead>
          <tbody>{counts.rows.map(r=><tr key={r.job.id} className="border-t">
            <td className="p-2"><Link className="underline text-blue-800" to={'/jobs/'+r.job.id+'/candidates'}>{r.job.client_name} · {r.job.title}</Link>
              {!!r.excess&&<strong className="text-red-700"> · Over by {r.excess}</strong>}</td>
            {[r.capacity,r.active,r.reserved,r.available].map((x,i)=><td key={i} className="p-2">{x??'—'}</td>)}
          </tr>)}</tbody></table>
          {!counts.rows.length&&<p>No matching open orders.</p>}
        </div>
        <h2 className="font-semibold">Recorded activity · all matching orders</h2>
        <div className="flex flex-wrap gap-3">
          <label>From <input type="date" className="border rounded p-1" value={from} onChange={e=>start(e.target.value)}/></label>
          <label>Through <input type="date" className="border rounded p-1" value={to} onChange={e=>end(e.target.value)}/></label>
        </div>
        <p>Dates apply to activity only, in your browser time zone. Credit goes to the person logging each action. Starts require an explicit confirmation. Repeat submissions count separately.</p>
        {!data.logs&&<p role="alert">Communication history unavailable. Touch counts omitted.</p>}
        {from&&to&&from>to?<p role="alert">Choose an end date on or after the start.</p>:
          !staff.length?<p>No recorded actions in this selection.</p>:
          <div className="overflow-auto"><table className="text-left w-full">
            <thead><tr>{['Recorded by','Touches','Submissions','Interviews','Hires','Starts','No-shows'].map(k=><th key={k} className="p-2">{k}</th>)}</tr></thead>
            <tbody>{staff.map(r=><tr key={r.by} className="border-t">
              {[r.by,data.logs?r.touches:'—',r.submitted,r.interviews,r.hires,r.starts,r.absences].map((v,i)=><td key={i} className="p-2">{v}</td>)}
            </tr>)}</tbody>
          </table></div>}
      </>}
    </>}
  </section>;
}
