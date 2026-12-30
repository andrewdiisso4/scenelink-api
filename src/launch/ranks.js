'use strict';
// Neighborhood ranks are status only. They are not points, money, or redeemable rewards.
// A venue counts once. Repeat check-ins at the same place do not raise the rank.
// Check-ins do not store a location, so there is no geofence to apply.
const RANKS = Object.freeze([
  Object.freeze({ id: 'neighborhood_regular', title: 'Neighborhood Regular', venues: 3, rule: 'Check in at 3 different venues in one neighborhood.' }),
  Object.freeze({ id: 'local_explorer', title: 'Local Explorer', venues: 10, rule: 'Check in at 10 different venues in one neighborhood.' }),
  Object.freeze({ id: 'city_insider', title: 'City Insider', rule: 'Be a Local Explorer in 3 neighborhoods, or check in at 25 different venues across Boston.' }),
  Object.freeze({ id: 'boston_legend', title: 'Boston Legend', rule: 'Be a Local Explorer in 8 neighborhoods, or check in at 60 different venues across Boston.' }),
]);

async function forUser(db, userId) {
  const rows = await db.query(`SELECT v.neighborhood, count(DISTINCT c.venue_id)::int AS venues
    FROM checkins c JOIN venues v ON v.id = c.venue_id
    WHERE c.user_id = $1 AND v.is_active IS TRUE AND COALESCE(v.neighborhood, '') <> ''
    GROUP BY v.neighborhood`, [userId]);
  const neighborhoods = rows.rows;
  const cityVenues = neighborhoods.reduce((sum, row) => sum + row.venues, 0);
  const explorers = neighborhoods.filter(row => row.venues >= 10);
  const earned = [];
  for (const row of neighborhoods) {
    if (row.venues >= 10) earned.push({ id: 'local_explorer', title: 'Local Explorer', neighborhood: row.neighborhood, venues: row.venues });
    else if (row.venues >= 3) earned.push({ id: 'neighborhood_regular', title: 'Neighborhood Regular', neighborhood: row.neighborhood, venues: row.venues });
  }
  if (explorers.length >= 3 || cityVenues >= 25) earned.push({ id: 'city_insider', title: 'City Insider', neighborhood: null, venues: cityVenues });
  if (explorers.length >= 8 || cityVenues >= 60) earned.push({ id: 'boston_legend', title: 'Boston Legend', neighborhood: null, venues: cityVenues });
  return {
    source: 'distinct_venue_checkins',
    status_only: true,
    redeemable: false,
    monetary_value: null,
    catalog: RANKS,
    earned,
    unlocks: explorers.map(row => ({ neighborhood: row.neighborhood, rank: 'Local Explorer', venues: row.venues })),
  };
}

module.exports = { RANKS, forUser };
