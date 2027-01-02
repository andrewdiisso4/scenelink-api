-- Reviewed duplicate suppression (2026-12-30) for two same-name, same-address pairs
-- whose pins were kilometres apart. Census geocoder confirmed which pin matches
-- the stored street address. Nothing is deleted. Alias IDs stay readable.
-- REQUIRES a verified backup before production apply.
-- Numbered 067 because main already has 059 and PR #209 claims 060-063.
-- Idempotent and sticky: skips rows already reviewed or rolled back.
-- Rollback: docs/rollback/067_reviewed_pin_duplicates_20261230.sql

UPDATE venues alias SET
  duplicate_of = canon.id,
  duplicate_review = jsonb_build_object(
    'status', 'reviewed_duplicate',
    'rule', 'reviewed_far_pin_twin_20261230',
    'canonical_id', canon.id::text,
    'alias_identity', jsonb_build_object('name', alias.name, 'address', alias.address, 'city', alias.city),
    'canonical_identity', jsonb_build_object('name', canon.name, 'address', canon.address, 'city', canon.city),
    'source_url', d.source_url,
    'observed_at', '2026-12-30',
    'note', d.note
  ),
  updated_at = NOW()
FROM (VALUES
  ('15c40719-dd8c-47d1-9f88-25a4d0e1f2ea', 'b31ac42d-df33-414c-83af-a8a901cd0c24', 'Viko''s Pizza & Grill', '855 River St', 'Boston',
   'https://vikospizzagrill.com/', 'Operator lists 855 River St; Census geocode matches the canonical pin within 23 m.'),
  ('eafed4a9-ad7f-4896-9a62-db868f449310', '22cc3291-bda2-4483-af86-d33bdd70811b', 'Irie Jamaican Style Restaurant', '1450 Dorchester Ave', 'Boston',
   'https://geocoding.geo.census.gov/geocoder/locations/address?street=1450+Dorchester+Ave&city=Boston&state=MA&benchmark=Public_AR_Current&format=json',
   'Same stored name and address; Census geocode matches the canonical pin within 7 m. The alias pin is 891 m away.')
) AS d(alias_id, canonical_id, name, address, city, source_url, note)
JOIN venues canon ON canon.id::text = d.canonical_id
WHERE alias.id::text = d.alias_id
  AND alias.id <> canon.id
  AND alias.duplicate_of IS NULL
  AND COALESCE(alias.duplicate_review->>'status','') NOT IN ('reviewed_duplicate','rolled_back')
  AND canon.duplicate_of IS NULL
  AND alias.is_claimed IS NOT TRUE
  AND canon.is_claimed IS NOT TRUE
  AND alias.hidden_at IS NULL
  AND canon.hidden_at IS NULL
  AND alias.name = d.name AND canon.name = d.name
  AND alias.address = d.address AND canon.address = d.address
  AND alias.city = d.city AND canon.city = d.city;
