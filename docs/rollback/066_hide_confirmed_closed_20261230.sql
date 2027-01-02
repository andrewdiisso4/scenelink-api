-- Sticky rollback for migrations/066_hide_confirmed_closed_20261230.sql
-- Clears hidden_at and keeps hidden_reason so a reboot does not hide the row again.
UPDATE venues
SET hidden_at = NULL,
    updated_at = NOW()
WHERE hidden_at IS NOT NULL
  AND (
    (hidden_reason->>'rule' = 'permanently_closed_reported' AND hidden_reason->>'checked_at' = '2026-12-30'
      AND id IN (
        '9b61eea0-11a7-4a6b-907e-3a9270f83f21',
        '217eb243-9e4a-43aa-a0fc-2f77fccbb8f6',
        'f5e03afd-171d-4fb0-a277-1acbd0ededb4',
        '1a436d04-7981-4c91-a4da-ec944cb39cb4',
        'de1ee67b-b199-4181-8e95-60cd987a8263',
        'bb73f562-4338-436c-b2b1-0a7a8ebb77e8',
        '43f11128-c22a-497e-92ba-7eb7fc317c61',
        '2af7bf1b-f946-4948-9cd5-7c653f57ed3b',
        '72b4845f-bb41-4828-91c5-870d31c4a0cb',
        '5cdf4f58-0ee6-4760-b3a0-c490078f6a2a',
        'bdd3ed25-c919-4b15-beba-f6f328eb245b'
      ))
    OR (hidden_reason->>'rule' = 'not_a_public_venue'
      AND id = '8fef8659-abc2-494c-862d-feb25bbd17fe')
  );
