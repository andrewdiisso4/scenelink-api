# Physical-device acceptance — interactive core

**Status: NOT RUN.** Use actual iPhone/Safari and Android/Chrome devices.
Desktop emulation and local fixtures do not establish these results.

## Record the tested source and devices

| Field | Record |
| --- | --- |
| Hosted QA origin | `https://scenelink-release-qa-20261123-pr55-sf75.onrender.com` |
| Full QA SHA / deploy ID | NOT RUN |
| Gated `/__acceptance/status` source matches chosen deployment | NOT RUN |
| iPhone model / iOS version / Safari version | NOT RUN |
| Android model / OS version / Chrome version | NOT RUN |
| Tester / date, time and timezone / evidence location | NOT RUN |

Use the [existing secure QA gate](acceptance/README.md), then application sign-in
with separately supplied fictional fixture credentials. The gate grants no
application role. Exclude credentials from evidence. Fixture edits persist;
do not reset accounts to obtain a pass.

## Run on each device

Record PASS or FAIL only after observation, with source, device, reproducible
steps and screenshot/video or measurement evidence. Otherwise retain **NOT RUN**.

| Journey and observable outcome | iPhone / Safari | Android / Chrome |
| --- | --- | --- |
| **Native keyboard and scrolling.** Focus fields, open/dismiss the software keyboard, rotate and scroll long results. Inputs and dialog bottoms remain reachable. Headers, browser chrome and safe-area insets do not cover actions. No trapped scrolling or horizontal overflow. | NOT RUN | NOT RUN |
| **Mobile Save target.** In Explore List, scroll to the first, middle and last cards and tap Save at each position. Check the full unobstructed target measures at least **44 × 44 CSS pixels** on the real device; record the measurement method. Confirm exactly one account-backed action, visible readback after reload, and no accidental card/map action. | NOT RUN | NOT RUN |
| **Explore Map/List and AI search.** Switch views, retain filters, select mapped venues and open unmapped venue details. If QA map tiles are blocked, record fallback only. Verify AI search requires deliberate submission and provider consent, uses only returned catalog venues, and shows an honest unavailable state when the provider is disabled. Verify search-to-Concierge handoff stays an unsent draft. Real provider results require the separate configured-provider gate below. | NOT RUN | NOT RUN |
| **Four filters.** Exercise Cuisine, Vibe, Price and Features individually and together; inspect the resulting server query/readback and loaded-count wording. Test pagination, empty results, clear/reset and browser Back. Features describe listed attributes, not current guarantees. | NOT RUN | NOT RUN |
| **Events.** Use Today, Tomorrow and the calendar; verify Eastern dates, selected-date agenda, retained search and Back. Open venue details and close them; focus returns to the invoking control. Save/change/remove a private RSVP, reload, and verify the same account’s state. A SceneLink RSVP is not admission or booking. | NOT RUN | NOT RUN |
| **Nightlife and Tonight.** Refine categories and filters, open details, save a venue and enter a private plan. Confirm known-data explanations, keyboard/dialog dismissal, persistence and truthful external booking destinations. No booking or invitation is implied by opening a plan. | NOT RUN | NOT RUN |
| **My Lists collaboration.** Create a private collection, add/remove a venue, invite a second fictional account, accept deliberately and verify permitted collaboration. Reload and sign out/in to confirm persistence; switch accounts and verify private data clears. Test loaded-list search and pagination. | NOT RUN | NOT RUN |

## Separate device/provider gates

Real Google/Apple authorization and redirects, rating lookup, email links,
uploads/deletion, external booking completion, installation/offline/cache updates
remain **NOT RUN**. QA disables these external capabilities and service-worker
caching; fallback behavior cannot accept them. Verify separately on the intended
configured origin and physical devices, binding results to their actual source
and configuration.
