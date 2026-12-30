-- Hide QA/E2E/test accounts from every user-facing surface (2026-12-16).
-- Adds users.is_test_account (default false) and flags only accounts that were positively
-- identified as test-created on production: reserved QA/test email domains used by the QA
-- harnesses, anchored QA username/email patterns on @scenelink.app, and the two mail-check
-- accounts created from the owner's plus-addressed mailbox on 2026-12-09.
-- Idempotent and guarded: the runner applies this file on every boot; rows are only flagged
-- once (WHERE is_test_account IS NOT TRUE). Nothing is deleted. Real member accounts and the
-- owner/admin accounts are excluded explicitly. Never writes image_url, cover_image_url,
-- avatar_url or cover_url, and never inserts users, reviews, posts or photos.
-- Reverse:
--   ALTER TABLE users DROP COLUMN IF EXISTS is_test_account;
--   DELETE FROM launch_schema_versions WHERE version = 'hide-test-accounts-2026-12-16';

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test_account boolean NOT NULL DEFAULT false;

UPDATE users SET is_test_account = true
WHERE is_test_account IS NOT TRUE
  AND lower(COALESCE(username, '')) NOT IN ('scenelink', 'andrewdiisso4', 'sharris15', 'aglafratta1527', 'bostonnightlifeguide')
  AND (COALESCE(role, 'user') <> 'admin' OR lower(COALESCE(username, '')) = 'alice_qa_2026')
  AND (
    -- Reserved domains used only by QA/E2E scripts and disposable test inboxes.
    lower(split_part(COALESCE(email, ''), '@', 2)) IN (
      'scenelink.test', 'scenelinktest.dev', 'scenelink-qa.app', 'scenelink-qa.test',
      'scenelink-test.dev', 'scenelink-test.app', 'scenelinkqa.test', 'mailinator.com',
      'example.com', 'test.com')
    -- QA accounts on the product domain: anchored test prefixes in both username and email.
    OR (lower(split_part(COALESCE(email, ''), '@', 2)) = 'scenelink.app' AND (
         lower(COALESCE(username, '')) ~ '^(launch_test_|browsertest_|e2etest_|apitest_|qa_|sl_phase[0-9]|sl_qa_|reviewer_5db_|info_phase5dd_|review7g_)'
         OR lower(COALESCE(username, '')) IN ('qa_concierge_test', 'demo_user')
         OR lower(split_part(COALESCE(email, ''), '@', 1)) ~ '^(launch\.test\.|browsertest_|e2etest_|apitest_|qa-|qa\+|sl_phase[0-9]|reviewer-5db-|info\+phase5dd-|review7g-|demo$)'))
    -- Mail-delivery checks (display names "SceneLink Mail Test" / "SceneLink Mail Check").
    OR lower(COALESCE(username, '')) IN ('sl_mail_qa_20261209', 'sl_zoho_qa_20261209')
  );

INSERT INTO launch_schema_versions(version) VALUES ('hide-test-accounts-2026-12-16') ON CONFLICT DO NOTHING;
