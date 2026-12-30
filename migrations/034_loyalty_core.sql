-- 034: loyalty tiers, spendable balance, append-only ledger, and achievements.
-- Additive and idempotent. Does not rewrite users, friendships, reviews, or check-ins.
-- Lifetime points never decrease. Tier is derived from lifetime, so a spend cannot demote.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS loyalty_tiers (
  key text PRIMARY KEY,
  rank integer NOT NULL UNIQUE CHECK (rank > 0),
  display_name text NOT NULL,
  min_lifetime integer NOT NULL CHECK (min_lifetime >= 0),
  requirements jsonb NOT NULL DEFAULT '{}'::jsonb,
  perks jsonb NOT NULL DEFAULT '[]'::jsonb
);

-- Stored tier key explorer was renamed to scout. Repeat-safe, including when this file
-- is applied again after accounts already point at scout.
DO $$
DECLARE
  fk name;
BEGIN
  IF to_regclass('public.loyalty_accounts') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM loyalty_tiers WHERE key = 'explorer') THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM loyalty_tiers WHERE key = 'scout') THEN
    UPDATE loyalty_accounts SET tier = 'scout' WHERE tier = 'explorer';
    IF NOT EXISTS (SELECT 1 FROM loyalty_accounts WHERE tier = 'explorer') THEN
      DELETE FROM loyalty_tiers WHERE key = 'explorer';
    END IF;
    RETURN;
  END IF;
  SELECT conname INTO fk FROM pg_constraint
    WHERE conrelid = 'loyalty_accounts'::regclass AND contype = 'f'
      AND pg_get_constraintdef(oid) ILIKE '%REFERENCES loyalty_tiers%';
  IF fk IS NOT NULL THEN
    EXECUTE format('ALTER TABLE loyalty_accounts DROP CONSTRAINT %I', fk);
  END IF;
  UPDATE loyalty_tiers
    SET key = 'scout', display_name = 'Scout',
        perks = '["Profile shows the Scout tier"]'::jsonb
    WHERE key = 'explorer';
  UPDATE loyalty_accounts SET tier = 'scout' WHERE tier = 'explorer';
  IF fk IS NOT NULL THEN
    EXECUTE format('ALTER TABLE loyalty_accounts ADD CONSTRAINT %I FOREIGN KEY (tier) REFERENCES loyalty_tiers(key)', fk);
  END IF;
END $$;

INSERT INTO loyalty_tiers (key, rank, display_name, min_lifetime, requirements, perks) VALUES
  ('newcomer', 1, 'Newcomer', 0, '{"min_lifetime":0}'::jsonb, '[]'::jsonb),
  ('regular', 2, 'Regular', 250, '{"min_lifetime":250}'::jsonb, '["Profile shows the Regular tier"]'::jsonb),
  ('insider', 3, 'Insider', 1000, '{"min_lifetime":1000}'::jsonb, '["Profile shows the Insider tier"]'::jsonb),
  ('scout', 4, 'Scout', 3000, '{"min_lifetime":3000}'::jsonb, '["Profile shows the Scout tier"]'::jsonb),
  ('icon', 5, 'Icon', 10000, '{"min_lifetime":10000}'::jsonb, '["Profile shows the Icon tier"]'::jsonb)
ON CONFLICT (key) DO UPDATE SET
  rank = EXCLUDED.rank,
  display_name = EXCLUDED.display_name,
  min_lifetime = EXCLUDED.min_lifetime,
  requirements = EXCLUDED.requirements,
  perks = EXCLUDED.perks;

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
  lifetime_points integer NOT NULL DEFAULT 0 CHECK (lifetime_points >= 0),
  tier text NOT NULL DEFAULT 'newcomer' REFERENCES loyalty_tiers(key),
  tier_since timestamptz NOT NULL DEFAULT now(),
  last_entry_id bigint,
  entry_count integer NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  frozen boolean NOT NULL DEFAULT false,
  frozen_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT loyalty_accounts_lifetime_covers_balance CHECK (lifetime_points >= balance)
);

CREATE TABLE IF NOT EXISTS loyalty_point_ledger (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 64),
  balance_delta integer NOT NULL,
  lifetime_delta integer NOT NULL CHECK (lifetime_delta >= 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  lifetime_after integer NOT NULL CHECK (lifetime_after >= 0),
  reverses_entry_id bigint REFERENCES loyalty_point_ledger(id),
  ref_type text,
  ref_id text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT loyalty_point_ledger_idempotency UNIQUE (user_id, idempotency_key),
  CONSTRAINT loyalty_point_ledger_lifetime_covers_balance CHECK (lifetime_after >= balance_after)
);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_point_ledger_reversal_uidx
  ON loyalty_point_ledger (reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS loyalty_point_ledger_user_created_idx
  ON loyalty_point_ledger (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS loyalty_point_ledger_user_event_idx
  ON loyalty_point_ledger (user_id, event_type, created_at DESC);

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loyalty_accounts_last_entry_fkey'
      AND conrelid = 'loyalty_accounts'::regclass
  ) THEN
    ALTER TABLE loyalty_accounts
      ADD CONSTRAINT loyalty_accounts_last_entry_fkey
      FOREIGN KEY (last_entry_id) REFERENCES loyalty_point_ledger(id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION loyalty_ledger_immutable() RETURNS trigger
LANGUAGE plpgsql AS $loyalty$
BEGIN
  -- Account deletion cascades through user_id. By the time that child delete
  -- runs, the users row is already gone. Every other update or delete stays blocked.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'loyalty_point_ledger is append-only' USING ERRCODE = '55000';
END;
$loyalty$;

DROP TRIGGER IF EXISTS loyalty_point_ledger_immutable ON loyalty_point_ledger;
CREATE TRIGGER loyalty_point_ledger_immutable
  BEFORE UPDATE OR DELETE ON loyalty_point_ledger
  FOR EACH ROW EXECUTE FUNCTION loyalty_ledger_immutable();

CREATE OR REPLACE FUNCTION loyalty_post_entry(
  p_user_id uuid,
  p_idempotency_key text,
  p_event_type text,
  p_balance_delta integer,
  p_lifetime_delta integer,
  p_ref_type text,
  p_ref_id text,
  p_meta jsonb,
  p_reverses_entry_id bigint DEFAULT NULL
) RETURNS loyalty_point_ledger
LANGUAGE plpgsql AS $loyalty$
DECLARE
  acct loyalty_accounts%ROWTYPE;
  existing loyalty_point_ledger%ROWTYPE;
  new_balance integer;
  new_lifetime integer;
  new_tier text;
  current_rank integer;
  next_rank integer;
  inserted loyalty_point_ledger%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'loyalty_post_entry requires user and idempotency key' USING ERRCODE = '22023';
  END IF;
  IF p_event_type IS NULL OR btrim(p_event_type) = '' THEN
    RAISE EXCEPTION 'loyalty_post_entry requires event_type' USING ERRCODE = '22023';
  END IF;
  IF p_balance_delta IS NULL OR p_lifetime_delta IS NULL THEN
    RAISE EXCEPTION 'loyalty_post_entry requires deltas' USING ERRCODE = '22023';
  END IF;
  IF p_lifetime_delta < 0 THEN
    RAISE EXCEPTION 'lifetime_delta cannot be negative' USING ERRCODE = '23514';
  END IF;

  INSERT INTO loyalty_accounts (user_id) VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO acct FROM loyalty_accounts WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'loyalty account missing' USING ERRCODE = '23503';
  END IF;

  SELECT * INTO existing FROM loyalty_point_ledger
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN existing;
  END IF;

  IF acct.frozen THEN
    RAISE EXCEPTION 'loyalty account is frozen' USING ERRCODE = '55000';
  END IF;

  IF p_reverses_entry_id IS NOT NULL THEN
    PERFORM 1 FROM loyalty_point_ledger
    WHERE id = p_reverses_entry_id AND user_id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'reversal target missing' USING ERRCODE = '23503';
    END IF;
  END IF;

  new_balance := acct.balance + p_balance_delta;
  IF new_balance < 0 THEN
    RAISE EXCEPTION 'insufficient loyalty balance' USING ERRCODE = '23514';
  END IF;
  new_lifetime := acct.lifetime_points + p_lifetime_delta;
  IF new_balance > new_lifetime THEN
    RAISE EXCEPTION 'spendable balance cannot exceed lifetime' USING ERRCODE = '23514';
  END IF;

  SELECT key, rank INTO new_tier, next_rank
  FROM loyalty_tiers
  WHERE min_lifetime <= new_lifetime
  ORDER BY rank DESC
  LIMIT 1;
  SELECT rank INTO current_rank FROM loyalty_tiers WHERE key = acct.tier;
  IF new_tier IS NULL OR next_rank IS NULL OR next_rank < COALESCE(current_rank, 1) THEN
    new_tier := acct.tier;
  END IF;

  BEGIN
    INSERT INTO loyalty_point_ledger (
      user_id, idempotency_key, event_type, balance_delta, lifetime_delta,
      balance_after, lifetime_after, reverses_entry_id, ref_type, ref_id, meta
    ) VALUES (
      p_user_id, p_idempotency_key, p_event_type, p_balance_delta, p_lifetime_delta,
      new_balance, new_lifetime, p_reverses_entry_id, p_ref_type, p_ref_id, COALESCE(p_meta, '{}'::jsonb)
    ) RETURNING * INTO inserted;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO existing FROM loyalty_point_ledger
    WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN existing;
    END IF;
    RAISE;
  END;

  UPDATE loyalty_accounts SET
    balance = new_balance,
    lifetime_points = new_lifetime,
    tier = new_tier,
    tier_since = CASE WHEN new_tier IS DISTINCT FROM acct.tier THEN now() ELSE tier_since END,
    last_entry_id = inserted.id,
    entry_count = entry_count + 1,
    updated_at = now()
  WHERE user_id = p_user_id;

  RETURN inserted;
END;
$loyalty$;

CREATE TABLE IF NOT EXISTS loyalty_achievements (
  key text PRIMARY KEY,
  title text NOT NULL,
  description text NOT NULL,
  metric text NOT NULL,
  threshold integer NOT NULL CHECK (threshold > 0),
  bonus_points integer NOT NULL DEFAULT 0 CHECK (bonus_points >= 0),
  sort_order integer NOT NULL,
  legacy_badge_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_achievements (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_key text NOT NULL REFERENCES loyalty_achievements(key),
  progress integer NOT NULL DEFAULT 0 CHECK (progress >= 0),
  unlocked_at timestamptz,
  bonus_entry_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, achievement_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS user_achievements_bonus_uidx
  ON user_achievements (bonus_entry_id)
  WHERE bonus_entry_id IS NOT NULL;

-- The first six keys match the live-computed badge ids in src/launch/achievements.js.
INSERT INTO loyalty_achievements (key, title, description, metric, threshold, bonus_points, sort_order, legacy_badge_id) VALUES
  ('first_save', 'First find', 'Save one available venue.', 'saved_venues', 1, 10, 10, 'first_save'),
  ('five_saves', 'Shortlist maker', 'Save five distinct available venues.', 'saved_venues', 5, 25, 20, 'five_saves'),
  ('first_friend', 'First connection', 'Have one accepted SceneLink friend.', 'friends', 1, 15, 30, 'first_friend'),
  ('five_friends', 'Small circle', 'Have five accepted SceneLink friends.', 'friends', 5, 40, 40, 'five_friends'),
  ('first_shared_post', 'Shared a moment', 'Keep a post shared with friends or publicly.', 'shared_posts', 1, 10, 50, 'first_shared_post'),
  ('first_collaborative_plan', 'Planning together', 'Join a plan with an accepted friend.', 'collaborative_plans', 1, 20, 60, 'first_collaborative_plan'),
  ('first_checkin', 'First Check-In', 'Check in at one venue.', 'checkins', 1, 10, 70, NULL),
  ('first_review', 'First Review', 'Publish a review of at least 20 characters.', 'quality_reviews', 1, 10, 80, NULL),
  ('photo_contributor', 'Photo Contributor', 'Add a photo to a review of at least 20 characters.', 'photo_reviews', 1, 10, 90, NULL),
  ('neighborhood_explorer_3', 'Neighborhood Explorer (3)', 'Check in across 3 neighborhoods.', 'neighborhoods', 3, 15, 100, NULL),
  ('neighborhood_explorer_5', 'Neighborhood Explorer (5)', 'Check in across 5 neighborhoods.', 'neighborhoods', 5, 25, 110, NULL),
  ('neighborhood_explorer_10', 'Neighborhood Explorer (10)', 'Check in across 10 neighborhoods.', 'neighborhoods', 10, 50, 120, NULL),
  ('weekend_regular', 'Weekend Regular', 'Check in on 4 different Saturdays or Sundays.', 'weekend_days', 4, 20, 130, NULL),
  ('verified_reviewer', 'Verified Reviewer', 'Publish 3 reviews of at least 20 characters.', 'quality_reviews', 3, 25, 140, NULL)
ON CONFLICT (key) DO UPDATE SET
  title = EXCLUDED.title,
  description = EXCLUDED.description,
  metric = EXCLUDED.metric,
  threshold = EXCLUDED.threshold,
  bonus_points = EXCLUDED.bonus_points,
  sort_order = EXCLUDED.sort_order,
  legacy_badge_id = EXCLUDED.legacy_badge_id;

DO $$ BEGIN
  IF to_regclass('public.launch_schema_versions') IS NOT NULL THEN
    INSERT INTO launch_schema_versions(version) VALUES ('loyalty-core-2026-12-12') ON CONFLICT DO NOTHING;
  END IF;
END $$;
COMMIT;
