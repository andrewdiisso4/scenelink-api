# Apple authorization capture and revocation candidate

Prepared November 30, 2026, on PR76 `35a63a544d376af27cb91fda16ae39b08764591b`. This is a default-off code contribution. It does not establish a working Apple Services ID, an accepted redirect origin, a deployed key, a running worker, real authorization/revocation, or physical-device acceptance.

## Implemented scope

The browser obtains a five-minute server challenge before making its Apple button ready. The challenge contains a generated nonce and state and is bound to a separate random browser verifier kept in memory. The popup still opens synchronously from the ready button's click. Closing, cancelling, changing accounts, receiving a wrong state, or allowing the challenge to expire cannot exchange an old response. An unavailable challenge endpoint never silently selects legacy mode.

When `APPLE_TOKEN_LIFECYCLE_ENABLED` is explicitly enabled, the server requires migration023, the worker readiness flag and complete signing/encryption configuration. It atomically consumes the challenge, validates Apple's signed identity token, issuer, exact audience, time, verified email and nonce, and checks its `c_hash` against the supplied authorization code. It exchanges that code at the fixed Apple token endpoint using a short-lived ES256 client secret and the exact configured redirect URI. This is the browser hybrid flow; it does not add a native iOS authorization handler.

The server records an authorization intent before exchanging the code. A successful provider response is encrypted and committed before any further asynchronous verification or account authentication. The envelope contains the refresh token and returned signed identity proof. The returned proof must also match the expected subject, nonce and email before attachment. A new account is created only in the attachment transaction; existing accounts are rechecked and locked. Email linking preserves the existing verified-email protection, including a fresh check after the account lock is acquired.

The identity table preserves Google and Apple bindings independently. The legacy `users.oauth_provider/oauth_id` pair remains the compatibility view of the most recent provider. Migration023 preserves known historical pairs with an unbound client identifier. That historical record has no revocation authority. A later successful sign-in binds its own exact client without deleting other provider identities. Identities already overwritten before this migration cannot be reconstructed from this database alone.

Account deletion queues all known authorization obligations in the same transaction as local deletion. The queue and encrypted records survive user cascades. A pending job is not reported as completed revocation. Known historical Apple identities without captured credentials retain the manual instructions, even when the last provider used was Google. The UI keeps pending and manual instructions visible after sign-out and distinguishes them from committed local deletion.

## Configuration and key custody

No real key is generated or provisioned by this change. The configuration owner must choose the approved secret storage, access controls, custody and rotation procedure before enabling the feature. Values must be supplied privately by that mechanism, never committed, printed, pasted into a PR, or passed as command-line arguments.

| Setting | Contract |
| --- | --- |
| `APPLE_TOKEN_LIFECYCLE_ENABLED` | Defaults off. Enables the reviewed server challenge/code-exchange path only when all prerequisites are present. |
| `APPLE_REVOCATION_WORKER_ENABLED` | Defaults off. Explicit readiness/operation decision. Required by capture and by mutating worker commands. A flag alone does not prove a worker schedule exists. |
| `APPLE_CLIENT_ID` or existing `APPLE_SERVICE_ID` | Exact Services ID used by the browser. No permissive audience list or inferred native bundle ID. |
| `APPLE_REDIRECT_URI` | Exact registered HTTPS redirect. No credentials, query, fragment, IP address or localhost. Must match the frontend configuration. |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Approved Apple signing identity and P-256 private key. The generated client secret is ES256 and expires after five minutes. |
| `APPLE_TOKEN_KEY_VERSION` | Active version in the dedicated encryption keyring. |
| `APPLE_TOKEN_KEYS_JSON` | A secret JSON object mapping approved version labels to canonical base64-encoded 32-byte keys. At most eight versions. This is independent of the JWT secret. |
| `APPLE_REVOCATION_DATABASE_URL` | Dedicated explicit operator target. Never inferred from application `DATABASE_URL`. |
| `APPLE_REVOCATION_TLS_MODE` | Certificate verification by default. `disable` is accepted only for literal-loopback fixtures, under the shared target parser. |

AES-256-GCM authenticated data binds the ciphertext to its authorization UUID, account UUID, provider, client identifier and provider subject. A changed binding, missing version, wrong key or tampered envelope fails closed. New captures use the active key version; previously captured data remains decryptable only while its original key remains available. The operator must retain old versions while any attached or pending envelope references them. No bulk key-rewrapping or automatic key deletion is provided.

`migrations/023_apple_authorization_lifecycle.sql` is additive and idempotent on the launch schema. It is excluded from normal startup migration selection. Keep `RUN_ALL_SQL_MIGRATIONS` unset/false unless deliberately applying every optional migration. The frontend is regenerated as a paired release: apply the matching API before its frontend. This change does not apply a migration or deploy anything.

## Bounded operator

The worker never runs in web startup. Use a separately reviewed schedule and prepared environment with no repository/current-directory `.env` file. Do not disable an existing worker merely because new capture is disabled; pending obligations must remain operable.

```sh
node src/operations/apple-revocations.cjs status
node src/operations/apple-revocations.cjs run 20
node src/operations/apple-revocations.cjs resume-configuration 20
```

The optional batch size is 1–100, default 20. `status` reports only aggregate state/error counts and oldest timestamps. It reports unattached captures as well as queued jobs. `run` recovers expired intents and orphaned attachments before claiming work. Claims use `FOR UPDATE SKIP LOCKED` and a fenced 90-second lease; network calls execute after database transactions are committed. A dead process's lease is reclaimable. Stale completion cannot overwrite a newer lease. Provider calls have a 15-second deadline, fixed origin, redirect refusal and bounded JSON responses. Transient failures back off from 30 seconds to one hour.

Only a captured token with verified binding can be revoked. If sign-in's returned-token verification failed transiently after capture, the worker verifies the encrypted signed proof at the trusted receipt time, with the recorded nonce, exact client and subject, before revoking. A malformed or mismatched proof is blocked for review. Expired sign-in proof can establish historical ownership at capture time; it never creates a new session. The actual revoke uses the refresh token and exact configured client. Only Apple's documented HTTP200 response is accepted; an invalid client, timeout or rate limit is not success. Successful completion purges the envelope, account binding, provider subject, nonce and provider client from the authorization row.

`resume-configuration` releases only bounded blocked `configuration_missing` or `key_unavailable` jobs for the selected client and available key versions. It never overrides a subject mismatch, tampered ciphertext or permanently lost exchange response. There is no generic “mark complete,” arbitrary-token revoke or manual database-settlement command.

An exchange can succeed at Apple while its response is permanently lost, or the process can stop before persisting the received response. This distributed boundary cannot be declared complete by a timeout. Its pre-existing durable intent is retained as `exchange_outcome_unknown` for manual/provider reconciliation. No session is granted. The worker cannot invent a refresh token or turn repeated absence into proof of revocation. A late captured response reopens the obligation, including the race where a worker had already read an empty record. The manual path remains necessary for irrecoverable cases.

The deletion response describes obligations at its transaction boundary. There is no public post-logout status endpoint or scoped receipt token in this contribution, so the UI does not promise live progress. Operations must monitor pending age, blocked categories and unknown exchanges and support the remaining user steps. Retention policy, escalation owner and alert schedule must be reviewed before enablement; none is invented by this code.

## Explicitly unfinished gates

1. Approved Apple developer identities, origins and signing configuration; actual browser authorization/code exchange and session behavior on staging.
2. Real staging deletion followed by Apple's confirmed revoke, controlled outage/retry, worker restart and encrypted-payload purge. Injected fixture success is not real-provider acceptance.
3. Signed Apple server notifications, event replay protection and account/session handling. This contribution implements no notification endpoint and makes no claim to accept revocation events from Apple.
4. Native iOS `credentialRevokedNotification`/credential-state handling and physical iPhone/iPad/Safari callback/keyboard/sign-out acceptance.
5. Historical provider links lost before this migration; approved key custody/rotation/retention; a monitored worker with a named operator; settlement of irrecoverable exchange responses.
6. Exact integrated published-source CI and paired hosted acceptance. The existing provider-disabled QA wrapper cannot establish these provider gates.

These boundaries mean the Apple observation is advanced by code, not closed for launch or App Store submission.

## Verification

`qa/apple-provider.test.cjs` checks signing forms, fixed endpoints, token-type compatibility, claim validation, sanitized provider errors, AES-GCM binding/tamper/rotation, and nested request/trace redaction. Existing auth/account-deletion fixtures preserve the disabled legacy behavior. Frontend DOM tests cover challenge preloading, synchronous popup activation, state mismatch, failure without fallback, expiration, cancellation/session ownership and truthful pending/manual deletion instructions.

`qa/apple-revocation-native.cjs` refuses nonempty or non-loopback databases. On an explicitly empty `scenelink_test_apple_revocation` or CI-only `scenelink_test_ci`, it applies migration023 twice and exercises actual PostgreSQL transactions, challenge replay/expiry, c_hash substitution, encrypted capture, provider identity preservation, locked-row verification, deletion rollback, deletion during exchange, late capture, lost COMMIT acknowledgement, lease fencing, retry/backoff, provider proof quarantine and payload purge. Providers are injected and external fetches are refused. The dedicated `apple-revocation` CI matrix entry runs the native suite on PostgreSQL18.3.

The test receipt must retain its zero-external-request/injected-provider qualifier. No actual Apple token or signing key is used in these fixtures.

## Primary protocol references

- [Apple token validation](https://developer.apple.com/documentation/signinwithapplerestapi/generate-and-validate-tokens): single-use code exchange and exact client/redirect inputs.
- [Apple token revocation](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens): refresh-token revoke and HTTP200 meaning, including previously invalid tokens.
- [Apple TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple): secure token capture, legacy manual steps and provider/native notification obligations.
- [Apple JS nonce](https://developer.apple.com/documentation/signinwithapplejs/clientconfigi/nonce) and [state](https://developer.apple.com/documentation/signinwithapplejs/clientconfigi/state): binding the response to the initiated request.
- [OpenID Connect hybrid code validation](https://openid.net/specs/openid-connect-core-1_0.html#HybridCodeValidation): signed c_hash/code binding.
- [Apple environment configuration](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple): registered Services ID, URLs and signing key.
