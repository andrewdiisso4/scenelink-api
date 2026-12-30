# Venue identity and legitimacy review — 30 Dec 2026

Read-only review of the live public catalog at Launch v10 (`9b1694d`). Production was not written. This note is the operator review list. The raw owner packet is not in the repository.

Health on 30 Dec 2026: `venue_count` 7073. Public discovery list: 6408 venues. Difference is hidden, inactive, closed, or otherwise unavailable rows.

## How much was verified

| Scope | Count | Method |
| --- | --- | --- |
| Public discovery catalog screened automatically | 6408 | Read-only `GET /api/venues` pages |
| Boston discovery rows joined to City licenses | 3259 | Address number + street + fuzzy name |
| Boston rows matched to an active food license | 1075 | Not proof the listing is current; a match only lowers closure priority |
| Boston rows matched only to an inactive license | 552 | Priority list, not closure proof. Inactive history includes renewals and name changes |
| Boston rows with no license match | 1562 | Includes bars, cafes without a food license, and name mismatches |
| Boston rows with no street address | 70 | 17 high-confidence license fills prepared; 53 still unresolved |
| Visible venues collected from Home, Explore, Nightlife, Tonight, 52 neighborhood pages, and top searches | 1780 | Read-only public GETs |
| Visible-venue websites fetched | 399 | Polite GET. 403, timeout, and SSL failure are not closure evidence |
| Listings individually judged for close, replace, pin, or address | 40+ | Closures, far-pin pairs, and address fills below |
| City of Boston active food licenses | 3369 | Analyze Boston datastore |
| Distinct inactive license name/address rows from inspections | 6967 | `licstatus = Inactive`; no separate inactive dataset exists |

Automatic screening is not the same as visiting each venue. The 6408 rows were screened for duplicate keys, missing coordinates, missing addresses, placeholder-like names, and out-of-area pins. The 1780 visible venues were collected and website-checked where a URL was stored. They were not each visited in person.

### Website handling

A dead, parked, or hijacked website is not treated as a closed venue. Safe handling: keep the listing if the business is otherwise legitimate, and stop publishing the outbound website only after two checks show the page is spam, parked, or hijacked. A 403 or timeout is left alone. This pass found no confirmed hijacked domain among the 399 visible websites that returned a page. Blu’s stored site previously showed gambling spam mixed with restaurant text; that stays on the review list and was not auto-cleared. Cafe Angelinos’ stored domain now shows a Namecheap expiry page; that is a review item, not a closure.

## Confirmed duplicates prepared for suppression (20)

These are one legacy `osm` row and one `openstreetmap` row for the same OSM node, same stored name, address and city, neither claimed. Discovery already shows one of the two. Migration `059` records the reviewed `duplicate_of` link so the sitemap and discovery stay on one listing. Alias IDs and old URLs stay readable. Saved references are not rewritten.

Canonical is the listing discovery already shows.

1. Beehive — keep `beehive-rpues`; alias `beehive-5029868021` (Dec 29 snapshot: one favorite on the numeric slug; that ID still opens)
2. Blu — `blu-xgf6f` / `blu-2469567948`
3. Blunch — `blunch-4704809489` / `blunch-k0mhl`
4. Cafe 26 — `cafe-26-5398657321` / `cafe-26-ansf1`
5. Coffee Turco — `coffee-turco-9826872523` / `coffee-turco-af173`
6. Howl at the Moon — `howl-at-the-moon-2182381076` / `howl-at-the-moon-fe5ck`
7. JJ Foleys Bar & Grille — `jj-foleys-bar-grille-15q15` / `jj-foleys-bar-grille-4739810321`
8. LimeRed Teahouse — `limered-teahouse-u1chb` / `limered-teahouse-9349874899`
9. Polcari's Coffee — `polcaris-coffee-4622804589` / `polcaris-coffee-8gcvw`
10. Reunion Cafe — `reunion-cafe-4704784090` / `reunion-cafe-qyo60`
11. Sauciety — `sauciety-1712229689` / `sauciety-r5714`
12. The Avenue — `the-avenue-8gmpm` / `the-avenue-4727366613`
13. The Galley Diner — `the-galley-diner-2215075676` / `the-galley-diner-e8prk`
14. M.J. O'Connor's — `mj-oconnors-1712229701` / `m-j-oconnors-fl6jd`
15. Quattro — `quattro-870648662` / `quattro-0e6q0`
16. Sam LaGrassa's — `sam-lagrassas-4704794990` / `sam-lagrassas-fz0cp`
17. South End Buttery — `south-end-buttery-1707399374` / `south-end-buttery-aephc`
18. Yankee Lobster Eatery — `yankee-lobster-eatery-2959118119` / `yankee-lobster-eatery-0ubuq`
19. Bonne Chance Cafè — `bonne-chance-caf-41fpj` / `bonne-chance-caf-4840220309`
20. Brown Sugar Cafe — `brown-sugar-cafe-3445730526` / `brown-sugar-cafe-jqlap`

Yankee Lobster operator page lists both ZIP 02127 and 02210. Street address matches. ZIP can be corrected later; it does not split the branch.

## Held for Andrew — no automatic change

### Claimed
- **The Broadway**, 726 E Broadway. Claimed curated row `the-broadway-5j295q` has no coordinates. Unclaimed overture twin `the-broadway-boston-6cbb48` still appears beside it in search. Operator page confirms 726 E Broadway. Boston license lists The Broadway Restaurant at 732 Broadway. Do not auto-change a claimed venue.

### Tenant change
- **Gennaro's** `gennaros-rh5bl` and `gennaros-1712229694` at 5 North Square. Operator site is now Ciao Roma. SceneLink already lists `ciao-roma-boston-ee0846`. Boston license: Ciao Roma, 5 North, Active. Gennaro license search: 0. Do not move reviews, photos or history onto Ciao Roma. Separate guarded hide of the old tenant only after Andrew confirms.

### Address conflict
- **The Well**, stored 1-1A State Street. Operator State Street page says 212 Washington Street. Boston licenses show The Well at 78 Tremont and East Boston, not State Street. Do not combine other Well branches.

### Weaker duplicate evidence
Hold these. Same stored name is not enough when pins are far apart, websites differ, or current operation was not confirmed.

- Pokemoto Somerville, The Port Cafe, Sand Bar Revere Beach, Singh's Roti Shop, Taco Loco Somerville, Koshari Mama, Dhaba Punjabi, The Pearl
- City Tap, Model Cafe, Mother Anna's, Rhett's (BU dining URL returned 404), The Grand Boston, Roxanne's
- Vintage Lounge: stored 80 Broad Street; operator site says 72 Broad Street
- Starbucks Terminal C Gate 10 vs Gate 28 — distinct stores
- Abbott's Frozen Custard Needham, Unos Braintree, Taqueria Tapatio, The House of Kebab
- Cafe Angelinos, Viko's Pizza, Little Pecan Bistro, Legal Sea Foods Downtown Crossing, Irie Jamaican — same stored address but pins hundreds of metres to kilometres apart; one pin is likely wrong

Discovery still shows both rows for The Broadway, Cafe Angelinos, Viko's, Little Pecan and Legal Sea Foods because the read-time deduper requires nearby pins or a missing coordinate on one side.

## Closed or replaced — hide prepared (2)

Migration `060` hides these from discovery. Rows stay. Claimed rows are skipped.

- ArcLight Cinema, 60 Causeway Street, `arclight-cinema-boston-pfxw5`. Boston.com 14 Apr 2021: will not reopen. Boston Globe 16 Nov 2023: AMC Causeway 13 opened in that space. AMC Causeway is not currently a separate SceneLink listing.
- Via Lago (Closed), 1845 Massachusetts Avenue, Lexington, `via-lago-closed-lexington-12ba5d`. Lexington Observer 14 May 2025: closing end of May 2025.

## Other sweep findings — review, do not auto-hide

- blu Boston still has an active city license and operator address 4 Avery, but the homepage also contains gambling spam. Review the website; do not treat the restaurant as closed.
- The Broadway operator page mixes in unrelated “Mercantile” / Worcester copy. Claimed; hold.
- `stetson-west-residence-hall-boston-c4d5cf` is a residence hall, not a restaurant. Nearby dining rows exist. Review before hiding.
- 70 Boston discovery rows have no street address. 1 discovery row has no coordinates (the claimed Broadway row).
- Names containing “Test Kitchen” are real businesses (Bon Me, Lotus, Legal Test Kitchen), not QA fixtures.
- Airport lounges, theatres and campus dining appear in the catalog. Left unchanged.
- No discovery pin fell outside a Greater Boston bounding box.

## Why the osm / openstreetmap twins exist

Confirmed, not a hypothesis: each priority twin is one `source='osm'` row whose slug ends in the OSM node id, plus one `source='openstreetmap'` row. Expansion matching looked up `venue_source_links` as `openstreetmap:node/<id>` and did not treat legacy `osm` slugs, `place_id` `osm:<id>`, or source `osm` as the same object. A later OpenStreetMap ingest could insert a second row. The matcher now keys those identities together.

## Production dependencies not re-queried

This review could not open production PostgreSQL. Foreign-key counts from the 29 Dec read-only snapshot were not repeated. JSON/text/external references were not scanned. Suppression does not rewrite those references. Direct alias pages stay up so old links still work.

## Apply and rollback

Do not apply on production without a verified backup.

## Additional confirmed hides (migration 061)

- Sweet Cheeks Q and Fool’s Errand — Boston.com and NBC Boston
- The Pearl, both South Bay rows at 20b District Ave — Boston.com and Boston Globe. The Pearl Boston Landing stays listed
- The Butcher Shop, Drink, Sportello — operator page marks them permanently closed; Axios reported the 2024 closures
- Boston Chops South End — Eater Boston January 2026 and the earlier Boston 25 report that both locations closed

B&G Oysters stays visible. Universal Hub reported the 2024 flood closure, but the operator overview page still presents B&G as a current restaurant.

## Additional duplicate suppression (migration 062)

- Viko’s Pizza & Grill — keep `vikos-pizza-and-grill-boston-140273` (Census pin within 23 m of 855 River St). Alias `vikos-pizza-and-grill-boston-6cdef4` is 2.2 km away. Operator site confirms 855 River St.
- Irie Jamaican Style Restaurant — keep `irie-jamaican-style-restaurant-boston-f0087d` (Census pin within 7 m of 1450 Dorchester Ave). Alias pin is 891 m away.

Still held: Cafe Angelinos (domain expired; one pin matches Census), Little Pecan (two different Boston streets numbered 296 Washington), Legal Sea Foods (names differ; downtown pin matches the official 558 Washington St location).

## Address fills (migration 063)

17 Boston rows with an empty address received the street from one active food license within 80 m: 89 Charles, Annie’s Bakery and Cafe, Applebee’s, Charles Playhouse, Gong Cha, Honeygrow, International House of Pancakes, Joey Bats Cafe, Kung Fu Tea, Melting Sun, Squeeze Juice Co, Sweet BoBa, Tbaar, Tea-Do, The Daily Catch, Urban Wild, Vivi Bubble Tea. The other 53 no-address rows stay unchanged, including a false Finch / Bulfinch match that was rejected.

## Saved references on an alias

A favorite stays on the alias venue id. `GET /api/favorites` now also returns `canonical_id` and `canonical_slug` for a reviewed alias. The canonical page treats that favorite as saved, and unsaving from the canonical page deletes the alias favorite. The stored favorite row is not rewritten.

## Migration number risk

Other agents may add migrations numbered 059 or 060. This branch already uses 059 and 060. Later files on this branch are 061, 062, and 063. If another branch lands a different 059 or 060 first, startup will skip or conflict on the filename and this branch must be renumbered before deploy.

After backend deploy, migrations 059 through 063 run at startup if identity still matches.

Rollback duplicates:

```sql
UPDATE venues
SET duplicate_of = NULL, duplicate_review = '{}'::jsonb, updated_at = NOW()
WHERE duplicate_review->>'rule' = 'reviewed_osm_openstreetmap_twin_20261230';
```

Rollback hides:

```sql
UPDATE venues
SET hidden_at = NULL
WHERE id IN (
  'c086e243-8196-4d18-8075-aa5d1c5f433a',
  'f798afee-6020-40ce-b334-ae40fa582d10'
);
```

Keep `hidden_reason` so a reboot does not hide them again.
