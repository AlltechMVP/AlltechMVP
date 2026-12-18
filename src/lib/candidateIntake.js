// Recruiter intake only. Do not reuse the general sync path here: it can
// overwrite an existing application's stage with a newer local timestamp.
export const emailKey = value => String(value || '').trim().toLowerCase();
const nameKey = value => emailKey(value).normalize('NFKC').replace(/\s+/g, ' ');
const phoneKey = value => String(value || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

export function matchesSearch(person, query) {
  const q = nameKey(query);
  if (!q) return true;
  if (emailKey(person.email).includes(q) || nameKey(person.name).includes(q)) return true;
  const digits = phoneKey(query);
  return Boolean(digits && /^[+\d\s().-]+$/.test(q) && phoneKey(person.phone).includes(digits));
}

export function contactWarnings(rows, form) {
  const email = emailKey(form.email);
  const phone = phoneKey(form.phone);
  const byContact = new Map();
  for (const row of rows) {
    const key = emailKey(row.email);
    const sameEmail = email && key === email;
    const samePhone = phone.length >= 10 && phoneKey(row.phone) === phone;
    if (!sameEmail && !samePhone) continue;
    const id = JSON.stringify([key, nameKey(row.name)]);
    if (!byContact.has(id)) byContact.set(id, { ...row, reason: sameEmail ? 'Email' : 'Phone' });
  }
  return [...byContact.values()];
}

function stop(message) {
  throw Object.assign(new Error(message), { intakeMessage: message });
}
const appFields = 'id,candidate_id,job_id,status,history,submitted_at,updated_at,client_decision,client_decision_note,client_decided_at,rejected_reason';
const personFields = 'id,name,email,phone,status,legacy_id';
async function lookup(db, email) {
  // Escape wildcard characters. Never choose arbitrarily between two people.
  if (email.includes('*')) stop('Use Talent Search to verify this email address.');
  const { data, error } = await db.from('candidates').select(personFields)
    .ilike('email', email.replace(/[\\%_]/g, '\\$&')).limit(2);
  if (error || !Array.isArray(data)) stop('Candidate lookup failed. Retry before adding anyone.');
  if (data.length > 1 || (data.length && emailKey(data[0].email) !== email))
    stop('Multiple or conflicting records. Review this email in Talent Search.');
  return data[0];
}

export async function saveIntake(db, input, { jobId, actor, selectedId, confirmedId, requestId }) {
  const email = emailKey(input.email);
  const name = (input.name || '').trim();
  if (!email || !name) stop('Name and email are required.');
  let job;
  if (jobId != null) {
    const result = await db.from('jobs').select('id,status,legacy_id')
      .eq(/^\d+$/.test(String(jobId)) ? 'id' : 'legacy_id', jobId).single();
    if (result.error || result.data?.status !== 'Open') stop('Verify that the order is still open and available.');
    job = result.data;
  }
  let person = await lookup(db, email);
  const alreadyExists = Boolean(person);
  if (selectedId && selectedId !== person?.id) stop('The selected record changed. Refresh Talent Search.');
  if (confirmedId && confirmedId !== person?.id) stop('The match changed. Check the candidate again.');
  if (person && nameKey(person.name) !== nameKey(name))
    stop('This email belongs to a different name. Review the existing profile before continuing.');
  if (person && !selectedId && !confirmedId && person.id !== requestId) return { review: person };
  if (!person) {
    if (!requestId) stop('Select a verified candidate before continuing.');
    const result = await db.from('candidates').insert([{
      id: requestId, legacy_id: requestId, name, email, phone: (input.phone || '').trim(), status: 'Applied',
    }]).select(personFields).single();
    if (result.error || result.data?.id !== requestId) stop('Candidate save unconfirmed. Check the email and retry.');
    person = result.data;
  }
  if (!job) return { person, alreadyExists };
  const read = async () => {
    const { data, error } = await db.from('applications').select(appFields)
      .eq('candidate_id', person.id).eq('job_id', job.id).limit(2);
    if (error || !Array.isArray(data) || data.length > 1)
      stop('Candidate saved. Order lookup failed. Retry to verify the application.');
    return data[0];
  };
  let application = await read();
  let alreadySubmitted = Boolean(application);
  if (!application) {
    const at = new Date().toISOString();
    const result = await db.from('applications').insert([{
      candidate_id: person.id, job_id: job.id, status: 'Applied', updated_at: at,
      history: [{ at, from: 'New', to: 'Applied', by: actor, note: 'Added to order by recruiter' }],
    }]).select(appFields).single();
    if (result.error?.code === '23505') {
      application = await read();
      alreadySubmitted = true;
    } else if (!result.error) application = result.data;
  }
  if (!application?.id || application.candidate_id !== person.id || String(application.job_id) !== String(job.id))
    stop('Candidate saved. Order submission unconfirmed. Retry to check the order.');
  return { person, job, application, alreadyExists, alreadySubmitted };
}
