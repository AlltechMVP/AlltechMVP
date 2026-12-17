// src/context/AuthContext.jsx
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { isDev, isDemoMode } from '@/config/dev';

import { ROLE_ROUTES } from '@/utils/roleUtils';
import { validProfile, canPresent, verifiedOverride } from '@/lib/accessScope.mjs';

const AuthContext = createContext(null);

// The demo "View as" override belongs to the account that picked it:
// the override's owner (auth user id) is stored alongside it, so a
// leftover key from another account can never change the new account's
// effective role.
const OVERRIDE_KEY = 'alltech_role_override';
const OVERRIDE_OWNER_KEY = 'alltech_role_override_for';

function clearStoredOverride() {
  try {
    localStorage.removeItem(OVERRIDE_KEY);
    localStorage.removeItem(OVERRIDE_OWNER_KEY);
  } catch { /* ignore */ }
}

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true });
  const { session, profile, loading, roleOverride, error } = state;
  const generation = useRef(0);
  const refresh = useRef(null);
  const canSwitch = canPresent(profile, isDev, isDemoMode);

  function setRoleOverride(role) {
    if (!canSwitch) return;
    const next = verifiedOverride(profile, session?.user?.id, role, ROLE_ROUTES, isDev, isDemoMode);
    clearStoredOverride();
    if (next) {
      try {
        localStorage.setItem(OVERRIDE_OWNER_KEY, profile.id);
        localStorage.setItem(OVERRIDE_KEY, next);
      } catch { /* storage optional */ }
    }
    setState(prev => prev.profile === profile ? { ...prev, roleOverride: next } : prev);
  }

  function devLoginAs(role) {
    if (!isDev || !Object.hasOwn(ROLE_ROUTES, role)) return;
    generation.current++;
    const fake = { id: 'dev-user', email: 'dev@local', tenant_id: 'local', role };
    localStorage.setItem('user', JSON.stringify(fake));
    setState({ session: { user: fake }, profile: fake, loading: false });
  }

  async function signOut() {
    const ticket = ++generation.current;
    clearStoredOverride();
    try { localStorage.removeItem('user'); } catch { /* optional */ }
    setState({ loading: true });
    try {
      const result = await supabase.auth.signOut();
      if (result?.error) throw result.error;
      if (ticket === generation.current) setState({ loading: false });
    } catch {
      if (ticket === generation.current) setState({ error: 'Sign-out failed. Please try again.' });
    }
  }

  useEffect(() => {
    async function load(next) {
      const ticket = ++generation.current;
      const id = next?.user?.id;
      if (!id && isDev) {
        const stored = safeParse(localStorage.getItem('user'));
        if (stored?.id === 'dev-user' && validProfile('dev-user', stored, ROLE_ROUTES)) {
          setState({ session: { user: stored }, profile: stored, loading: false });
          return;
        }
      }
      try { localStorage.removeItem('user'); } catch { /* optional */ }
      if (!id) {
        clearStoredOverride();
        setState({ loading: false });
        return;
      }
      setState({ loading: true, session: next });
      try {
        const result = await supabase.from('profiles')
          .select('id,email,role,tenant_id,client_id,is_client_approver')
          .eq('id', id).single();
        if (ticket !== generation.current) return;
        const row = result.data;
        if (result.error || !validProfile(id, row, ROLE_ROUTES)) throw new Error();
        let override = null;
        try {
          override = verifiedOverride(row, localStorage.getItem(OVERRIDE_OWNER_KEY),
            localStorage.getItem(OVERRIDE_KEY), ROLE_ROUTES, isDev, isDemoMode);
          localStorage.setItem('user', JSON.stringify(row));
        } catch { /* optional */ }
        if (!override) clearStoredOverride();
        setState({ session: next, profile: row, loading: false, roleOverride: override });
      } catch {
        if (ticket === generation.current) {
          clearStoredOverride();
          setState({ error: 'We could not verify your access. Retry or contact your administrator.' });
        }
      }
    }
    function restore() {
      const ticket = ++generation.current;
      setState({ loading: true });
      supabase.auth.getSession().then(({ data, error }) => {
        if (error) throw error;
        if (ticket === generation.current) return load(data.session);
      }).catch(() => {
        if (ticket === generation.current) setState({ error: 'Session unavailable. Please retry.' });
      });
    }
    refresh.current = restore;
    restore();
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      // Leave the auth callback before making a database request.
      const ticket = ++generation.current;
      queueMicrotask(() => { if (ticket === generation.current) load(next); });
    });
    return () => { generation.current++; data.subscription.unsubscribe(); };
  }, []);

  const value = useMemo(() => ({
    session, profile, loading, roleOverride, role: roleOverride || profile?.role || null,
    canUseRoleSwitcher: canSwitch, setRoleOverride, devLoginAs, signOut,
  }), [state]);

  if (error) return <main className="p-6 space-y-3">
    <p role="alert">{error}</p>
    <button onClick={() => refresh.current()}>Retry</button>{' '}
    <button onClick={signOut}>Sign out</button>
  </main>;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}

function safeParse(text) {
  try { return JSON.parse(text || 'null'); } catch { return null; }
}
