# SceneLink observation completion — November 29, 2026

## Source and focused candidate

This candidate composes exact PR69 `aaa991ec9096feb647daafeec22a79b9d1575d26` (including PR66 and PR63) with exact PR65 `376d95f8dd1b97caf9877522bf9d320be9c67870`, then addresses the remaining mobile Save overlap. The two planning entry points remain distinct: reviewing a current discovery shortlist, and previewing a copy of an existing saved itinerary. Both lead to a persisted private group plan with explicit invitations.

Generated assets use `connected-20261129-core-completion`, with `SOURCE_DATE_EPOCH=1795984588`. The paired rollout requires migration `020_saved_itinerary_rooms.sql` and the matching backend before the frontend. The latest exact-source CI and review evidence belong in this candidate's pull request, not a prior branch's result.

The venue-publication work in PR70 and business work in PR68 remain separate. This candidate contains no migration 021, publication operator, real venue proposal, provider activation or live import. A QA descendant may add only the existing isolated acceptance wrapper; that descendant must never be promoted to production.

## Observations and closure evidence

| Observation | Implemented or observed state | Evidence needed to close |
| --- | --- | --- |
| Explore could claim a save without an account or persistence | PR69 routes list and map saves through authenticated favorites and confirmed readback; stale browser markers and simulated list success are retired | Combined candidate's native browser Save/reload/removal stage and SQL assertions |
| Floating Concierge covered part of the mobile Save target | Save is 44×44px. Narrow Explore list mode uses its persistent header Ask entry and hides only the redundant floating launcher. Map mode and other routes retain the floating entry | Ordinary taps, thirteen interior/edge hit points at 320, 390 and 430px, header/map Concierge access, no automatic prompt submission, and captured source hashes |
| Separate planning branches were not accepted together | Runtime changes from PR65 and PR69 are combined; one regenerated cache revision declares migration 020 | Full exact-source CI, saved-itinerary rendered preview/copy/reopen, current-shortlist private room and explicit two-account collaboration |
| A fast shortlist interaction could redirect typed text into chat | Concierge's delayed opening focus now respects a field already focused inside the dialog. The failure screenshot showed the intended plan name in the composer, not a lost API write | Deterministic delayed-focus regression and unchanged native assertion that all three edited plan fields persist |
| Existing QA did not contain PR66/69 | Prepare a separate descendant using the full PR67 wrapper, preserving its gated two-account saved-itinerary smoke | Exact deployed revision, migration 020, gated static/API access, provider-off state, and healthy workload |
| Email transport readiness was not distinguished from delivery | Fresh production startup evidence reports configured GoDaddy/Microsoft 365 SMTP. The welcome queue has zero rows | An authorized real inbox attempt for each required purpose, with acceptance/delivery, links, token replay and session consequences verified |
| Upload capability unavailable and cleanup incomplete | Production capability returns disabled. Durable ownership/cleanup is an independent contribution, not part of this candidate | Durable intent/receipt/compensation implementation, race/retry acceptance, then actual provider upload/removal/cleanup before enabling |
| Google/Apple behavior unverified | Backend token verification exists. Static frontend provider controls do not prove runtime configuration or successful sign-in | Actual configured-origin/provider sign-in, session persistence, deletion reauthentication; Apple automatic revocation remains separate work |
| Reviewed venue publication not executed | PR70 prepares a three-venue proposal and audited operator. Production has no intake/source ledger rows or publication receipt table | Controlled target-bound inactive intake, deliberate migration 021, reviewed fresh publication preview/apply and public readback |

## Verification boundaries

Native acceptance uses the actual application API and PostgreSQL with clearly fictional isolated fixtures. It verifies persistence, authorization, transactions and rendered controls; it does not certify real inbox delivery, external identity providers, Cloudinary, physical iPhone behavior or an App Store build.

The QA verification canary remains disarmed. It is restricted to the existing QA service/origin/database and `info@scenelink.app`, one durable attempt and a short-lived sender credential. It tests verification only; welcome and recovery need their own acceptance. A queue row, rendered email or initialized SMTP transport is not inbox delivery.

The Render connector exposes read-only SQL and deployment management, but no one-off command runner. The existing authenticated dashboard session is available for exact-commit staging; further operator capabilities require their own inspection and controlled execution. Do not turn the normal web-service startup or environment into an ad hoc venue-publication executor.

## Recorded live baseline

Read-only checks during this work still place production on `13b27539764f42736e4cdd5f40bdf9d9d3026302` and the previous QA source on `b1abb6990bd866b5f8cb30d66b38fc1dde10db03`. Both services have automatic deploys off. Production reports 1,622 public catalog entries, zero current reviewed events, and uploads disabled. This file does not claim a deployment or a live data write; a successful deployment must be recorded separately with its exact source and workload verification.
