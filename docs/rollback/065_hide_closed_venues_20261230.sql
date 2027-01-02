-- Sticky rollback for migrations/065_hide_closed_venues_20261230.sql
-- Clears hidden_at and keeps hidden_reason so a reboot does not hide the row again.
UPDATE venues
SET hidden_at = NULL,
    updated_at = NOW()
WHERE id IN (
  'c086e243-8196-4d18-8075-aa5d1c5f433a',
  'f798afee-6020-40ce-b334-ae40fa582d10'
)
AND hidden_reason->>'rule' = 'permanently_closed_reported'
AND hidden_reason->>'checked_at' = '2026-12-30';
