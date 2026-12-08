-- Private operator triage only. One read-only SELECT; never mount as an API.
-- For the next page, replace only after_id with the last returned venue UUID.
WITH
request AS (SELECT NULL::uuid AS after_id, 50::int AS page_size),
catalog AS (
  SELECT v.id,v.name,v.address,v.city,v.state,v.zip_code,v.website,v.lat,v.lng,
    nullif(btrim(v.address),'') IS NULL AS missing_street_address,
    (v.lat IS NULL OR v.lng IS NULL OR NOT(v.lat BETWEEN -90 AND 90 AND v.lng BETWEEN -180 AND 180)) AS invalid_coordinates,
    CASE WHEN nullif(btrim(v.name),'') IS NOT NULL AND nullif(btrim(v.address),'') IS NOT NULL
      THEN count(*) OVER (PARTITION BY lower(btrim(v.name)),lower(btrim(v.address)),lower(btrim(v.city)),upper(btrim(v.state)))
      ELSE 0 END AS exact_identity_candidates
  FROM public.venues v
  WHERE v.is_active IS TRUE AND COALESCE(v.business_status,'') NOT ILIKE 'CLOSED%'
    AND lower(COALESCE(v.business_status,'')) NOT IN ('temporarily_closed','permanently_closed')
),
flagged AS (
  SELECT * FROM catalog
  WHERE missing_street_address OR invalid_coordinates OR exact_identity_candidates>1
),
after_cursor AS (
  SELECT f.* FROM flagged f CROSS JOIN request r WHERE r.after_id IS NULL OR f.id>r.after_id
),
page AS (
  SELECT * FROM after_cursor ORDER BY id
  LIMIT (SELECT least(100,greatest(1,page_size)) FROM request)
)
SELECT p.id::text AS id,p.name,p.address,p.city,p.state,p.zip_code,p.website,p.lat,p.lng,
  p.missing_street_address,p.invalid_coordinates,p.exact_identity_candidates,
  (SELECT count(*) FROM flagged) AS total_flagged,
  (SELECT count(*) FROM after_cursor) AS remaining_after_cursor,
  (SELECT count(*) FROM after_cursor)>(SELECT count(*) FROM page) AS has_more,
  (SELECT count(*) FROM public.favorites f WHERE f.venue_id=p.id) AS favorite_refs,
  (SELECT count(*) FROM public.reviews r WHERE r.venue_id=p.id) AS review_refs,
  (SELECT count(*) FROM public.list_venues l WHERE l.venue_id=p.id) AS list_refs,
  (SELECT count(*) FROM public.plan_venues l WHERE l.venue_id=p.id) AS legacy_plan_refs,
  (SELECT count(*) FROM public.plan_stops s WHERE s.venue_id=p.id) AS plan_stop_refs,
  (SELECT count(*) FROM public.events e WHERE e.venue_id=p.id) AS event_refs,
  (SELECT count(*) FROM public.event_rsvps r JOIN public.events e ON e.id=r.event_id WHERE e.venue_id=p.id) AS event_rsvp_refs,
  (SELECT count(*) FROM (
    SELECT b.id FROM public.business_users b WHERE b.venue_id=p.id
    UNION SELECT b.business_user_id FROM public.business_venues b WHERE b.venue_id=p.id
  ) owner_links) AS business_account_refs
FROM page p ORDER BY p.id;
