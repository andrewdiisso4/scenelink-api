-- Reviewed duplicate suppression (2026-12-30). Reversible. Nothing is deleted.
-- REQUIRES a verified backup / PITR restore point BEFORE this migration is applied
-- on production. Do not merge or deploy until that backup is confirmed.
--
-- Uses the existing duplicate_of + duplicate_review workflow: discovery lists and
-- the venue sitemap hide a reviewed alias, while the alias ID/slug, favorites,
-- lists, plans, reviews, events and source links stay on their original rows.
-- Direct venue pages remain readable for old links.
--
-- Each pair is one legacy source=osm row and one source=openstreetmap row for the
-- same OSM node, same stored name/address/city, neither claimed. Identity is
-- re-checked at apply time; drift skips that pair. Claimed rows are never changed.
-- Canonical is the listing discovery already shows today.
--
-- Rollback (after backup):
--   UPDATE venues SET duplicate_of = NULL, duplicate_review = '{}'::jsonb, updated_at = NOW()
--   WHERE duplicate_review->>'rule' = 'reviewed_osm_openstreetmap_twin_20261230';

ALTER TABLE venues ADD COLUMN IF NOT EXISTS duplicate_of UUID;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS duplicate_review JSONB NOT NULL DEFAULT '{}';

UPDATE venues alias SET
  duplicate_of = canon.id,
  duplicate_review = jsonb_build_object(
    'status', 'reviewed_duplicate',
    'rule', 'reviewed_osm_openstreetmap_twin_20261230',
    'canonical_id', canon.id::text,
    'alias_identity', jsonb_build_object('name', alias.name, 'address', alias.address, 'city', alias.city),
    'canonical_identity', jsonb_build_object('name', canon.name, 'address', canon.address, 'city', canon.city),
    'source_url', d.source_url,
    'observed_at', '2026-12-30',
    'note', 'Same OSM node ingested once as source osm and once as source openstreetmap; operator or license evidence confirms the branch.'
  ),
  updated_at = NOW()
FROM (VALUES
  ('b1f68f51-c953-46d2-8810-c51bab2cb85a', '74574ecf-b28e-4e5c-a1d5-b94546190540', 'Blu', '4 Avery Street', 'Boston', 'https://www.blurestaurant.com/'),
  ('9303ec20-c024-491f-bf53-e7bcd9d6df52', '4f5d3b1b-2a85-4ec9-a5bf-3f139ada4d97', 'Coffee Turco', '483 Cambridge Street', 'Boston', 'https://www.bu.edu/articles/2025/getting-to-know-your-neighborhood-allston/'),
  ('c2174641-3b7a-4e9f-b903-327b49ff71ec', '10c67cc3-e220-458c-8f94-8af7dcadeebb', 'Howl at the Moon', '184 High Street', 'Boston', 'https://home.howlatthemoon.com/boston/'),
  ('b6cfcdb4-0dce-42a5-9cf0-3005fb7fc4b6', '8f6d7f8e-4e1b-48b8-9325-1580ccb91b90', 'JJ Foleys Bar & Grille', '21 Kingston Street', 'Boston', 'https://www.downtownboston.org/business/j-j-foleys-bar-grille/'),
  ('160201fd-26ad-4509-a316-7234a703dff7', 'e0399fee-5982-407a-ac2c-5310cf97fba5', 'LimeRed Teahouse', '1092 Commonwealth Avenue', 'Boston', 'https://www.limeredteahouse.com/locations/'),
  ('9ad4ffdf-fe20-42f2-85b8-fa9e24f5d5f5', 'b2d6ffef-b59c-4ecd-b898-eb8c73120bb1', 'Polcari''s Coffee', '105 Salem Street', 'Boston', 'https://polcariscoffee.com/contact-us/'),
  ('b58c0e36-1be6-4739-967b-623d7edb47cf', 'bfa4ab1a-925f-474b-a779-df2ff664fd2d', 'Reunion Cafe', '75 West Broadway', 'Boston', 'https://www.reunionsouthboston.com/'),
  ('9a3cf7fa-0cdb-4639-8008-52cda584208a', '1c85b58e-3e07-4f2a-a9ac-6cf3c493f0b6', 'Sauciety', '425 Summer Street', 'Boston', 'https://www.marriott.com/en-us/hotels/bosow-the-westin-boston-seaport-district/dining/'),
  ('b3461f46-ed80-466f-8b8c-548f75451bbf', '85c299b1-bb75-4889-a392-134f555610e7', 'The Avenue', '1249 Commonwealth Avenue', 'Boston', 'https://www.avenuebar.com/location/the-avenue-bar-and-grill/'),
  ('4821b17d-001d-4e5a-b9bc-ff03fc9ccb55', '8691a4af-0b3f-4522-800a-b9ce78e2810f', 'The Galley Diner', '11 P Street', 'Boston', 'https://thegalleydiner.com/contact/'),
  ('86affc1a-bf7f-418b-8c23-d6849c5f9459', '22254636-3c11-4c66-b202-607de4bed8e4', 'Beehive', '541 Tremont Street', 'Boston', 'https://www.beehiveboston.com/'),
  ('2f4e6d65-bb39-452c-a2a7-4a09161db141', '0921c8dc-a46a-4bb8-b24d-c2b32ffa1179', 'Blunch', '59 East Springfield Street', 'Boston', 'https://www.eatblunch.com/'),
  ('bb2e1c74-7c3a-48ed-89e5-e15c9315eda9', '69271006-6ef0-47de-b288-3f08d2406f38', 'Cafe 26', '26 Temple Place', 'Boston', 'https://cafetwentysix.com/page/visit'),
  ('1baad303-2961-4889-bc37-6f536a188779', '7a785291-5a89-44e2-80fb-8ca7a6b5374c', 'M.J. O''Connor''s', '425 Summer Street', 'Boston', 'https://www.mjoconnors.com/location/mj-oconnors-seaport/'),
  ('492073f0-0b82-4b95-938e-ca97bce73404', '9ee267b2-0c72-4980-9689-4bcfa02a4d6a', 'Quattro', '264-266 Hanover Street', 'Boston', 'https://depasqualeventures.com/location/quattro/'),
  ('0a8e233f-f5d9-44d8-b3eb-2221a9351138', 'ce12eb8c-7004-4d55-aa4d-40b2fe67bce0', 'Sam LaGrassa''s', '44 Province Street', 'Boston', 'https://samlagrassas.com/contact-us/'),
  ('2d5fcd57-ceab-4a66-9611-0ef41d7cb09d', '64e348e2-56f2-4b7a-bc15-00ce300b6e3e', 'South End Buttery', '314 Shawmut Avenue', 'Boston', 'https://www.southendbuttery.com/'),
  ('0163b5b0-5f0a-45bb-a590-72c5bd1209ba', 'e77fa1bd-7c65-43da-9f4f-053957433141', 'Yankee Lobster Eatery', '300 Northern Avenue', 'Boston', 'https://yankeelobstercompany.com/contact/'),
  ('73eb408c-c96b-47b5-8420-3c6fada36c83', '5ab7c86f-0246-4105-9ece-22b754022da7', 'Bonne Chance Cafè', '77 Canal Street', 'Boston', 'https://www.bonnechancecafe77.com/'),
  ('8c2d6994-6c47-47d8-8084-2b9c71a093ad', '3350af2a-cdf9-4c68-9973-3783ffeb9f97', 'Brown Sugar Cafe', '1033 Commonwealth Avenue', 'Boston', 'https://www.brownsugarcafe.com/')
) AS d(alias_id, canonical_id, name, address, city, source_url)
JOIN venues canon ON canon.id::text = d.canonical_id
WHERE alias.id::text = d.alias_id
  AND alias.id <> canon.id
  AND alias.duplicate_of IS NULL
  AND canon.duplicate_of IS NULL
  AND alias.is_claimed IS NOT TRUE
  AND canon.is_claimed IS NOT TRUE
  AND alias.hidden_at IS NULL
  AND canon.hidden_at IS NULL
  AND alias.is_active IS TRUE
  AND canon.is_active IS TRUE
  AND alias.name = d.name AND canon.name = d.name
  AND alias.address = d.address AND canon.address = d.address
  AND alias.city = d.city AND canon.city = d.city
  AND NOT EXISTS (SELECT 1 FROM venues other WHERE other.duplicate_of = alias.id);
