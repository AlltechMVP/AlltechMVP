export function validProfile(userId, profile, routes) {
  return Boolean(userId && profile?.id === userId &&
    typeof profile.tenant_id === 'string' && profile.tenant_id.trim() &&
    typeof profile.role === 'string' && Object.hasOwn(routes, profile.role));
}

export function canPresent(profile, dev, demo) {
  return Boolean(profile && (dev || (demo && profile.role === 'admin')));
}

export function verifiedOverride(profile, owner, role, routes, dev, demo) {
  return canPresent(profile, dev, demo) && profile.id === owner &&
    typeof role === 'string' && Object.hasOwn(routes, role) ? role : null;
}

export function resolveGrants(live, role, allowDefaults, defaults, floor) {
  const grants = new Set(live ?? (allowDefaults ? defaults(role) : []));
  if (role === 'admin') floor.forEach(c => grants.add(c));
  return grants;
}
