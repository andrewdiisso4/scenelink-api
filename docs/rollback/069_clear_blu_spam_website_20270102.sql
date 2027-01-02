-- Sticky rollback for migrations/069_clear_blu_spam_website_20270102.sql
-- Restores the previous website only when this migration cleared it.
UPDATE venues
SET website = field_provenance->'website_clear'->>'previous',
    field_provenance = COALESCE(field_provenance, '{}'::jsonb) || jsonb_build_object(
      'website_clear', COALESCE(field_provenance->'website_clear', '{}'::jsonb) || jsonb_build_object(
        'status', 'rolled_back',
        'rolled_back_at', NOW()
      )
    ),
    updated_at = NOW()
WHERE field_provenance->'website_clear'->>'rule' = 'blu_spam_website_cleared_20270102'
  AND field_provenance->'website_clear'->>'status' = 'reviewed'
  AND website IS NULL
  AND id IN (
    '74574ecf-b28e-4e5c-a1d5-b94546190540',
    'b1f68f51-c953-46d2-8810-c51bab2cb85a'
  );
