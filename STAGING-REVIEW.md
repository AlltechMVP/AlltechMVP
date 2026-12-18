# Alltech review environment

Based on Phase 2 through 4D, revision eb742a6. The staging-review branch is a disposable review build. Never merge or promote it to demo or main. Carry forward product code from the underlying work branches only.

## How to review

1. Open Talent Search as the simulated staff user. Select QA Analyst and choose SQL. Compare the listed skill with rows that need verification.
2. Open Review profile. Use synthetic text only. Add a skill and save. Reload in the same browser and verify it appears.
3. Use Quick Add with a unique synthetic email at example.test. Submit the person to one open order. Try adding the same person again and check that the existing profile requires confirmation.
4. Use Review as client to see the separate client queue. Approve a sample timecard. Return to staff. View As in the staff header changes navigation only.
5. Review payroll from the banner. Use the backoffice persona for finalization.

## Limits and isolation

App records are synthetic and browser-local. Use a fresh browser profile or private window for a clean review. No actual authentication, authorization, shared persistence, messages, payroll execution, or database concurrency is provided. The simulated query layer covers selected workflows only. Do not enter credentials or personal data. The browser policy blocks external API connections. Existing database scripts are never run by this build.

## Next update

Keep the review overlay separate from product changes. Compare future candidate revisions against the reviewed base, reapply this overlay, inspect changes for new network clients and dependencies, and run the build and browser checks before advancing staging-review. Verify main and demo did not move. Retain the last passing preview as a rollback point. For shared QA, provision a dedicated database with its own synthetic users, validate environment bindings and policies, and replay multi-account tests first.

## 4D recruiting review

Open Candidate Pipeline, find James Wilson on QA Analyst, then submit to the client. Schedule an interview and a later recruiter follow-up. Refresh and reschedule, mark hired and schedule the assignment. Verify the candidate history and the Assignments list. This simulation sends no messages or invitations and the review client is not a multi-user permission test.

Use a fresh profile to avoid legacy placements. Choose a future Chicago start and acknowledge simulated clearance. Confirm the order shows one reserved seat, zero active and two available. Try starting early. Cancel with a reason, then check that all three seats are available. Reschedule with a past start and confirm arrival. The order should now show one active and two available. This preview counts seats per order, uses the browser clock, and relies on staff attestation. It does not automatically verify onboarding, hold uncleared seats or backfill older placements. New starts go through the pipeline.
