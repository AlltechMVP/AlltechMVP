import React, { useState } from 'react';
import { shifts, suggestSkills, skillsOf, profilePayload } from '@/lib/profileMatch';

const field = 'w-full border rounded-lg p-2 mt-1 text-sm';
const chip = 'rounded-full border border-blue-200 px-3 py-1 text-xs text-blue-800 bg-blue-50';
export function SkillSuggestions({ text, value, onChange }) {
  const skills = skillsOf(value);
  const choices = suggestSkills(text).filter(s => !skills.includes(s));
  return <div className="flex flex-wrap gap-2 mt-2">
    {choices.map(s => <button key={s} type="button" className={chip}
      onClick={() => onChange([...skills, s].join(', '))}>+ {s}</button>)}
  </div>;
}

export function OrderReview({ jobs, criteria, change }) {
  const job = jobs.find(j => String(j.id) === criteria.job);
  return <section className="border bg-slate-50 rounded-xl mb-5 p-4">
    <h2 className="font-semibold">Compare candidates to an order</h2>
    <select aria-label="Comparison order" className={field} value={criteria.job}
      onChange={e => change({ job: e.target.value, skills: '', shift: '', start: '' })}>
      <option value="">Choose an open order</option>
      {jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {j.client_name} · #{j.id}</option>)}
    </select>
    {job && <>
      <p className="text-sm my-3">{job.location || 'Location unknown'} · {job.requirements || 'No requirements recorded'}</p>
      <div className="grid md:grid-cols-3 gap-3 text-sm">
        <label>Skills to verify
          <input className={field} placeholder="Separate skills with commas" value={criteria.skills}
            onChange={e => change({ ...criteria, skills: e.target.value })} />
        </label>
        <label>Shift<select className={field} value={criteria.shift} onChange={e => change({ ...criteria, shift: e.target.value })}>
          <option value="">Any shift</option>{shifts.map(s => <option key={s}>{s}</option>)}
        </select></label>
        <label>Target start<input type="date" className={field} value={criteria.start}
          onChange={e => change({ ...criteria, start: e.target.value })} /></label>
      </div>
      <SkillSuggestions text={job.requirements} value={criteria.skills}
        onChange={skills => change({ ...criteria, skills })} />
      <p className="mt-2 text-xs text-slate-600">Select relevant skills above. Missing details stay visible for follow-up. Choosing a comparison order never submits anyone.</p>
    </>}
  </section>;
}

export function ProfileReview({ person, profile, preview, save, close }) {
  const [skills, setSkills] = useState((profile.skills || []).join(', '));
  const [area, setArea] = useState(profile.work_area || '');
  const [date, setDate] = useState(profile.available_from || '');
  const [selected, setSelected] = useState(profile.shifts || []);
  const [resume, setResume] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);

  async function read(file) {
    if (!file) return;
    setResume('');
    setError('');
    if (!/\.txt$/i.test(file.name) || file.size > 100000) {
      setError('Choose a plain text file up to 100 KB or paste the résumé text.');
      return;
    }
    setReading(true);
    try {
      const value = await file.text();
      if (!value.trim() || value.includes('\0')) throw new Error();
      setResume(value);
    } catch { setError('Unable to read that file. Paste the text instead.'); }
    finally { setReading(false); }
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || reading) return;
    setBusy(true);
    setError('');
    try { await save(profile, profilePayload({ skills, area, date, shifts: selected })); }
    catch (err) { setError(err.message); setBusy(false); }
  }

  return <div className="fixed inset-0 z-50 bg-slate-950/40 overflow-y-auto p-4">
    <form role="dialog" aria-modal="true" aria-label="Review matching profile" onSubmit={submit}
      className="bg-white shadow-xl rounded-2xl max-w-xl mx-auto my-6 p-6 space-y-4 text-sm">
      <header><h2 className="font-semibold text-xl">{person.name}</h2><p>{person.email}</p></header>
      <fieldset disabled={busy} className="space-y-4">
        <section className="bg-slate-50 rounded-xl p-4">
          <label>Review résumé text
            <textarea className={field} disabled={reading} rows={3} maxLength={100000} value={resume}
              placeholder="Paste text or choose a .txt file" onChange={e => setResume(e.target.value)} />
          </label>
          <input type="file" accept=".txt,text/plain" aria-label="Résumé text file" disabled={reading}
            onChange={e => read(e.target.files?.[0])} className="mt-2 w-full" />
          <p className="mt-2 text-xs text-slate-600">Text stays in this window. Add only skills you verified. A mention alone does not prove proficiency.</p>
          <SkillSuggestions text={resume} value={skills} onChange={setSkills} />
          {resume && !suggestSkills(resume).length && <p>No recognized terms. Enter skills manually below.</p>}
        </section>
        <label className="block">Reviewed skills, separated by commas
          <input value={skills} className={field} onChange={e => setSkills(e.target.value)} />
        </label>
        <div className="grid sm:grid-cols-2 gap-3">
          <label>Preferred work area<input className={field} maxLength={100} value={area} onChange={e => setArea(e.target.value)} /></label>
          <label>Available from<input className={field} type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        </div>
        <fieldset><legend className="mb-2">Available shifts</legend>
          <div className="flex flex-wrap gap-4">{shifts.map(s => <label key={s}>
            <input type="checkbox" checked={selected.includes(s)} onChange={e =>
              setSelected(e.target.checked ? [...selected,s] : selected.filter(x => x !== s))} /> {s}
          </label>)}</div>
        </fieldset>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" onClick={close}>Cancel</button>
          <button type="submit" disabled={reading} className="rounded-lg bg-blue-700 text-white px-4 py-2">
            {busy ? 'Saving…' : preview ? 'Apply for this preview' : 'Save profile'}
          </button>
        </div>
      </fieldset>
    </form>
  </div>;
}
