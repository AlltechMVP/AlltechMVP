import React, { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext.jsx';
import { isDemoMode } from '@/config/dev';
import { useCapabilities } from '@/lib/capabilities';
import QuickAdd from '@/components/QuickAdd.jsx';
import QuickAddCandidate from '@/components/QuickAddCandidate.jsx';
import AssistantPanel from '@/components/ai/AssistantPanel.jsx';

const DEV_ROLES = [
  { value: 'recruiter', label: 'Recruiter' },
  { value: 'client', label: 'Client' },
  { value: 'candidate', label: 'Candidate' },
  { value: 'ceo', label: 'CEO' },
  { value: 'cfo', label: 'CFO' },
  { value: 'director', label: 'Director' },
  { value: 'branch-manager', label: 'Branch Mgr' },
  { value: 'sales-rep', label: 'Sales Rep' },
  { value: 'sales-manager', label: 'Sales Mgr' },
  { value: 'backoffice', label: 'Backoffice' },
  { value: 'admin', label: 'Admin' },
  { value: 'admin_assistant', label: 'Admin Asst' },
];

export default function TopNav() {
  const { profile, canUseRoleSwitcher, role, roleOverride, setRoleOverride, signOut } = useAuth();
  const { hasCapability } = useCapabilities();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddCandidateOpen, setQuickAddCandidateOpen] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setAssistantOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <header className="w-full border-b bg-white/70 backdrop-blur print:hidden">
      <div className="mx-auto max-w-7xl px-4 py-3 flex items-center justify-between">
        <div className="font-semibold">Alltech</div>
        {isDemoMode && (
          <span
            className="ml-2 px-2 py-0.5 text-[10px] uppercase tracking-wide font-semibold rounded bg-violet-100 text-violet-800 border border-violet-300"
            title="Demo Mode — synthetic data only. The persona switcher lets you view the app as any role; nothing here is real customer data."
          >
            Demo
          </span>
        )}
        <div className="flex items-center gap-2">
          {/* Slice 7: Quick Add buttons are capability-gated (same caps as
              the actions they open), not role-gated. */}
          {hasCapability('crm.manage') && (
            <button className="px-2 py-1 text-xs border rounded bg-blue-600 text-white border-blue-600" onClick={() => setQuickAddOpen(true)}>Quick Add Prospect</button>
          )}
          {hasCapability('candidates.quickadd') && (
            <button className="px-2 py-1 text-xs border rounded bg-blue-600 text-white border-blue-600" onClick={() => setQuickAddCandidateOpen(true)}>Quick Add Candidate</button>
          )}
          <button className="px-2 py-1 text-xs border rounded" onClick={() => setAssistantOpen(true)}>Help</button>
          {profile?.email && (
            <span className="text-sm text-gray-600" title={profile.email}>
              {role ? `${role} · ` : ''}{profile.email}
            </span>
          )}
          {/* The role override renders ONLY in dev + Demo Mode. It changes
              only the role used for navigation, not the signed-in account.
              In Demo Mode it is the persona switcher for presenting: the
              demo database runs permissive demo-appropriate rules, so the
              selected persona is authoritative there. Production (and
              anywhere real customer data is used) never shows it. */}
          {canUseRoleSwitcher && (
          <div
            className="flex items-center gap-1 border border-amber-400 bg-amber-50 rounded px-1 py-0.5"
            title={isDemoMode
              ? "Demo persona switcher — view the app as any role. Synthetic demo data only."
              : "Dev-only role override for testing. It changes only the role used for navigation, not the signed-in account. Clear it before real use."}
          >
            <span className="text-[10px] uppercase tracking-wide text-amber-700 px-1">{isDemoMode ? 'View as' : 'Dev role'}</span>
            {DEV_ROLES.map((r) => (
              <button
                key={r.value}
                className={`px-2 py-1 text-xs border rounded ${roleOverride === r.value ? 'bg-gray-800 text-white border-gray-800' : 'bg-white'}`}
                onClick={() => setRoleOverride(r.value)}
              >
                {r.label}
              </button>
            ))}
            {roleOverride && (
              <button className="px-2 py-1 text-xs border rounded bg-white" onClick={() => setRoleOverride(null)}>
                Reset
              </button>
            )}
          </div>
          )}
          <button className="px-2 py-1 text-xs border rounded" onClick={signOut}>Sign out</button>
        </div>
      </div>
      <QuickAdd open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      <QuickAddCandidate onCreated={() => window.dispatchEvent(new Event('alltech:review-candidate'))} open={quickAddCandidateOpen} onClose={() => setQuickAddCandidateOpen(false)} />
      <AssistantPanel open={assistantOpen} onClose={() => setAssistantOpen(false)} />
    </header>
  );
}