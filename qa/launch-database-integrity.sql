-- Aggregate-only SceneLink diagnostic. One SELECT; no data mutations or extensions.
-- Run in a read-only transaction on the authorized target. Do not expose this as an API.
WITH
current_boston_day AS (SELECT (current_timestamp AT TIME ZONE 'America/New_York')::date AS day),
eligible_accounts AS (
  SELECT id, email, verified_email, email_verified_at FROM public.users
  WHERE is_active IS TRUE AND is_suspended IS NOT TRUE
),
business_links AS (
  SELECT id AS business_id, venue_id FROM public.business_users WHERE venue_id IS NOT NULL
  UNION SELECT business_user_id, venue_id FROM public.business_venues
),
public_catalog AS (
  SELECT id, name, address, city, state, lat, lng, has_real_photo, needs_manual_review
  FROM public.venues
  WHERE is_active IS TRUE AND COALESCE(business_status,'') NOT ILIKE 'CLOSED%'
    AND lower(COALESCE(business_status,'')) NOT IN ('temporarily_closed','permanently_closed')
),
current_reviewed_events AS (
  SELECT e.id, e.venue_id FROM public.events e CROSS JOIN current_boston_day d
  WHERE e.is_active IS TRUE AND e.source_review_status = 'reviewed' AND e.source_reviewed_at IS NOT NULL
    AND e.source IN ('official_venue','organizer','ticketmaster','eventbrite')
    AND e.source_url ~ '^https://[^[:space:]]+$' AND e.date IS NOT NULL
    -- Match the default public event list, discovery search and new RSVP rule.
    -- The current product selects upcoming start dates, not ongoing end dates.
    AND e.date >= d.day
    AND (e.venue_id IS NULL OR EXISTS (SELECT 1 FROM public_catalog v WHERE v.id=e.venue_id))
),
metrics(domain, metric, classification, observed) AS (
  SELECT 'accounts','active_accounts','inventory',count(*) FROM eligible_accounts
  UNION ALL SELECT 'accounts','active_verified_email','readiness',count(*) FROM eligible_accounts
    WHERE email_verified_at IS NOT NULL AND lower(COALESCE(verified_email,''))=lower(email)
  UNION ALL SELECT 'accounts','active_without_verified_email','readiness',count(*) FROM eligible_accounts
    WHERE email_verified_at IS NULL OR lower(COALESCE(verified_email,'')) IS DISTINCT FROM lower(email)
  UNION ALL SELECT 'accounts','duplicate_normalized_email_groups','integrity',count(*) FROM (
    SELECT lower(btrim(email)) FROM public.users GROUP BY 1 HAVING count(*)>1) d
  UNION ALL SELECT 'accounts','duplicate_normalized_username_groups','integrity',count(*) FROM (
    SELECT lower(btrim(username)) FROM public.users
    WHERE nullif(btrim(username),'') IS NOT NULL GROUP BY 1 HAVING count(*)>1) d
  UNION ALL SELECT 'accounts','orphan_favorites','integrity',count(*) FROM public.favorites f
    WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=f.user_id)
      OR NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id=f.venue_id)
  UNION ALL SELECT 'accounts','orphan_reviews','integrity',count(*) FROM public.reviews r
    WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=r.user_id)
      OR NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id=r.venue_id)
  UNION ALL SELECT 'businesses','active_accounts','inventory',count(*) FROM public.business_users WHERE status='active'
  UNION ALL SELECT 'businesses','active_accounts_without_location','review',count(*) FROM public.business_users b
    WHERE b.status='active' AND NOT EXISTS (SELECT 1 FROM business_links l JOIN public.venues v ON v.id=l.venue_id WHERE l.business_id=b.id)
  UNION ALL SELECT 'businesses','active_assignments_to_nonpublic_location','review',count(*)
    FROM business_links l JOIN public.business_users b ON b.id=l.business_id JOIN public.venues v ON v.id=l.venue_id
    WHERE b.status='active' AND NOT EXISTS(SELECT 1 FROM public_catalog p WHERE p.id=l.venue_id)
  UNION ALL SELECT 'businesses','orphan_location_assignments','integrity',count(*) FROM business_links l
    WHERE NOT EXISTS (SELECT 1 FROM public.business_users b WHERE b.id=l.business_id)
      OR NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id=l.venue_id)
  UNION ALL SELECT 'businesses','conflicting_primary_location_owners','review',count(DISTINCT b.id)
    FROM public.business_users b JOIN public.business_venues bv ON bv.business_user_id=b.id AND bv.is_primary IS TRUE
    WHERE b.venue_id IS DISTINCT FROM bv.venue_id
  UNION ALL SELECT 'venues','total_rows','inventory',count(*) FROM public.venues
  UNION ALL SELECT 'venues','public_catalog_rows','inventory',count(*) FROM public_catalog
  UNION ALL SELECT 'venues','public_without_street_address','review',count(*) FROM public_catalog WHERE nullif(btrim(address),'') IS NULL
  UNION ALL SELECT 'venues','public_with_missing_or_invalid_coordinates','review',count(*) FROM public_catalog
    WHERE lat IS NULL OR lng IS NULL OR NOT(lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)
  UNION ALL SELECT 'venues','public_manual_review_flag','review',count(*) FROM public_catalog WHERE needs_manual_review IS TRUE
  UNION ALL SELECT 'venues','public_real_photo_flag','inventory',count(*) FROM public_catalog WHERE has_real_photo IS TRUE
  UNION ALL SELECT 'venues','public_exact_name_address_collision_groups','review',count(*) FROM (
    SELECT lower(btrim(name)),lower(btrim(address)),lower(btrim(city)),upper(btrim(state)) FROM public_catalog
    WHERE nullif(btrim(name),'') IS NOT NULL AND nullif(btrim(address),'') IS NOT NULL GROUP BY 1,2,3,4 HAVING count(*)>1) d
  UNION ALL SELECT 'venues','orphan_source_provenance','integrity',count(*) FROM public.venue_source_records r
    WHERE NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id=r.venue_id)
      OR NOT EXISTS (SELECT 1 FROM public.venue_import_batches b WHERE b.id=r.import_batch_id)
  UNION ALL SELECT 'events','current_reviewed_catalog_candidates','inventory',count(*) FROM current_reviewed_events
  UNION ALL SELECT 'events','current_reviewed_without_venue_link','review',count(*) FROM current_reviewed_events WHERE venue_id IS NULL
  UNION ALL SELECT 'events','past_rows_with_active_flag','inventory',count(*) FROM public.events e CROSS JOIN current_boston_day d
    -- end_date exists on historical databases but not the canonical fresh schema.
    WHERE e.is_active IS TRUE AND COALESCE(NULLIF(to_jsonb(e)->>'end_date','')::date,e.date)<d.day
  UNION ALL SELECT 'events','orphan_rsvps','integrity',count(*) FROM public.event_rsvps r
    WHERE NOT EXISTS (SELECT 1 FROM public.events e WHERE e.id=r.event_id)
      OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=r.user_id)
)
SELECT domain, metric, classification, observed FROM metrics ORDER BY domain, metric;
