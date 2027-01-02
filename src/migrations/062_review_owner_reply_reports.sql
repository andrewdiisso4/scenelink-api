-- Must run after src/migrations/003_compliance_push.sql in both migration orders.
-- Renumbered from PR #199 src/migrations/061.
ALTER TABLE content_reports DROP CONSTRAINT IF EXISTS content_reports_target_type_check;
ALTER TABLE content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type IN ('post','review','user','comment','message','review_reply'));
