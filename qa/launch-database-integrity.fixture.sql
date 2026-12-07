-- Fictional test schema. Disposable empty database only. Everything rolls back.
\set ON_ERROR_STOP on
\if :{?with_legacy_end_date}
\else
\set with_legacy_end_date false
\endif
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'scenelink_integrity_fixture' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public') THEN
    RAISE EXCEPTION 'Refusing nonempty or non-local instance';
  END IF;
END $$;
CREATE TABLE public.users(id int, email text, username text, email_verified_at timestamptz, verified_email text, is_active boolean, is_suspended boolean);
CREATE TABLE public.venues(id int, name text, address text, city text, state text, lat numeric, lng numeric, is_active boolean, business_status text, has_real_photo boolean, needs_manual_review boolean);
CREATE TABLE public.business_users(id int, venue_id int, status text);
CREATE TABLE public.business_venues(business_user_id int, venue_id int, is_primary boolean);
CREATE TABLE public.favorites(user_id int, venue_id int);
CREATE TABLE public.reviews(user_id int, venue_id int);
CREATE TABLE public.venue_import_batches(id int);
CREATE TABLE public.venue_source_records(venue_id int,import_batch_id int);
CREATE TABLE public.events(id int, venue_id int, is_active boolean, source_review_status text, source_reviewed_at timestamptz, source text, source_url text, date date);
CREATE TABLE public.event_rsvps(event_id int, user_id int);
INSERT INTO public.users VALUES (1,'iris@example.invalid','Iris',now(),'IRIS@example.invalid',true,false),
 (2,'iris@EXAMPLE.invalid','iris',null,null,true,false),(3,'caper@example.invalid','caper',now(),'old@example.invalid',true,null),
 (4,'taro@example.invalid','taro',now(),'taro@example.invalid',false,false);
INSERT INTO public.venues VALUES (1,'Mayflower Hall','10 Fiction Street','Boston','MA',42,-71,true,null,true,false),
 (2,' mayflower hall ','10 FICTION STREET','Boston','MA',null,-71,true,null,false,true),
 (3,'Public Cafe',' ','Boston','MA',91,-71,true,null,false,false),
 (4,'Closed Bar','1 Fiction Street','Boston','MA',42,-71,true,'permanently_closed',true,false),
 (5,'Review Queue','11 Fiction Street','Boston','MA',42,-71,false,null,false,true);
INSERT INTO public.business_users VALUES (1,1,'active'),(2,4,'active'),(3,null,'active'),(4,null,'pending');
INSERT INTO public.business_venues VALUES (1,2,true),(2,4,false),(4,99,false);
INSERT INTO public.favorites VALUES (1,1),(1,99);
INSERT INTO public.reviews VALUES (99,1);
INSERT INTO public.venue_import_batches VALUES(1);
INSERT INTO public.venue_source_records VALUES (5,1),(5,99);
INSERT INTO public.events
SELECT i, v, true, stage, now(), 'organizer', 'https://example.invalid/show', (now() AT TIME ZONE 'America/New_York')::date+delta
FROM (VALUES (1,1,'reviewed',0),(2,4,'reviewed',0),(3,null,'reviewed',0),(4,1,'reviewed',-1),(5,1,'pending',1)) t(i,v,stage,delta);
-- A multi-day event that started yesterday is not in the current product's
-- upcoming-start-date results, even while its end date remains in the future.
INSERT INTO public.events VALUES
 (6,1,true,'reviewed',now(),'organizer','https://example.invalid/ongoing',
  (now() AT TIME ZONE 'America/New_York')::date-1);
\if :with_legacy_end_date
ALTER TABLE public.events ADD COLUMN end_date date;
UPDATE public.events SET end_date=(now() AT TIME ZONE 'America/New_York')::date+1 WHERE id=6;
\endif
INSERT INTO public.event_rsvps VALUES(1,1),(99,1);
\ir launch-database-integrity.sql
ROLLBACK;
