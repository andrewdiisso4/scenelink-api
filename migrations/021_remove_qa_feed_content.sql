-- 021: remove QA/E2E test content that was left on the production public feed
-- (approved by the owner 2026-12-09). Idempotent: deletes only these exact ids, and each
-- row only if it still belongs to the QA account that created it. QA accounts are kept.
-- post_likes and post_comments cascade from posts; notifications pointing at the removed
-- rows are deleted explicitly. Venue rating/review_count columns are not touched.
WITH qa_posts(id, user_id) AS (VALUES
  ('4a5c262e-4161-4464-9965-24fe82b11798'::uuid, 'eebc1d81-4a98-4bdc-b092-27ad1accd366'::uuid), -- qa9e_a: "Check out my list: E2E Faves"
  ('d8b60993-d95f-47e9-937b-d5e7bd09f876'::uuid, 'eebc1d81-4a98-4bdc-b092-27ad1accd366'::uuid), -- qa9e_a: "E2E test post"
  ('f9ef0a5e-7ec7-4eee-8049-96a7d0680dbe'::uuid, '4b9ef455-905d-45b5-b55e-6a02b99f9063'::uuid), -- qa9a_b: "Phase 9A smoke post"
  ('edbfa9f8-3620-4e79-97ea-016787610a9c'::uuid, '461b4bce-fb00-40cb-a4e0-64ba1435f809'::uuid), -- qa9a_b: "Phase 9A smoke post"
  ('5b77b4ed-50b4-4bf2-89d1-7b47eccc6261'::uuid, 'ad8c4e8b-a7d1-475b-96ac-99e2d34aba29'::uuid), -- qa_bravo: "Phase 9A feed shape test post"
  ('1d528d31-240f-4ade-8f1d-77e90ea2649c'::uuid, '277f601b-907e-44fc-a1df-cc69c275d930'::uuid), -- qa9a_n_a: "Check out my list: QA list"
  ('3dcac256-65ce-4562-8cfb-f25f6a947fc8'::uuid, '277f601b-907e-44fc-a1df-cc69c275d930'::uuid), -- qa9a_n_a: "cursor test 2"
  ('8562e6c5-c087-424c-85a1-ada1a3eeded6'::uuid, '277f601b-907e-44fc-a1df-cc69c275d930'::uuid), -- qa9a_n_a: "cursor test 1"
  ('0ecd49e7-f2d9-4964-8213-b11f1e625d48'::uuid, '277f601b-907e-44fc-a1df-cc69c275d930'::uuid), -- qa9a_n_a: "cursor test 0"
  ('63c00c6e-0c9f-4da5-bd07-7b89f8b6a920'::uuid, 'fdf015e9-fa99-4e02-9e7d-df72a5ab5ac2'::uuid)  -- qa9a_a2: "QA post"
), qa_reviews(id, user_id) AS (VALUES
  ('84c3698b-59a4-4d45-86b3-9ceda6e49d83'::uuid, '6f24cf92-aee2-4b78-83c4-5a8e4eea4dfc'::uuid)  -- alice_qa_2026: "Great spot. Would come back."
), doomed_posts AS (
  SELECT p.id FROM posts p JOIN qa_posts q ON q.id = p.id AND q.user_id = p.user_id
), doomed_comments AS (
  SELECT c.id FROM post_comments c WHERE c.post_id IN (SELECT id FROM doomed_posts)
), doomed_reviews AS (
  SELECT r.id FROM reviews r JOIN qa_reviews q ON q.id = r.id AND q.user_id = r.user_id
), removed_notifications AS (
  DELETE FROM notifications WHERE ref_id IN (SELECT id FROM doomed_posts UNION ALL SELECT id FROM doomed_comments UNION ALL SELECT id FROM doomed_reviews) RETURNING id
), removed_reviews AS (
  DELETE FROM reviews WHERE id IN (SELECT id FROM doomed_reviews) RETURNING id
)
DELETE FROM posts WHERE id IN (SELECT id FROM doomed_posts);
