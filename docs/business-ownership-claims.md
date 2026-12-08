# Business claims and reviewed ownership

Submitting `/api/business/claim` registers a pending account and retains the submitted venue name as claimant intent. It returns no session and stores no venue assignment, including when a name matches one location exactly or the request supplies a venue ID. A pending claimant cannot sign in. Account activation now requires an explicit reviewed assignment decision; the old status-only activation route rejects it.

The public claim lookup follows the same available/non-duplicate discovery predicates as the catalog. Its `claimed` indicator includes an active account's primary location and additional locations in `business_venues`. Search results, names, proximity and the `claimed` indicator are not ownership evidence.

## Review an account

This release does not rewrite existing claims or ownership links. Historical pending claims may have a guessed primary location or additional links. Unassigned active accounts remain unassigned until an administrator makes a reviewed decision.

In **Admin → Business Accounts → Review ownership**, identify the claimant and verify their authority outside SceneLink. Use an independently verified business contact, a business ownership record, or documented delegated authority. A catalog listing, matching name, public phone number by itself, or claimant assertion does not establish authority.

1. Review the account’s submitted name, existing primary and additional assignments, and decision history. Search the public catalog or enter exact location IDs. Put the intended primary first and include **every location whose access should remain**.
2. Preview the complete set. Check each name, street address and city, added and removed access, existing photos/promotions, and any ownership conflicts. A missing street address is shown as missing; it is never filled from a name match.
3. For every selected location, record the evidence method, a case/document reference, a description of how authority for that location was established, and the actual UTC verification time. Keep credentials, identity documents and sensitive source material in the approved review system, not in these notes.
4. Record the reviewer and decision notes, confirm the exact replacement, and approve. The form reports success only after a matching account, complete assignment set, session version and audit receipt return from the server.
5. Have the reviewed owner sign in again, check the exact displayed location, edit hours and reload, switch between two authorized locations where applicable, and confirm denial for an unrelated location.

**Evidence fields and the confirmation checkbox record an operator attestation. The application does not authenticate the evidence or automatically verify real ownership.** JWT decisions record the authenticated admin user ID. Shared-secret decisions record that authentication method and explicitly mark the reviewer label as operator-entered; the label does not identify an authenticated individual.

## API and transaction contract

| Endpoint | Behavior |
| --- | --- |
| `GET /api/admin/business` | Lists safe account fields and the count of primary plus additional location assignments. |
| `GET /api/admin/business-users/:id/ownership` | Returns current assignments, location identities and the latest 20 audit decisions for admin review. |
| `POST /api/admin/business-users/:id/ownership/preview` | Accepts `venue_ids` and `primary_venue_id`; returns the exact before state, added/removed IDs, blockers and a signed ten-minute preview. No data changes. |
| `POST /api/admin/business-users/:id/ownership/approve` | Requires the signed preview, `reviewer_label`, `reason`, per-location `evidence`, and explicit `ownership_confirmed: true` plus `replace_assignments: true`. Only the signed location set can be approved. |
| `PATCH /api/admin/business-users/:id` | Accepts `pending` or `disabled`, `expected_auth_version`, reviewer and reason; records the transition and invalidates sessions. `active` is rejected in favor of reviewed approval. |

Each evidence item has `venue_id`, `method` (`official_contact`, `business_record`, or `delegated_authority`), `reference`, `notes`, and an ISO UTC `verified_at` such as `2026-12-06T18:30:00Z`.

The server checks exact location IDs against the catalog’s active/nonclosed discovery rules and rejects manual-review candidates and duplicate-linked rows. It rejects any selected location assigned to another account, including pending or disabled accounts and legacy primary-only links. This workflow does not transfer a location between accounts, infer ownership, alter plan limits, publish candidates, or change venue facts.

The preview is signed and bound to the current admin credential. Approval rechecks account/session version, primary and join assignments, selected location identity and eligibility, dependent owner asset counts, and competing assignments under locks. Drift, expired previews and reused previews require a fresh review. Approvals serialize across accounts; ordinary owner writes serialize on their account row and recheck their business session after that lock.

One transaction replaces the reviewed account’s access-bearing links, establishes exactly one primary, activates the account, increments `auth_version`, clears outstanding password-reset tokens, and inserts a before/after audit record. An audit failure rolls back the whole decision. Existing photos, promotions, reviews, saves and venue records stay with their locations; omitted locations only lose this account’s access. Admin JWT authority and expiry are checked again immediately before mutation, including after lock waits. Disabling and later reapproving an account cannot revive pre-disable tokens.

Migration `024_business_ownership_review.sql` only adds the audit table/index and is included in normal startup. It makes no ownership decisions and does not enable optional migration 017. Audit evidence is available only through the admin route; it is not included in owner or public venue DTOs.

## Validation scope

`qa/business-ownership-review.test.cjs` exercises real HTTP/auth/SQL against an isolated database, including legacy primary-only and join-only links, complete-set replacement, evidence/preview validation, drift, rollback, owner switching and writes, session invalidation, and expiry during a later lock boundary. It does not establish native concurrent scheduling.

`qa/business-ownership-concurrency.cjs` is part of the existing native PostgreSQL API gate. It waits for observed database lock contention before testing two admins approving the same unassigned location, owner writes racing assignment/disable, and an admin revoked while waiting. The supplemental single-backend PGlite runner explicitly skips these native checks. `web/frontend-tests/admin-business-review.test.cjs` covers the shipped form’s full-set decisions, receipt validation, errors and private-data cleanup when admin sessions change.

These checks use fictional records. They do not verify a real claimant, send mail, assign production locations, or complete owner review replies, team roles or paid checkout. Real owner verification and hosted acceptance remain separate launch work.

The owner Reviews panel includes only reviews from active, nonsuspended, public-profile authors and excludes moderated/hidden reviews and orphaned authors. A business account is a separate identity namespace: matching a consumer account’s email or UUID does not grant access to that consumer’s private reviews or friendships. The mounted review-policy regression compares owner access with anonymous public access while preserving the consumer’s ability to read their own private review.
