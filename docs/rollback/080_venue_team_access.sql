-- Rollback for migrations/080_venue_team_access.sql
-- Drops team membership, invites, and the team audit log.
-- Existing business_users ownership rows are left in place.
-- Apply only after confirming no production team invites must be kept.

DROP TABLE IF EXISTS venue_team_invite_venues;
DROP TABLE IF EXISTS venue_team_invites;
DROP TABLE IF EXISTS venue_team_audit;
DROP TABLE IF EXISTS venue_team_members;
