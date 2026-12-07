'use strict';
const rateLimit = require('express-rate-limit');
const H = require('./shared');
const {availableVenueSQL} = require('../services/venue-helpers');
const {fetchPhoto, enabled} = require('../services/google-place-photos');
function install({router,pool}) {
  const limit = rateLimit({windowMs:60000,max:12,standardHeaders:true,legacyHeaders:false,
    message:{error:'Please wait a minute before loading another venue photo.'}});
  router.get('/venues/:identifier/photos', H.noStore, limit, H.wrap(async(req,res) => {
    if (!enabled()) throw new H.HttpError(503,'Venue photos are not connected yet.','GOOGLE_PHOTOS_DISABLED');
    const id = H.id(req.params.identifier,'venue');
    const index = H.integer(req.query.index,0,0,9,'photo'), width = H.integer(req.query.width,1200,100,1600,'photo width');
    // A reviewed duplicate is hidden from discovery, but existing saves and
    // direct venue links retain that exact ID. Match detail/rating availability
    // here; fetchPhoto still independently verifies the provider place identity.
    // Discovery can derive a legacy thumbnail hint from image_url when no
    // photo-name list exists. Preserve that hint for the same fresh identity
    // check; it never authorizes replaying the historical media URL.
    const found = await pool.query(`SELECT id,name,address,city,state,google_place_id,google_photo_names,image_url AS thumbnail_url FROM venues v WHERE id=$1 AND ${availableVenueSQL('v')}`,[id]);
    if (!found.rows.length) throw new H.HttpError(404,'Venue not found');
    res.json(await fetchPhoto(found.rows[0],{index,width}));
  }));
}
module.exports = {install};
