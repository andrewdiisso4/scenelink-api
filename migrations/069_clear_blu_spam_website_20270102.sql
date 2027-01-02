-- Clear the hijacked Blu website (2027-01-02). The restaurant stays listed.
-- REQUIRES a verified backup before production apply.
-- Numbered 069 because main already has 059 and PR #209 claims 060-063.
-- Live check on 2 Jan 2027: https://www.blurestaurant.com/ still mixes restaurant
-- copy with gambling spam (1xbet, casino, slots). Boston active license: Blu, 4 Avery.
-- Public API currently returns no website for either Blu row; this clears the stored
-- URL only when it is still the blurestaurant.com host. Nothing is deleted.
-- Idempotent and sticky: skips a row whose website_clear status is rolled_back.
-- Rollback: docs/rollback/069_clear_blu_spam_website_20270102.sql

UPDATE venues v SET
  website = NULL,
  field_provenance = COALESCE(v.field_provenance, '{}'::jsonb) || jsonb_build_object(
    'website_clear', jsonb_build_object(
      'status', 'reviewed',
      'rule', 'blu_spam_website_cleared_20270102',
      'previous', v.website,
      'source_url', 'https://www.blurestaurant.com/',
      'observed_at', '2027-01-02',
      'note', 'Homepage contains gambling spam. Venue remains listed; outbound website withheld.'
    )
  ),
  updated_at = NOW()
WHERE v.id IN (
    '74574ecf-b28e-4e5c-a1d5-b94546190540',
    'b1f68f51-c953-46d2-8810-c51bab2cb85a'
  )
  AND v.name = 'Blu'
  AND v.address = '4 Avery Street'
  AND v.city = 'Boston'
  AND v.is_claimed IS NOT TRUE
  AND v.website IS NOT NULL
  AND v.website ~* '^https?://(www\.)?blurestaurant\.com(/|$)'
  AND COALESCE(v.field_provenance->'website_clear'->>'status','') <> 'rolled_back';
