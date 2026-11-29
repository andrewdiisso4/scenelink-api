# SceneLink paired private acceptance

This QA candidate combines PR #65's exact private group-plan feature with PR #64's isolated verification wrapper. The wrapper is for an existing dedicated, access-gated test service, not production. A successful check here does not promote the app or authorize any mail, OAuth, model, media, or import call.

- Deploy the exact tested source to the existing isolated service using the guarded start command. Let default boot verify migration 020 before serving the paired same-origin frontend. Keep automatic deploys off and the one-inbox mail switch **off** during the group flow. Do not replace the Render branch, change billing, or use the Netlify preview that proxies to production.
- With fictional signed-in accounts, open your own saved itinerary, preview the copy, then explicitly create the private group plan. Retry to verify the same room opens. Confirm the original is unchanged, private notes are absent, and no invitation or reservation was created.
- Explicitly invite the second fictional account. Verify it cannot open the room before accepting, can reopen after logout and sign-in, and can vote. Confirm the first account reads that vote back. For device QA, repeat on the physical iPhone; an isolated server smoke does not certify mobile UI.
- Only after specific secure setup for the independent inbox test, follow the existing `VERIFICATION_CANARY.md` for at most one authorized send. Do not use production keys or enable anything as part of this PR.

`qa/acceptance/native-smoke.cjs` now exercises the paired page asset and both roles through the true private HTTP gate on fresh native PostgreSQL. It leaves provider flags off, proves changes persist across restart, and passes through the expected fixture account boundaries. It is not a substitute for hosted interactive browser and device verification.
