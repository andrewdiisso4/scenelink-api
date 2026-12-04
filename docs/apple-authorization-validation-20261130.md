# Apple authorization implementation validation — November 30, 2026

This receipt covers the default-off Apple authorization contribution based on PR76 commit `35a63a544d376af27cb91fda16ae39b08764591b`. It is local source validation with fictional identities, ephemeral fixture keys and injected providers. It is not a receipt for a deployed Apple flow or for production authorization revocation.

## Final checks

| Check | Result | Scope |
| --- | --- | --- |
| Backend source syntax, `npm run check` | Passed | All JavaScript/CJS/MJS files selected by the repository check script. |
| Full backend regressions, `node --test --test-concurrency=2 qa/*.test.cjs qa/*.test.mjs` | 365 passed; 1 skipped; 0 failed; 366 total | Includes the seven new provider, encryption and privacy tests and existing legacy auth/deletion regressions. |
| Full frontend regressions, `npm test --prefix web` | 895 passed; 0 failed | Includes server-challenge preparation, synchronous Apple popup activation, state/expiry/cancellation handling and truthful account-deletion status. |
| Canonical social regressions, `npm run test:social --prefix web` | 40 passed; 0 failed | Existing collaboration regression suite. |
| Native Apple lifecycle, `node qa/apple-revocation-native.cjs` | 19 passed; 0 failed | PostgreSQL18.3, explicitly empty fixture database, migration applied twice, injected provider, zero external requests. Count includes the parent test and 18 nested cases. |
| Generated frontend manifest | 476 of 476 SHA-256 entries match | All files in `web/frontend-evidence/candidate-sha256.json` rehashed against `web/frontend`. |
| Whitespace validation, `git diff --check` | Passed | Source, tests, documentation and regenerated frontend. |

The backend suite's skipped case is the existing native whole-database guard test, which requires its separately configured native fixture environment. This receipt does not turn that skip into a pass. The frontend suite exits successfully but emits `MutationObserver` teardown diagnostics from the unchanged visual-refresh test harness; a passing DOM suite is not evidence of browser/device acceptance.

The frontend was regenerated with `SOURCE_DATE_EPOCH=1796060460 python web/frontend-tools/finalize.py`. Its revision is `connected-20261130-apple-lifecycle`. The resulting HTML, bundle, service worker, version metadata and complete asset manifest are included together.

## Findings addressed before the final runs

Independent review identified and the implementation corrected the following cases:

- A worker that read a missing credential while a late token capture committed could leave a recoverable job blocked. Completion now checks the newly locked authorization row and returns that job to pending.
- Apple token responses can spell the bearer token type in different letter cases. The adapter accepts a case-insensitive bearer value while preserving type/shape checks.
- A received refresh token could be lost while asynchronous returned-token verification failed. The response is now encrypted and committed first, with historical proof and trusted receipt time. A quarantined token is never attached to a session; its worker must verify ownership before revocation.
- The hybrid authorization code is bound to the signed incoming identity token by checking `c_hash` before exchange.
- JWKS service, transport and throttle errors remain retryable provider outages instead of becoming permanent identity mismatches.
- Linking an identity by email now rechecks the locked account's verification state after waiting for its row lock.
- Privacy filtering now removes free-form trace descriptions and request bodies, and replaces a bounded or cyclic subtree rather than leaving deeper credentials untouched.

The independent reviewer reran the new provider/privacy suite and the native PostgreSQL suite, including the locked-row case and an independent late-capture interleaving. The final review reported no unresolved blocking finding in the reviewed lifecycle, provider, linking, worker or privacy code. That is a bounded code review conclusion, not provider acceptance.

The first full frontend run exposed an outdated guest-save assertion: opening sign-in now legitimately creates a short-lived server challenge. The fixture now explicitly accepts and validates only that auth-challenge POST while continuing to reject favorite/list/account/provider-token writes. The complete frontend suite then passed. An initial full backend run under simultaneous full-suite load ended one test-file process without an assertion detail; the complete unchanged backend suite subsequently passed with test concurrency bounded to two. No root cause beyond that observed process outcome is claimed.

## Reviewed runtime fingerprints

These hashes identify the reviewed runtime files and deliberate migration. The containing Git commit identifies the full source and generated asset set.

| File | SHA-256 |
| --- | --- |
| `src/services/apple-lifecycle.js` | `192febee71912a3b7adfcad36db6effff0a9941402e221f4019811b3ce9f20f6` |
| `src/services/apple-provider.js` | `ba5646ce44d5e012d6107933c1648a39cd43eadc23fcbc583ff379de6251e312` |
| `src/services/oauth-linked-identities.js` | `fc6b47f5782dabfe57071b5777abb2be2eaa11362d7eab617b036ca9f12adc28` |
| `src/services/telemetry-privacy.js` | `03d0ab2b8b6a3058b28483cf468afe1f1264ca9730d731be3db01182b1f43ebd` |
| `migrations/023_apple_authorization_lifecycle.sql` | `3042a1ff6a78a5d888259eab0817b92919cf2adf88835b636a50271b7509e92e` |

## Acceptance remains open

Both Apple lifecycle and worker flags remain off by default. Migration023 is additive, idempotent and deliberately excluded from ordinary startup migration selection. No real Apple key was provisioned; no migration, worker schedule, deployment or provider request was performed for this receipt.

The [operations runbook](apple-authorization-operations.md) defines prerequisites and explicitly leaves real configured-origin Apple authorization, deletion/revoke/retry/purge acceptance, signed server notifications, native credential-state handling, physical-device testing, approved key custody/retention, monitored worker operation and irrecoverable exchange reconciliation unfinished. Historical identities already overwritten before migration cannot be reconstructed by this contribution. The legacy/manual fallback remains necessary where no usable token has been captured.

The final integrated candidate still needs its own source CI and paired hosted acceptance after composition with other release changes. This local receipt does not authorize or establish production promotion.
