'use strict';
const rateLimit = require('express-rate-limit');
const H = require('./shared');
const {availableVenueSQL} = require('../services/venue-helpers');
const {fetchRating, enabled} = require('../services/google-place-ratings');
function install({router,pool}) {
  const limit = rateLimit({windowMs:60000,max:12,standardHeaders:true,legacyHeaders:false,
    message:{error:'Please wait a minute before loading another Google rating.'}});
  router.get('/venues/:identifier/google-rating', H.noStore, limit, H.wrap(async(req,res)=>{
    if (!enabled()) throw new H.HttpError(503,'Google ratings are not connected yet.','GOOGLE_RATINGS_DISABLED');
    const id = H.id(req.params.identifier,'venue');
    const found = await pool.query(`SELECT id,name,address,city,state,google_place_id FROM venues v WHERE id=$1 AND ${availableVenueSQL('v')}`,[id]);
    if (!found.rows.length) throw new H.HttpError(404,'Venue not found');
    res.json(await fetchRating(found.rows[0]));
  }));
}
module.exports = {install};
