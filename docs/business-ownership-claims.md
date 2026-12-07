# Business claims and reviewed ownership

Submitting `/api/business/claim` registers a pending account and retains the submitted venue name as claimant intent. It returns no session and stores no venue assignment, including when a name matches one location exactly or the request supplies a venue ID. A pending claimant cannot sign in. Changing the account status to active permits account access, but does not assign an existing location.

The public claim lookup follows the same available/non-duplicate discovery predicates as the catalog. Its `claimed` indicator includes an active account's primary location and additional locations in `business_venues`. Search results, names, proximity and the `claimed` indicator are not ownership evidence.

## Existing accounts and assignment review

This change does not rewrite existing claims or ownership links. Inspect the historical pending claims before activating them: earlier claim submissions could store the first matching venue name as an access-bearing assignment. Account activation must not substitute for verifying that association. Unassigned active accounts remain unassigned.

There is currently no reviewed-assignment API in the business or admin routes. The admin business control changes only account status. A separate assignment operation must verify the claimant's authority and exact location, capture the reviewer and evidence reference, preview existing ownership and dependent data, then commit only the approved association under the owner lock. It must reject stale previews and unrelated claims, record the before/after assignment, and read back the location through the authenticated owner API. Do not infer ownership or bulk-link accounts from matching names.

After a reviewed association is made, test sign-in, the exact displayed location, an hours edit and reload, switching between two authorized locations, and denial for an unrelated location. The existing owner route test exercises those boundaries with a fictional database. `qa/business-claims.test.cjs` additionally proves that registration and status-only activation do not confer access to an existing venue, and tests catalog lookup privacy, duplicate handling and multiple location ownership indicators.

These isolated checks establish route behavior. They do not verify a real claimant, send mail, assign production locations, or complete owner review replies, team roles or paid checkout.
