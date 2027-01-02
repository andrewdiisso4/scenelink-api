-- Reversible address fill (2026-12-30) for Boston discovery rows that had no street
-- address. Each fill uses one City of Boston active food license whose name matches
-- and whose coordinates are within 80 m of the stored pin. Nothing is deleted.
-- REQUIRES a verified backup before production apply.
-- Numbered 068 because main already has 059 and PR #209 claims 060-063.
-- Idempotent: fills only an empty address. Sticky rollback records status rolled_back
-- in field_provenance so a reboot does not fill the address again.
-- Rollback: docs/rollback/068_fill_boston_license_addresses_20261230.sql
-- This migration writes only the empty address; it does not invent hours or pins.

UPDATE venues v SET
  address = d.address,
  field_provenance = COALESCE(v.field_provenance, '{}'::jsonb) || jsonb_build_object(
    'address_fill', jsonb_build_object(
      'status', 'reviewed',
      'rule', 'boston_license_address_fill_20261230',
      'value', d.address,
      'previous', v.address,
      'source_url', 'https://data.boston.gov/dataset/active-food-establishment-licenses',
      'observed_at', '2026-12-30'
    )
  ),
  updated_at = NOW()
FROM (VALUES
  ('01db1b70-0823-4734-8aa5-2ec44dc97376', '89 Charles', '89 Charles', 'Boston'),
  ('5dfee080-ccfe-4d4f-bca6-997474055bf5', 'Annie''s Bakery and Cafe', '753 Broadway', 'Boston'),
  ('ef2d9a88-350c-4383-8b3e-a98226a568f4', 'Applebee''s', '11A Allstate', 'Boston'),
  ('24a2deae-ac90-430f-b180-e6221096ca20', 'Charles Playhouse', '74 Warrenton', 'Boston'),
  ('32283f2e-706a-4b47-be2f-a896cf1c7336', 'Gong Cha', '270 Newbury', 'Boston'),
  ('877d0916-b03b-4147-ad9d-9997b7706b9b', 'Honeygrow', '100 Northern', 'Boston'),
  ('5cf78cef-9b9e-42a8-a648-765c3ea45131', 'International House of Pancakes', '1850 Soldiers Field', 'Boston'),
  ('182d14ab-d487-42ef-a4f2-8a533589e5b2', 'Joey Bats Cafe', '700 Atlantic', 'Boston'),
  ('f72cef2f-9966-43e2-8484-d6fdfe73fc04', 'Kung Fu Tea', '1916B Beacon', 'Boston'),
  ('6e56823c-6bd8-4aa2-8bb7-421c18a6c938', 'Melting Sun', '700 Atlantic', 'Boston'),
  ('647e920a-91c0-4c52-a161-959f0ba0297f', 'Squeeze Juice Co', '401 Park', 'Boston'),
  ('1cd82c5b-fb55-44bf-b1eb-25b86d13a187', 'Sweet BoBa', '9 William C Kelly', 'Boston'),
  ('6579194a-4dd3-4c79-aa69-023b2bdeb432', 'Tbaar', '754 Huntington', 'Boston'),
  ('5ce0b8ff-14d4-4458-9e58-d7de6da4d4b9', 'Tea-Do', '8 Tyler', 'Boston'),
  ('34ad59da-6028-4c70-96e0-d727200d11a4', 'The Daily Catch', '65 Atlantic', 'Boston'),
  ('97c09ae5-e748-454b-8f59-9be6d0da5794', 'Urban Wild', '100 Hood Park', 'Boston'),
  ('53cbd0dd-3449-4b1f-adb2-b5a8d8417dc7', 'Vivi Bubble Tea', '230 Tremont', 'Boston')
) AS d(id, name, address, city)
WHERE v.id::text = d.id
  AND v.name = d.name
  AND v.city = d.city
  AND NULLIF(btrim(COALESCE(v.address, '')), '') IS NULL
  AND COALESCE(v.field_provenance->'address_fill'->>'status','') <> 'rolled_back'
  AND v.is_claimed IS NOT TRUE
  AND v.hidden_at IS NULL;
