# Alltech review environment

Based on Phase 2 through 19. The staging-review branch is a disposable review build. Never merge or promote it to demo or main. Carry forward product code from the underlying work branches only.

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

## Batches 5–9

Use a fresh browser profile. In Pipeline submit James Wilson on QA Analyst, then mark hired. Expand onboarding, confirm both synthetic checks, set the earliest valid-through date and save. Try scheduling beyond expiry, renew the review and retry. Set a site start time already past for the no-show test. Confirm absence with a reason. The order regains its seat once.

Reopen David Kim on QA Analyst, submit and hire. Review him separately. When scheduling, choose James's absence from Replacement for. Confirm the start after it is due. End the assignment and verify order coverage, assignment dates and both histories. No automatic worker notification. Scheduled work does not establish attendance.

These prototype checks use staff-entered dates and synthetic requirements. The preview staff and client views do not test independent worker authentication. SQL under tests is disposable only. Verify worker task mapping, policy enforcement and timesheet writes with distinct accounts before any shared rollout.

## Batches 10–14

From Orders, apply twice to QA Analyst using a synthetic contact and two different availability answers. Return to Pipeline and open Review applicant submissions. Verify an identity, propose a match and confirm it. Refresh and check that both receipts remain visible. Use Reopen match with a reason to detach a receipt. Existing profiles and applications remain intact. A newly created application requires separate review if disputed.

Open the renewal queue. Expand an order review, enter a valid-through date for each requirement and save. A blank date or expired item blocks new starts. Renewing just one item leaves other gaps visible. Saved requirement names are retained. The prototype accepts metadata, never files.

Both intake and requirements use browser-local synthetic records here. The public applicant portal, isolated accounts, database schema, role grants and durable receipt retention require shared-environment QA before rollout.

## Review 19

- In Companies, open an account, add a synthetic contact and save that contact on its account plan. Create two opportunities and check that the sales pipeline keeps each deal separate. Weekly billings are estimates.
- In Candidates, record an interaction on an application with a callback. Check the next actions in Companies, finish the callback and confirm the history remains after reload. No message is sent.
- In Orders, compare active fill with reserved seats and open capacity. Filter recorded activity by date. The actor recorded the event and may differ from the sourcing recruiter.

Records are browser-local. Permissions and shared writes need verification in a separate QA environment. The office SQL fixture is for disposable tests only.
