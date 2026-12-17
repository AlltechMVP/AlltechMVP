// src/lib/capabilities.js
//
// App-layer capability helper (Slice 7 of the ATS/CRM milestone).
// GENERATED DEFAULTS — DEFAULT_CAPABILITIES below is emitted verbatim
// from the DB seed in ~/workspace/supabase-restore/flexperm-ddl.py
// (208 rows, 57 named capabilities, 55 granted to at least one role;
// sensitive.view + payments.reverse are reserved with nobody by default).
// Do NOT hand-edit the map: re-run ~/workspace/gen-capabilities.py after
// any re-seed and diff the output. The DB (role_has_capability(), Slice 4)
// enforces capabilities at the RLS level; this module is the UI layer —
// it gates routes, nav links and buttons on the same grants, uses generated defaults only in demo and development.
//
// Deny-by-default: a capability not in the resolved set is denied.
// Admin floor (break-glass, Dalton 2026-11-12): the admin role always
// keeps permissions.manage + roles.assign, in the DB function and here,
// regardless of the table.

import { isDev, isDemoMode } from '@/config/dev';
import { resolveGrants } from '@/lib/accessScope.mjs';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext.jsx';
import { ROLE_ROUTES } from '@/utils/roleUtils';

/* global setTimeout, clearTimeout */

export const ALL_ROLES = ["admin", "admin_assistant", "ceo", "cfo", "director", "branch-manager", "sales-rep", "sales-manager", "recruiter", "candidate", "client", "backoffice"];

export const ADMIN_FLOOR_CAPABILITIES = ['permissions.manage', 'roles.assign'];

// Full catalog of named capabilities, grouped for the Permissions page.
export const CAPABILITY_CATALOG = [
  { area: "Dashboards", capability: "dashboard.admin.view", description: "Admin dashboard" },
  { area: "Dashboards", capability: "dashboard.ceo.view", description: "CEO dashboard" },
  { area: "Dashboards", capability: "dashboard.cfo.view", description: "CFO dashboard" },
  { area: "Dashboards", capability: "dashboard.director.view", description: "Director dashboard" },
  { area: "Dashboards", capability: "dashboard.branch_manager.view", description: "Branch-manager dashboard" },
  { area: "Dashboards", capability: "dashboard.sales_rep.view", description: "Sales pipeline" },
  { area: "Dashboards", capability: "dashboard.sales_manager.view", description: "Sales-manager dashboard" },
  { area: "Dashboards", capability: "dashboard.backoffice.view", description: "Finance reports" },
  { area: "Dashboards", capability: "dashboard.recruiter.view", description: "Recruiter dashboard + pipeline board" },
  { area: "Dashboards", capability: "dashboard.candidate.view", description: "Candidate dashboard" },
  { area: "Dashboards", capability: "dashboard.client.view", description: "Client dashboard" },
  { area: "Client portal", capability: "client.portal.view", description: "Client portal pages (jobs, timecards, metrics, portal)" },
  { area: "Pipeline", capability: "pipeline.view", description: "View candidate pipeline / job candidates" },
  { area: "Pipeline", capability: "pipeline.manage", description: "Change application status, submit candidates, move pipeline" },
  { area: "Pipeline", capability: "pipeline.decide_client", description: "Client approves / rejects a submission (own company, approver only)" },
  { area: "Pipeline", capability: "pipeline.delete", description: "Delete applications (admin)" },
  { area: "Jobs", capability: "jobs.view", description: "Browse jobs" },
  { area: "Jobs", capability: "jobs.manage", description: "Create / edit jobs (orders)" },
  { area: "Jobs", capability: "jobs.delete", description: "Delete jobs" },
  { area: "Assignments", capability: "assignments.view", description: "View assignments + tracker" },
  { area: "Assignments", capability: "assignments.manage", description: "Create / edit assignments (place candidates)" },
  { area: "Assignments", capability: "assignments.delete", description: "Delete assignments" },
  { area: "Candidates", capability: "candidates.search", description: "Search the talent pool" },
  { area: "Candidates", capability: "candidates.quickadd", description: "Quick Add Candidate (create a person record)" },
  { area: "Candidates", capability: "candidates.delete", description: "Delete candidate person rows" },
  { area: "Timesheets", capability: "timesheets.view", description: "View timesheets list" },
  { area: "Timesheets", capability: "timesheets.submit", description: "Create / submit timesheets (candidate: own assignments only)" },
  { area: "Timesheets", capability: "timesheets.approve_internal", description: "Internal approval / correction of submitted time" },
  { area: "Timesheets", capability: "timesheets.approve_client", description: "Client approver approves / rejects submitted time (own company)" },
  { area: "Timesheets", capability: "timesheets.delete", description: "Delete timesheets" },
  { area: "Payroll", capability: "payroll.view", description: "Payroll summary + queue" },
  { area: "Payroll", capability: "payroll.prepare", description: "Routine payroll prep: mark Ready / In Payroll, edit unapproved time" },
  { area: "Payroll", capability: "payroll.finalize", description: "Finalize payroll (backoffice)" },
  { area: "Invoices & payments", capability: "invoices.view", description: "View invoices + payments" },
  { area: "Invoices & payments", capability: "invoices.manage", description: "Create / edit invoices (incl. create-from-payroll)" },
  { area: "Invoices & payments", capability: "invoices.send", description: "Send invoice (Draft \u2192 Sent)" },
  { area: "Invoices & payments", capability: "invoices.delete", description: "Delete invoices" },
  { area: "Invoices & payments", capability: "payments.post", description: "Post a payment against an invoice" },
  { area: "Invoices & payments", capability: "payments.reverse", description: "Reverse a payment (reserved \u2014 nobody by default)" },
  { area: "Invoices & payments", capability: "ar.view", description: "AR aging report" },
  { area: "Clients & CRM", capability: "clients.view", description: "View client records" },
  { area: "Clients & CRM", capability: "clients.manage", description: "Create / edit / delete clients" },
  { area: "Clients & CRM", capability: "crm.manage", description: "Companies, contacts, activities, follow-ups, convert prospects" },
  { area: "Candidate self-service", capability: "candidate.profile.view", description: "Candidate views own person row" },
  { area: "Candidate self-service", capability: "candidate.profile.edit", description: "Candidate updates allowed fields on own profile" },
  { area: "Candidate self-service", capability: "candidate.apply", description: "Apply to open jobs" },
  { area: "Roles & admin", capability: "roles.assign", description: "Assign roles to users" },
  { area: "Roles & admin", capability: "roles.audit.view", description: "View role-change audit log" },
  { area: "Roles & admin", capability: "permissions.manage", description: "Manage role \u2194 capability grants (Permissions page)" },
  { area: "Roles & admin", capability: "users.invite", description: "Invite new users (not built yet)" },
  { area: "Roles & admin", capability: "users.deactivate", description: "Deactivate users (not built yet)" },
  { area: "Roles & admin", capability: "demo.reset", description: "Reset demo data (clear + reseed)" },
  { area: "Settings & reports", capability: "settings.manage", description: "Billing settings, compliance settings, import/export" },
  { area: "Settings & reports", capability: "reports.view", description: "Admin reports" },
  { area: "Knowledge base", capability: "kb.view", description: "Read KB articles" },
  { area: "Knowledge base", capability: "kb.manage", description: "Create / edit / delete KB articles" },
  { area: "Sensitive data", capability: "sensitive.view", description: "View sensitive fields \u2014 SSNs, bank details (reserved \u2014 nobody by default)" },
];

// Default template (the ATS/CRM milestone matrix) — generated from the seed.
export const DEFAULT_CAPABILITIES = {
  "admin": [
    "ar.view", "assignments.delete", "assignments.manage", "assignments.view",
    "candidate.apply", "candidates.delete", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.admin.view",
    "dashboard.backoffice.view", "dashboard.branch_manager.view", "dashboard.ceo.view", "dashboard.cfo.view",
    "dashboard.director.view", "dashboard.sales_manager.view", "dashboard.sales_rep.view", "demo.reset",
    "invoices.delete", "invoices.manage", "invoices.view", "jobs.delete",
    "jobs.manage", "jobs.view", "kb.manage", "kb.view",
    "payroll.prepare", "payroll.view", "permissions.manage", "pipeline.delete",
    "pipeline.manage", "pipeline.view", "reports.view", "roles.assign",
    "roles.audit.view", "settings.manage", "timesheets.approve_internal", "timesheets.delete",
    "timesheets.submit", "timesheets.view", "users.deactivate", "users.invite",
  ],
  "admin_assistant": [
    "assignments.manage", "assignments.view", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.recruiter.view",
    "jobs.manage", "jobs.view", "kb.view", "pipeline.manage",
    "pipeline.view", "timesheets.approve_internal", "timesheets.submit", "timesheets.view",
  ],
  "ceo": [
    "ar.view", "assignments.manage", "assignments.view", "candidates.quickadd",
    "candidates.search", "clients.manage", "clients.view", "crm.manage",
    "dashboard.ceo.view", "invoices.view", "jobs.manage", "jobs.view",
    "kb.view", "payroll.view", "pipeline.manage", "pipeline.view",
    "reports.view", "timesheets.view",
  ],
  "cfo": [
    "ar.view", "assignments.manage", "assignments.view", "candidates.quickadd",
    "candidates.search", "clients.manage", "clients.view", "crm.manage",
    "dashboard.cfo.view", "invoices.view", "jobs.manage", "jobs.view",
    "kb.view", "payroll.view", "pipeline.manage", "pipeline.view",
    "reports.view", "timesheets.view",
  ],
  "director": [
    "assignments.manage", "assignments.view", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.director.view",
    "jobs.manage", "jobs.view", "kb.view", "pipeline.manage",
    "pipeline.view", "timesheets.view",
  ],
  "branch-manager": [
    "assignments.manage", "assignments.view", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.branch_manager.view",
    "jobs.manage", "jobs.view", "kb.view", "pipeline.manage",
    "pipeline.view", "timesheets.view",
  ],
  "sales-rep": [
    "assignments.manage", "assignments.view", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.sales_rep.view",
    "jobs.manage", "jobs.view", "kb.view", "pipeline.manage",
    "pipeline.view", "timesheets.view",
  ],
  "sales-manager": [
    "assignments.manage", "assignments.view", "candidates.quickadd", "candidates.search",
    "clients.manage", "clients.view", "crm.manage", "dashboard.sales_manager.view",
    "jobs.manage", "jobs.view", "kb.view", "pipeline.manage",
    "pipeline.view", "timesheets.view",
  ],
  "recruiter": [
    "assignments.manage", "assignments.view", "candidate.apply", "candidates.quickadd",
    "candidates.search", "clients.manage", "clients.view", "crm.manage",
    "dashboard.recruiter.view", "jobs.manage", "jobs.view", "kb.view",
    "pipeline.manage", "pipeline.view", "timesheets.approve_internal", "timesheets.submit",
    "timesheets.view",
  ],
  "candidate": [
    "candidate.apply", "candidate.profile.edit", "candidate.profile.view", "clients.view",
    "dashboard.candidate.view", "kb.view", "timesheets.submit", "timesheets.view",
  ],
  "client": [
    "client.portal.view", "clients.view", "dashboard.client.view", "invoices.view",
    "kb.view", "pipeline.decide_client", "timesheets.approve_client", "timesheets.view",
  ],
  "backoffice": [
    "ar.view", "assignments.manage", "assignments.view", "candidates.quickadd",
    "candidates.search", "clients.manage", "clients.view", "crm.manage",
    "dashboard.backoffice.view", "invoices.manage", "invoices.send", "invoices.view",
    "jobs.manage", "jobs.view", "kb.view", "payments.post",
    "payroll.finalize", "payroll.prepare", "payroll.view", "pipeline.manage",
    "pipeline.view", "timesheets.approve_internal", "timesheets.view",
  ],
};


export function getCapabilitiesForRole(role) {
  return new Set(DEFAULT_CAPABILITIES[role] || []);
}

// Pure check against the defaults (no network): the admin floor always holds.
export function hasCapabilityForRole(role, capability) {
  if (role === 'admin' && ADMIN_FLOOR_CAPABILITIES.includes(capability)) return true;
  return (DEFAULT_CAPABILITIES[role] || []).includes(capability);
}

// Resolve a role's capabilities from a live role_capabilities result set
// (rows: [{ capability }]); returns null when there is nothing usable.
export function resolveLiveCapabilities(rows) {
  if (!Array.isArray(rows)) return null;
  return new Set(rows.map((r) => r.capability).filter(Boolean));
}

// Each verified profile object belongs to one session refresh. Never share
// results between users, tenants or two sessions with the same account.
let pending = new WeakMap();
export function invalidateCapabilityCache() {
  pending = new WeakMap();
}

export async function fetchRoleCapabilities(role, profile) {
  if (!role || !profile?.id || !profile.tenant_id) return null;
  if (!pending.has(profile)) pending.set(profile, new Map());
  const requests = pending.get(profile);
  if (!requests.has(role)) {
    let timer;
    const request = Promise.resolve().then(() => supabase.from('role_capabilities')
      .select('capability').eq('tenant_id', profile.tenant_id).eq('role', role))
      .then(({ data, error }) => error ? null : resolveLiveCapabilities(data))
      .catch(() => null);
    requests.set(role, Promise.race([
      request, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); }),
    ]).finally(() => { clearTimeout(timer); requests.delete(role); }));
  }
  return requests.get(role);
}

export function useCapabilities() {
  const { role, profile } = useAuth();
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    if (role && profile) {
      fetchRoleCapabilities(role, profile).then(live => {
        if (!active) return;
        const fallback = isDev || isDemoMode;
        const grants = resolveGrants(live, role, fallback, getCapabilitiesForRole, ADMIN_FLOOR_CAPABILITIES);
        setResult({ profile, role, grants, usingDefaults: live === null && fallback });
      });
    } else setResult(null);
    return () => { active = false; };
  }, [role, profile]);

  const ready = Boolean(profile && role && result?.profile === profile && result.role === role);
  const capabilities = ready ? result.grants : new Set();
  return { role, capabilities, hasCapability: c => capabilities.has(c),
    loading: Boolean(profile && role && !ready), usingDefaults: ready && result.usingDefaults };
}

// --- Denial redirect -------------------------------------------------------
// When a capability-gated route denies a user, send them to the first
// dashboard they CAN view (their own role's dashboard first, then any
// dashboard capability they hold), else /jobs (guarded, with an inline denial).
// This avoids a redirect loop when a dashboard capability itself is revoked.
const DASHBOARD_CAPS_IN_ORDER = [
  'dashboard.admin.view', 'dashboard.ceo.view', 'dashboard.cfo.view',
  'dashboard.director.view', 'dashboard.branch_manager.view',
  'dashboard.sales_rep.view', 'dashboard.sales_manager.view',
  'dashboard.backoffice.view', 'dashboard.recruiter.view',
  'dashboard.candidate.view', 'dashboard.client.view',
];
const CAP_TO_ROUTE = {};
Object.entries(ROLE_ROUTES).forEach(([r, route]) => {
  CAP_TO_ROUTE[`dashboard.${r.replace('-', '_')}.view`] = route;
});

export function getFallbackRoute(role, hasCapability) {
  const own = ROLE_ROUTES[role];
  const ownCap = own && Object.keys(CAP_TO_ROUTE).find((c) => CAP_TO_ROUTE[c] === own);
  if (ownCap && hasCapability(ownCap)) return own;
  for (const cap of DASHBOARD_CAPS_IN_ORDER) {
    if (hasCapability(cap)) return CAP_TO_ROUTE[cap] || '/jobs';
  }
  return '/jobs';
}
