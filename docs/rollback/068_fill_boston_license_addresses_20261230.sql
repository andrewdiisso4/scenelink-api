-- Sticky rollback for migrations/068_fill_boston_license_addresses_20261230.sql
-- Restores the previous empty address and marks the fill rolled_back so reboot does not refill it.
UPDATE venues
SET address = NULLIF(field_provenance->'address_fill'->>'previous', ''),
    field_provenance = COALESCE(field_provenance, '{}'::jsonb) || jsonb_build_object(
      'address_fill', COALESCE(field_provenance->'address_fill', '{}'::jsonb) || jsonb_build_object(
        'status', 'rolled_back',
        'rolled_back_at', NOW()
      )
    ),
    updated_at = NOW()
WHERE field_provenance->'address_fill'->>'rule' = 'boston_license_address_fill_20261230'
  AND field_provenance->'address_fill'->>'status' = 'reviewed'
  AND address = field_provenance->'address_fill'->>'value';
