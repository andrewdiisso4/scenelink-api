-- Role-based venue team access (2027-01-02).
-- Owners keep using business_users. Invited teammates sign in with a SceneLink
-- user account. Membership is per venue. Invite tokens are stored hashed.
-- Idempotent. Rollback: docs/rollback/080_venue_team_access.sql
-- business_users is created at API start as well; declare it here so a fresh
-- database can apply this file before that initializer runs.

CREATE TABLE IF NOT EXISTS business_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  venue_name VARCHAR(255) NOT NULL,
  venue_id UUID REFERENCES venues(id) ON DELETE SET NULL,
  tier VARCHAR(32) DEFAULT 'starter',
  phone VARCHAR(64),
  website VARCHAR(255),
  status VARCHAR(32) DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  last_login TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS business_venues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_user_id UUID REFERENCES business_users(id) ON DELETE CASCADE,
  venue_id UUID REFERENCES venues(id) ON DELETE CASCADE,
  is_primary BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(business_user_id, venue_id)
);

CREATE TABLE IF NOT EXISTS venue_team_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  business_user_id UUID REFERENCES business_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  invited_by_user_id UUID,
  invited_by_business_user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at TIMESTAMPTZ,
  CONSTRAINT venue_team_members_one_actor CHECK (
    (user_id IS NOT NULL AND business_user_id IS NULL)
    OR (user_id IS NULL AND business_user_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS venue_team_members_user_active_idx
  ON venue_team_members (venue_id, user_id)
  WHERE user_id IS NOT NULL AND status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS venue_team_members_business_active_idx
  ON venue_team_members (venue_id, business_user_id)
  WHERE business_user_id IS NOT NULL AND status = 'active';

CREATE INDEX IF NOT EXISTS venue_team_members_venue_idx
  ON venue_team_members (venue_id, status, role);

CREATE INDEX IF NOT EXISTS venue_team_members_user_idx
  ON venue_team_members (user_id)
  WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS venue_team_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  invited_by_business_user_id UUID REFERENCES business_users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS venue_team_invites_email_idx
  ON venue_team_invites (lower(email), created_at DESC);

CREATE TABLE IF NOT EXISTS venue_team_invite_venues (
  invite_id UUID NOT NULL REFERENCES venue_team_invites(id) ON DELETE CASCADE,
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  PRIMARY KEY (invite_id, venue_id)
);

CREATE TABLE IF NOT EXISTS venue_team_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id UUID REFERENCES venues(id) ON DELETE SET NULL,
  actor_user_id UUID,
  actor_business_user_id UUID,
  action TEXT NOT NULL,
  target_email TEXT,
  target_user_id UUID,
  target_business_user_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS venue_team_audit_venue_idx
  ON venue_team_audit (venue_id, created_at DESC);

-- Backfill current venue owners. Safe to re-run: unique active membership.
INSERT INTO venue_team_members (venue_id, business_user_id, role, status)
SELECT b.venue_id, b.id, 'owner', 'active'
  FROM business_users b
 WHERE b.status = 'active' AND b.venue_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM venue_team_members m
      WHERE m.venue_id = b.venue_id AND m.business_user_id = b.id AND m.status = 'active'
   );

INSERT INTO venue_team_members (venue_id, business_user_id, role, status)
SELECT bv.venue_id, bv.business_user_id, 'owner', 'active'
  FROM business_venues bv
  JOIN business_users b ON b.id = bv.business_user_id
 WHERE b.status = 'active' AND bv.venue_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM venue_team_members m
      WHERE m.venue_id = bv.venue_id AND m.business_user_id = bv.business_user_id AND m.status = 'active'
   );
