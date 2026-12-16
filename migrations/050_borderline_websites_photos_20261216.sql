-- Manually corrected official websites for borderline listings left visible after phase 1 (checked 2026-12-16).
-- Each new site was accepted only when the page shows the venue's name and its address or phone from our row;
-- chain venues point at that branch's own location page. The previous value is kept in field_provenance.website.
-- Guarded and idempotent: a row changes only while its website still holds the value we checked and it is visible.
-- Photos come from the corrected site (share image, schema.org, page images, up to three subpages), each checked by eye,
-- and are added only to venues that still have no photo of any kind. Nothing is deleted.
-- Undo one website: UPDATE venues SET website = field_provenance->'website'->>'previous' WHERE id = ...;
UPDATE venues v SET
  website = d.new_website,
  field_provenance = COALESCE(v.field_provenance, '{}'::jsonb) || jsonb_build_object('website', jsonb_build_object(
    'value', d.new_website, 'previous', d.old_website, 'observed_at', '2026-12-16', 'status', 'manually_verified',
    'rule', 'name_and_address_or_phone_on_page'))
FROM (VALUES
  ('16111d67-996c-401b-86b4-8959ba720a5c', 'http://anthonysadamsvillage.wix.com/anthonys', 'https://anthonysadamsvillage.wixsite.com/anthonys'),
  ('1618542f-aede-44c0-93ca-ed9500081ab6', 'http://commonmarketrestaurants.com/cafe_paris/cafe_paris.html', 'https://commonmarketrestaurants.com/dine-with-us/cafe-de-paris/'),
  ('ed563d2d-8d65-4b6f-bd2d-8f6bd34fa311', 'https://libertyhotel.com/restaurants-bars/catwalk/&cachebuster=1623171705', 'https://libertyhotel.com/restaurants-bars/catwalk/'),
  ('058e3c50-6cef-4b5a-9a20-c2bbe73fbb47', 'https://crumblcookies.com/mastationlanding', 'https://crumblcookies.com/stores/ma/boston-area/mamedford'),
  ('5b8aeecd-8f91-4fda-8c62-8607ff84430d', 'https://www.deliciassalvadorenasrestaurant.com/en', 'https://deliciassalvadorenasrestaurant.com/'),
  ('ac037e86-0046-421a-89da-3df80343924d', 'http://divinemercirestaurant.foodhubglobal.com/', 'https://divinemercitogo.com/'),
  ('0a4bf2da-aef5-4795-99f7-a6b5a1dbd8e1', 'http://fletcher.tufts.edu/farescenter', 'https://sites.tufts.edu/farescenter/'),
  ('e3e2011d-d5a5-4774-b973-da459f0fa4f7', 'https://studentlife.mit.edu/housing/graduate-family-housing/graduate-residences/70-amherst-street', 'https://studentlife.mit.edu/dining/dining-locations/'),
  ('293bf990-20b6-4b0b-965a-9afd062dc3a3', 'http://giacomosblog-boston.blogspot.in/', 'https://giacomos-melrose.com/'),
  ('09f0f86d-3f88-4eca-8c8e-af7eda1412dd', 'http://haleyhouse.org/what-we-do/food-programs/community-tables/', 'https://haleyhouse.org/hhbc/'),
  ('6511428e-8121-400d-8f21-7ecfd81b7b99', 'https://jayspizzama.com/', 'https://www.jayspizzaicecreamma.com/'),
  ('a6687d08-b960-4415-a876-453670c104b8', 'https://www.joesamerican.com/ma/boston-newbury/', 'https://www.joesonnewbury.com/'),
  ('ac1d4fcc-1aac-409b-b845-86a7fd5be7c1', 'https://www.legalseafoods.com/restaurants/boston-logan-airport-terminal-b-51', 'https://www.legalseafoods.com/locations/boston-logan-airport-terminal-b/'),
  ('5faf831f-f8d4-45ab-bc71-be32ca7efb4f', 'https://www.legalseafoods.com/restaurants/boston-logan-airport-terminal-e-447', 'https://www.legalseafoods.com/locations/boston-logan-airport-terminal-e/'),
  ('818c129a-b9c3-4abe-b6e7-7c964479198e', 'http://www.legalcrossing-boston.com/', 'https://www.legalseafoods.com/locations/boston-downtown-crossing/'),
  ('95d72e9d-195d-485e-ba67-1762d3caf388', 'https://encorebostonharbor.com/nightlife/memoire', 'https://www.memoireboston.com/'),
  ('f617c0f9-d75f-4b6f-995a-d0d2c64f2d15', 'https://www.zomato.com/boston/new-saigon-restaurant-east-boston', 'https://www.newsaigonboston.com/'),
  ('de0ffc1f-26b9-4eca-975f-ff2effc2ec5a', 'http://nuflavrestaurants.wix.com/nuflavboston', 'https://www.nuflavrestaurantboston.com/'),
  ('0da2066f-0623-42a3-8879-9be6b3f769dc', 'http://www.commonmarketrestaurants.com/fish_chicken_pizza_cafe/fish_chicken_pizza_cafe.html', 'https://commonmarketrestaurants.com/dine-with-us/village-food-court/the-pasta-caffe/'),
  ('e3c1734d-2ffd-46af-aac6-9ccea0737d13', 'https://www.pigbeachnyc.com/location/pig-beach-boston-pkl/', 'https://www.pigbeachbbq.com/location/boston/'),
  ('56ee38f1-a46d-489b-80f1-f1966db2d195', 'https://www.quebradabakingco.com/location/belmont/https://www.quebradabakingco.com/location/belmont/', 'https://www.quebradabakingco.com/locations/belmont/'),
  ('a28d0a0b-f028-4cb5-a409-09a03403406e', 'https://sals-pizza.com/', 'https://www.sals.com/sals-pizza-tremont-street'),
  ('18eca5b2-0348-4d74-836c-1ef9b1bbe7ad', 'https://sals-pizza.com/', 'https://www.sals.com/sals-pizza-brookline-ave'),
  ('f97d029b-9d54-46f6-ac0e-fd48093d8209', 'http://cambriaboston.com/en-us/dining', 'https://www.sixwestbroad.com/'),
  ('b11595fb-c61f-4597-a31d-76ec2a1f296e', 'http://www.stevesgreekcuisine.com/', 'https://faneuilhallmarketplace.com/go/steves-greek-cuisine'),
  ('cf137072-cc24-4a4c-a830-87a1b11ebf7b', 'http://www.tanjore-cambridge.com/', 'https://www.tanjorecambridgema.com/'),
  ('8d8e46af-cc60-41e2-a434-2445115fb575', 'https://porticobrewing.com/', 'https://www.taqueriaelbarrio.com/'),
  ('6869f610-3cca-4f19-bf36-dd3f054cc3c4', 'http://www.tattecookies.com/', 'https://tattebakery.com/locations/ma/brookline/1003-beacon-st/'),
  ('4627397b-bd94-4db0-a7cd-cf591a1a0ea2', 'http://www.tawakalhalalcafe.com/', 'https://www.tawakalhalal.com/'),
  ('f8cd4018-5622-4d77-a8e9-c820dd11f5b5', 'http://www.thaispice.com/', 'https://www.mythaispice.com/'),
  ('560d843f-d15b-4766-9678-3a05dba55533', 'https://www.minuteman.org/Page/129', 'https://www.minuteman.org/the-district-restaurant-and-bakery'),
  ('f5e03afd-171d-4fb0-a277-1acbd0ededb4', 'https://www.thepearlsouthbay.com/eat', 'https://www.thepearlsouthbay.com/'),
  ('31826a2a-d565-4fa9-84bf-8fc31761ff65', 'https://www.tsaocaatea.com/location.html', 'https://www.tsaocaatea.com/locations'),
  ('d8a36f46-fe28-45f7-b724-453f216fa5f4', 'http://www.tuscanbrands.com/seaport/', 'https://www.tuscankitchen.com/location/tuscan-kitchen-seaport/'),
  ('4bc3d7ce-4ffa-4df4-8db3-fc810d93b812', 'https://www.wagamama.us/restaurants/boston-prudential-center', 'https://wagamama.us/locations/800-boylston-street-store-117-boston-ma-02199')
) AS d(id, old_website, new_website)
WHERE v.id::text = d.id
  AND v.website IS NOT DISTINCT FROM d.old_website
  AND v.hidden_at IS NULL;

UPDATE venues v SET
  photo_credit = d.credit,
  photo_source = d.credit->>'kind',
  has_real_photo = true,
  field_provenance = COALESCE(v.field_provenance, '{}'::jsonb) || jsonb_build_object('photo_credit', jsonb_build_object(
    'observed_at', d.credit->>'observed_at', 'source_url', d.credit->>'source_url', 'status', 'source_checked',
    'value', d.credit->>'url'))
FROM (VALUES
  ('1618542f-aede-44c0-93ca-ed9500081ab6', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "commonmarketrestaurants.com", "source_url": "https://commonmarketrestaurants.com/dine-with-us/cafe-de-paris/", "title": "Cafe de Paris", "url": "https://commonmarketrestaurants.com/wp-content/uploads/2023/12/cafe-de-paris.jpg"}'::jsonb),
  ('ed563d2d-8d65-4b6f-bd2d-8f6bd34fa311', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "libertyhotel.com", "source_url": "https://libertyhotel.com/restaurants-bars/catwalk/", "title": "Catwalk", "url": "https://libertyhotel.com/wp-content/uploads/2016/10/restaurants-catwalk.jpg"}'::jsonb),
  ('058e3c50-6cef-4b5a-9a20-c2bbe73fbb47', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "crumblcookies.com", "source_url": "https://crumblcookies.com/stores/ma/boston-area/mamedford", "title": "Crumbl Cookies", "url": "https://crumbl.video/7f29257e-40b6-4cf7-9a5d-3ec2b9ac6c6b_CrumblStorefrontMedfordMA.jpg"}'::jsonb),
  ('5b8aeecd-8f91-4fda-8c62-8607ff84430d', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "deliciassalvadorenasrestaurant.com", "source_url": "https://deliciassalvadorenasrestaurant.com/", "title": "Delicias Salvadorenas", "url": "https://cdn.spotapps.co/spothopper/image/fetch/f_auto,q_auto:best,c_fit,h_1200/http://static.spotapps.co/spots/0b/6f795bd76f4ddcb550750390f52515/:original"}'::jsonb),
  ('293bf990-20b6-4b0b-965a-9afd062dc3a3', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "giacomos-melrose.com", "source_url": "https://giacomos-melrose.com/", "title": "Giacomo''s", "url": "https://img1.wsimg.com/isteam/ip/65fc3369-1d69-4add-8112-ced66a485380/4304d217-b094-4308-bf37-03b16f88836f.png"}'::jsonb),
  ('09f0f86d-3f88-4eca-8c8e-af7eda1412dd', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "haleyhouse.org", "source_url": "https://haleyhouse.org/hhbc/", "title": "Haley House Bakery Cafe", "url": "https://haleyhouse.org/wp-content/uploads/2024/12/Exterior-scaled-e1768321134667-1024x714.jpg"}'::jsonb),
  ('a6687d08-b960-4415-a876-453670c104b8', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "joesonnewbury.com", "source_url": "https://www.joesonnewbury.com/", "title": "Joe’s American Bar & Grill", "url": "https://irp.cdn-website.com/ece80536/dms3rep/multi/opt/joes-american-bar-grill-03_900xx4796-2698-0-240-1920w.jpg"}'::jsonb),
  ('ac1d4fcc-1aac-409b-b845-86a7fd5be7c1', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "legalseafoods.com", "source_url": "https://www.legalseafoods.com/locations/boston-logan-airport-terminal-b/", "title": "Legal Sea Foods", "url": "https://bunny-wp-pullzone-wnuvambueh.b-cdn.net/wp-content/uploads/2025/02/4-Terminal-B.jpg"}'::jsonb),
  ('5faf831f-f8d4-45ab-bc71-be32ca7efb4f', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "legalseafoods.com", "source_url": "https://www.legalseafoods.com/locations/boston-logan-airport-terminal-e/", "title": "Legal Sea Foods", "url": "https://bunny-wp-pullzone-wnuvambueh.b-cdn.net/wp-content/uploads/2025/02/4-Terminal-E2.jpg"}'::jsonb),
  ('95d72e9d-195d-485e-ba67-1762d3caf388', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "memoireboston.com", "source_url": "https://www.memoireboston.com/gallery", "title": "Memoire", "url": "https://cdn.prod.website-files.com/6ad271953b1b075db3bd592f/6ad2781fddf27281a37e3185_memoire-vip-lounge-red.webp"}'::jsonb),
  ('e3c1734d-2ffd-46af-aac6-9ccea0737d13', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "pigbeachbbq.com", "source_url": "https://www.pigbeachbbq.com/location/boston/", "title": "Pig Beach BBQ Boston", "url": "https://images.getbento.com/accounts/aad7dca043d6f5fa82e728507f80dbc2/media/images/83724PKL_SiteCroppedentered.JPG?w=1000&fit=max&auto=compress"}'::jsonb),
  ('56ee38f1-a46d-489b-80f1-f1966db2d195', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "quebradabakingco.com", "source_url": "https://www.quebradabakingco.com/locations/belmont/", "title": "Quebrada Baking Co.", "url": "https://www.quebradabakingco.com/wp-content/uploads/2026/01/Belmont-Location-Quebrada.webp"}'::jsonb),
  ('f97d029b-9d54-46f6-ac0e-fd48093d8209', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "sixwestbroad.com", "source_url": "https://www.sixwestbroad.com/", "title": "Six West", "url": "https://www.sixwestbroad.com/accounts/2503af28b03783c19677023ece24acf1/media/images/2267973142795_424447161787364_6925780252522184704_o_w-1000-fit-max-auto-compress-format.jpg"}'::jsonb),
  ('b11595fb-c61f-4597-a31d-76ec2a1f296e', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "faneuilhallmarketplace.com", "source_url": "https://faneuilhallmarketplace.com/go/steves-greek-cuisine", "title": "Steve''s Greek Cuisine", "url": "https://img.ctykit.com/cdn/ma-faneuil-hall/images/tr:w-900/steves-greek-stall.jpg"}'::jsonb),
  ('8d8e46af-cc60-41e2-a434-2445115fb575', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "taqueriaelbarrio.com", "source_url": "https://www.taqueriaelbarrio.com/", "title": "Taqueria el Barrio", "url": "https://images.squarespace-cdn.com/content/v1/5ca9d805a9ab957b855bb49c/1701725717203-VWBEJKN0GYD9T7AVSCDD/todotacos.jpg"}'::jsonb),
  ('6869f610-3cca-4f19-bf36-dd3f054cc3c4', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "tattebakery.com", "source_url": "https://tattebakery.com/locations/ma/brookline/1003-beacon-st/", "title": "Tatte Bakery", "url": "https://a.mktgcdn.com/p/-rmmoQwxeCI-o_oKHJsU1q5XfZafJekx0Y1BK90D4GU/500x1000.jpg"}'::jsonb),
  ('f5e03afd-171d-4fb0-a277-1acbd0ededb4', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "thepearlsouthbay.com", "source_url": "https://www.thepearlsouthbay.com/about", "title": "The Pearl", "url": "https://images.squarespace-cdn.com/content/v1/5c9fbe83840b1658fe83aa11/ded4ba2b-63c8-43a0-94f3-e3b1919a4224/IMG_3200+3.JPG"}'::jsonb),
  ('d8a36f46-fe28-45f7-b724-453f216fa5f4', '{"kind": "venue_website", "observed_at": "2026-12-16", "site": "tuscankitchen.com", "source_url": "https://www.tuscankitchen.com/location/tuscan-kitchen-seaport/", "title": "Tuscan Kitchen Seaport", "url": "https://images.getbento.com/accounts/323656e7d5131af9ca5df2603efdfe58/media/images/19392023-05-11_seaport_toscana_bar_2_of_3.jpg?w=3000&fit=crop&auto=compress"}'::jsonb)
) AS d(id, credit)
WHERE v.id::text = d.id
  AND v.photo_credit IS NULL
  AND v.photo_source IS NULL
  AND v.has_real_photo IS NOT TRUE
  AND v.image_url IS NULL
  AND v.cover_image_url IS NULL
  AND v.hidden_at IS NULL;
