-- Reversible hide (2026-12-30) of listings with two published sources that the
-- business is permanently closed. Nothing is deleted.
-- REQUIRES a verified backup / PITR restore point BEFORE this migration is applied
-- on production. Do not merge or deploy until that backup is confirmed.
-- Other agents may also add migrations numbered 059 or 060; this file is 061 so it
-- does not collide with the first cleanup pair already on this branch.
-- Sticky: only hides while hidden_at and hidden_reason are both NULL.
-- Claimed venues are never changed.
-- Rollback: UPDATE venues SET hidden_at = NULL WHERE hidden_reason->>'rule' = 'permanently_closed_reported' AND hidden_reason->>'checked_at' = '2026-12-30';

UPDATE venues v SET
  hidden_at = now(),
  hidden_reason = jsonb_build_object('rule', 'permanently_closed_reported', 'checked_at', '2026-12-30', 'detail', d.detail, 'evidence', d.evidence)
FROM (VALUES
  ('9b61eea0-11a7-4a6b-907e-3a9270f83f21', 'Sweet Cheeks Q', '1381 Boylston Street', 'Boston',
   'Boston.com 13 Aug 2026 and NBC Boston 24 Nov 2026: Sweet Cheeks Q closed after 24 Nov 2026',
   '{"source_url":"https://www.boston.com/food/food-news/2026/08/13/sweet-cheeks-q-fools-errand-fenway-closing/","confirm_url":"https://www.nbcboston.com/entertainment/food-drink-nightlife/sweet-cheeks-q-and-fools-errand-in-bostons-fenway-have-closed/4054304/"}'::jsonb),
  ('217eb243-9e4a-43aa-a0fc-2f77fccbb8f6', 'Fool''s Errand', '1377 Boylston Street', 'Boston',
   'Boston.com 13 Aug 2026 and NBC Boston 24 Nov 2026: Fool''s Errand closed with Sweet Cheeks Q',
   '{"source_url":"https://www.boston.com/food/food-news/2026/08/13/sweet-cheeks-q-fools-errand-fenway-closing/","confirm_url":"https://www.nbcboston.com/entertainment/food-drink-nightlife/sweet-cheeks-q-and-fools-errand-in-bostons-fenway-have-closed/4054304/"}'::jsonb),
  ('f5e03afd-171d-4fb0-a277-1acbd0ededb4', 'The Pearl', '20b District Ave', 'Boston',
   'Boston.com and Boston Globe 22 Jan 2026: The Pearl South Bay closed 25 Jan 2026; Boston Landing remains open',
   '{"source_url":"https://www.boston.com/food/food-news/2026/01/22/the-pearl-dorchester-closing/","confirm_url":"https://www.bostonglobe.com/2026/01/22/lifestyle/boston-wine-food-festival-pearl-closes/"}'::jsonb),
  ('1a436d04-7981-4c91-a4da-ec944cb39cb4', 'The Pearl', '20b District Ave', 'Boston',
   'Boston.com and Boston Globe 22 Jan 2026: The Pearl South Bay closed 25 Jan 2026; Boston Landing remains open',
   '{"source_url":"https://www.boston.com/food/food-news/2026/01/22/the-pearl-dorchester-closing/","confirm_url":"https://www.bostonglobe.com/2026/01/22/lifestyle/boston-wine-food-festival-pearl-closes/"}'::jsonb),
  ('de1ee67b-b199-4181-8e95-60cd987a8263', 'The Butcher Shop', '552 Tremont St', 'Boston',
   'Operator site marks The Butcher Shop permanently closed; Axios 20 Dec 2024 reports the Lynch restaurants shuttered',
   '{"source_url":"https://www.barbaralynch.com/overview/","confirm_url":"https://www.axios.com/local/boston/2024/12/20/boston-2024-openings-closings-restaurants"}'::jsonb),
  ('bb73f562-4338-436c-b2b1-0a7a8ebb77e8', 'drink', '348 Congress St, Boston, MA 02210', 'Boston',
   'Operator site marks Drink permanently closed; Axios 20 Dec 2024 reports the Lynch restaurants shuttered',
   '{"source_url":"https://www.barbaralynch.com/overview/","confirm_url":"https://www.axios.com/local/boston/2024/12/20/boston-2024-openings-closings-restaurants"}'::jsonb),
  ('43f11128-c22a-497e-92ba-7eb7fc317c61', 'Sportello', '348 Congress Street', 'Boston',
   'Operator site marks Sportello permanently closed; Axios 20 Dec 2024 reports the Lynch restaurants shuttered',
   '{"source_url":"https://www.barbaralynch.com/overview/","confirm_url":"https://www.axios.com/local/boston/2024/12/20/boston-2024-openings-closings-restaurants"}'::jsonb),
  ('2af7bf1b-f946-4948-9cd5-7c653f57ed3b', 'Boston Chops South End', '1375 Washington St', 'Boston',
   'Eater Boston Jan 2026: both Boston Chops locations closed; Boston 25 earlier reported both locations closed',
   '{"source_url":"https://boston.eater.com/restaurant-news/123883/boston-restaurants-closed-january-2026","confirm_url":"https://www.boston25news.com/news/local/upscale-boston-steakhouse-closes-both-locations-after-nearly-15-years/HOOPZ52R3FH7VDUZ44XAVLZXVI/"}'::jsonb)
) AS d(id, name, address, city, detail, evidence)
WHERE v.id::text = d.id
  AND v.name = d.name
  AND v.address = d.address
  AND v.city = d.city
  AND v.hidden_at IS NULL
  AND v.hidden_reason IS NULL
  AND v.is_claimed IS NOT TRUE;
