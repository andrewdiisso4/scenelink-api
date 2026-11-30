# Boston initial venue publication proposal — 29 November 2026

**Prepared only. This packet has not been imported, previewed against a live database, or published.** It proposes an initial public identity for three venues after the separate inactive-intake step. Source observation is limited to the stated fields; it is not evidence that a venue is open now, has availability, sponsors SceneLink, or has approved a partnership.

| Proposed venue | Exact staged address | Official source checked on 2026-11-29 | Proposed fields |
| --- | --- | --- | --- |
| Comfort Kitchen | 611 Columbia Rd, Dorchester | https://www.comfortkitchenbos.com/ | Name, street address, official website |
| Antico Forno | 93 Salem St, Boston | https://anticofornoboston.com/contact-us/ | Name, street address, official website |
| The Square Root | 2 Corinth St, Boston; official page identifies Roslindale | https://squarerootrozzie.com/ | Name, street address, official website |

The exact `expected_identity` in each row comes from the original inactive packet. The proposal does not relabel its locality, coordinates or category as independently reviewed. Those provider identity fields remain unchanged. The evidence supports the same physical locations, with Dorchester and Roslindale understood as Boston neighborhoods rather than distinct replacement businesses.

## Exact inputs

- Publication: `publication-proposal.json`
- Publication SHA-256: `1cf5286591c2319570d8fcf75c9afc36738214a57d6fccf6eb97f082f2b16a45`
- Inactive packet: `data/venue-intake/boston-20261120`
- Inactive manifest SHA-256: `cbc0d3e4c93748d8feef25ad496e01125494eba15c8c3034e5080cf0aef6b008`
- Exact provider identities: Comfort Kitchen `ff66a46c-9e8c-4d41-be95-6ae5349a14b4`; Antico Forno `c18f54fc-6249-4ff3-b5e5-dbb752cf9f9f`; The Square Root `58ae1d64-1381-4f39-ab48-1200e3000378`.

## Deliberately unknown

Hours and live opening status, phone, photos and photo rights, ratings/reviews, attendance or popularity, pricing, booking links and availability remain unknown. No venue text, logo or photograph is copied into this proposal. No event is created.

Comfort Kitchen publishes distinct cafe, dinner and brunch schedules; they require a separate service-hours review. Antico Forno's current telephone evidence conflicts with older source data, so no telephone number is proposed. The Square Root's clock labels need clarification before a structured schedule is defensible, and recurring entertainment copy does not establish a dated event.

## Next concrete step

1. Review the three original official pages and the identity/evidence JSON. Offline validation checks exact bytes and allowed fields; it does not fetch pages or establish that a source is truthful.
2. On a specifically chosen and independently reviewed target, first complete the separate bounded inactive-intake workflow. The publication operator requires its exact persisted receipt and source snapshots. This packet cannot create venues or adopt unrelated legacy rows.
3. Apply the additive migration 021 deliberately, generate a target-bound publication preview, inspect every before/after change and then use that exact preview digest for publication. Follow `qa/REVIEWED_VENUE_PUBLICATION.md`.

Evidence older than 30 days is rejected before a new publication preview/apply. Refresh the source observations and review new proposal bytes if work moves beyond this window. A prior successful receipt can still be replayed without writes after that window; a retry is not a current verification claim.

This three-venue slice is an operator and factual-data milestone. It is not a sufficiently broad Greater Boston discovery catalog or a launch-readiness claim.
