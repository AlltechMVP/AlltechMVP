# Branch administration QA

Run `bash tests/run_office_qa.sh` with PostgreSQL tools on PATH, psycopg 3, Python and Node 22+. It creates an isolated cluster with temporary passwords, tests existing workflows, loads 25 through 31 in order after office/20–22 and disposes of the cluster. No project keys are used. The database authenticates users, while auth.uid() maps test sessions to synthetic profiles. This does not exercise hosted Supabase Auth or browser caching.

The initial manager is provisioned within the fixture. Only enabled administrators with that separate designation can call branch_review and branch_apply. Read the latest revision before each change. Reuse the original request UUID and revision only when retrying the same operation. After a conflict, review current coverage before resubmission. A replay acknowledges the original change and can return an older revision. Reload the snapshot after every save.

Membership, per-category permission and client coverage must overlap. Edit wins across qualifying branches. A branch relationship covers the entire client for that category, including history. Keep outreach separate. Site-specific confidentiality within a shared company remains unresolved. Disable removes memberships, and transfer drops source rights without supplying destination grants. Neither operation invalidates a hosted session or removes already displayed data. No account invitations or browser admin controls are included.

## Demo readiness

Run tests/demo_readiness.sql read-only against the intended project. A missing signature blocks that workflow. A match does not prove parameter names, behavior, isolation or deployment compatibility. Check existing privileges and source policies separately. The test scripts rebuild agency grants and assume synthetic source tables. Never run them against shared databases.

Before a proposed demo deployment, prepare independently reviewed migrations with a mapping for existing grants and a rollback plan. Test in a separate hosted QA environment with distinct logins. Verify account, outreach, worker and client boundaries, sign-out cache clearing, revocation, and historical access for reassigned clients. Only then promote approved workflows. To withdraw this rehearsal revert the work commits in reverse order. No hosted rollback is needed.
