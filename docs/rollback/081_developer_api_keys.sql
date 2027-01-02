-- Rollback for migrations/081_developer_api_keys.sql
-- Revokes every developer key by dropping the table. Full keys cannot be recovered
-- from hashes; partners must create new keys after a re-apply.

DROP TABLE IF EXISTS developer_api_keys;
