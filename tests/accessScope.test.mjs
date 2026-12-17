import { validProfile, verifiedOverride, resolveGrants } from '../src/lib/accessScope.mjs';
import { ROLE_ROUTES } from '../src/utils/roleUtils.js';

const staff = { id: 'a', tenant_id: 'one', role: 'admin' };
function check(ok, name) { if (!ok) throw new Error(name); }
for (const role of Object.keys(ROLE_ROUTES)) {
  const row = { ...staff, role };
  check(validProfile('a', row, ROLE_ROUTES), role);
  check(!validProfile('b', row, ROLE_ROUTES), 'wrong account');
  check(!verifiedOverride(row, 'a', 'admin', ROLE_ROUTES, false, false), 'production override');
  check(!verifiedOverride(row, 'b', 'admin', ROLE_ROUTES, false, true), 'stale owner');
  check(Boolean(verifiedOverride(row, 'a', 'client', ROLE_ROUTES, false, true)) === (role === 'admin'), 'demo presenter');
}
for (const row of [null, {}, { ...staff, role: 'constructor' }, { ...staff, role: 'unknown' },
  { ...staff, tenant_id: ' ' }, { ...staff, tenant_id: null }, { ...staff, role: null }]) {
  check(!validProfile('a', row, ROLE_ROUTES), 'invalid profile');
}
check(!verifiedOverride(staff, 'a', '__proto__', ROLE_ROUTES, false, true), 'invalid override');
const defaults = () => new Set(['jobs.view']);
const floor = ['permissions.manage', 'roles.assign'];
check(resolveGrants(null, 'recruiter', false, defaults, floor).size === 0, 'production lookup failure');
check(resolveGrants(null, 'recruiter', true, defaults, floor).has('jobs.view'), 'demo defaults');
check(!resolveGrants(new Set(), 'recruiter', true, defaults, floor).size, 'explicit revocation');
check(resolveGrants(null, 'admin', false, defaults, floor).size === 2, 'admin recovery');
check(!resolveGrants(new Set(['kb.view']), 'client', true, defaults, floor).has('jobs.view'), 'live wins');
