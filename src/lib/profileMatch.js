const normalize = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const terms = [
  ['Forklift', 'forklift', 'fork lift'], ['Reach truck', 'reach truck'],
  ['Pallet jack', 'pallet jack'], ['Order picking', 'order picking', 'order picker'],
  ['Packing', 'packing'], ['Inventory', 'inventory', 'cycle counting'],
  ['Shipping', 'shipping'], ['Receiving', 'receiving'], ['RF scanner', 'rf scanner', 'rf scanning'],
  ['Welding', 'welding', 'welder'], ['CNC', 'cnc'], ['Quality control', 'quality control'],
  ['Assembly', 'assembly'], ['Data entry', 'data entry'], ['Customer service', 'customer service'],
  ['Excel', 'excel'], ['Bookkeeping', 'bookkeeping'], ['Payroll', 'payroll'],
  ['SQL', 'sql'], ['JavaScript', 'javascript'], ['Python', 'python'],
];
const labels = new Map(terms.flatMap(([label, ...aliases]) => aliases.map(alias => [alias, label])));
export const shifts = ['Day', 'Evening', 'Night', 'Weekend'];
export function skillsOf(value) {
  const unique = new Map();
  for (const item of String(value || '').split(/[,\n]/)) {
    const skill = labels.get(normalize(item)) || item.trim().replace(/\s+/g, ' ');
    if (skill && !unique.has(normalize(skill))) unique.set(normalize(skill), skill);
  }
  return [...unique.values()];
}

// Suggestions are never applied automatically. Return only catalog labels.
export function suggestSkills(text) {
  const found = new Set();
  for (const line of String(text).split(/[\n.;!?]+/)) {
    const phrase = normalize(line).replace(/[^\p{L}\p{N}]+/gu, ' ');
    if (/\b(no|not|never|without|lack|lacks|lacking|untrained|unqualified)\b/.test(phrase)) continue;
    for (const [term,label] of labels) {
      if ((' ' + phrase + ' ').includes(' ' + term + ' ')) found.add(label);
    }
  }
  return [...found];
}

export function compareProfile(profile, criteria) {
  const recorded = new Set((profile?.skills || []).map(normalize));
  const requested = skillsOf(criteria.skills);
  const matched = requested.filter(skill => recorded.has(normalize(skill)));
  const verify = requested.filter(skill => !recorded.has(normalize(skill)));
  const checks = [];
  if (criteria.location) {
    const area = normalize(profile?.work_area);
    checks.push(!area ? 'Work area unknown' : area === normalize(criteria.location)
      ? 'Same work area' : 'Confirm commute from ' + profile.work_area);
  }
  if (criteria.shift) {
    checks.push(profile?.shifts?.includes(criteria.shift) ? criteria.shift + ' shift listed'
      : 'Confirm ' + criteria.shift.toLowerCase() + ' shift');
  }
  if (criteria.start) {
    checks.push(!profile?.available_from ? 'Start date unknown'
      : profile.available_from <= criteria.start ? 'Available by start date'
      : 'Available later · ' + profile.available_from);
  }
  return { matched, verify, checks };
}

export function profilePayload(draft) {
  const skills = skillsOf(draft.skills);
  const work_area = draft.area.trim();
  if (skills.length > 40 || skills.some(skill => skill.length > 60) || work_area.length > 100)
    throw new Error('Use up to 40 skills, 60 characters per skill and 100 characters for the work area.');
  return { skills, work_area, shifts: shifts.filter(s => draft.shifts.includes(s)), available_from: draft.date || null };
}

export async function saveProfile(db, current, values) {
  const { data, error } = await db.from('candidate_matching_profiles')
    .update(values).eq('candidate_id', current.candidate_id).eq('tenant_id', current.tenant_id)
    .eq('version', current.version).select('*').maybeSingle();
  if (error || !data || data.version !== current.version + 1 || data.candidate_id !== current.candidate_id
      || data.tenant_id !== current.tenant_id) {
    throw new Error('Save unconfirmed. Reload profiles to check access or review a newer version.');
  }
  return data;
}
