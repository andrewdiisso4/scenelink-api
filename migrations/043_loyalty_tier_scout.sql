-- Rename the stored loyalty tier explorer to scout.
-- Explorer remains the neighborhood rank, not this points tier.
-- Additive. Does not change balances, ledger rows, or neighborhood achievements.
-- Reverse, in order:
--   ALTER TABLE loyalty_accounts DROP CONSTRAINT IF EXISTS loyalty_accounts_tier_fkey;
--   UPDATE loyalty_tiers SET key = 'explorer', display_name = 'Explorer',
--     perks = '["Profile shows the Explorer tier"]'::jsonb WHERE key = 'scout';
--   UPDATE loyalty_accounts SET tier = 'explorer' WHERE tier = 'scout';
--   ALTER TABLE loyalty_accounts ADD CONSTRAINT loyalty_accounts_tier_fkey
--     FOREIGN KEY (tier) REFERENCES loyalty_tiers(key);
--   DELETE FROM launch_schema_versions WHERE version = 'loyalty-tier-scout-2026-12-15';

DO $$
DECLARE
  fk name;
BEGIN
  IF to_regclass('public.loyalty_tiers') IS NULL OR to_regclass('public.loyalty_accounts') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM loyalty_tiers WHERE key = 'explorer') THEN
    UPDATE loyalty_tiers
      SET display_name = 'Scout',
          perks = '["Profile shows the Scout tier"]'::jsonb
      WHERE key = 'scout' AND display_name IS DISTINCT FROM 'Scout';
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

INSERT INTO launch_schema_versions(version) VALUES ('loyalty-tier-scout-2026-12-15') ON CONFLICT DO NOTHING;
