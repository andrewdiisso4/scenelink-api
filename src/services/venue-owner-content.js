'use strict';

const { safePublicHttps } = require('./venue-helpers');

/**
 * Load owner-managed photos and currently active promotions for a claimed venue.
 * Returns empty arrays when unclaimed or when the optional tables are absent.
 */
async function loadOwnerContent(pool, venueId, isClaimed) {
  if (!venueId || isClaimed !== true) {
    return { owner_photos: [], active_promos: [] };
  }
  const [photosResult, promosResult] = await Promise.all([
    pool.query(
      `SELECT id, url, caption, sort_order, created_at
         FROM venue_photos
        WHERE venue_id = $1
        ORDER BY sort_order ASC, created_at DESC
        LIMIT 12`,
      [venueId]
    ).catch(err => {
      if (err && (err.code === '42P01' || err.code === '42703')) return { rows: [] };
      throw err;
    }),
    pool.query(
      `SELECT id, title, description, image_url, starts_at, ends_at, created_at
         FROM venue_promos
        WHERE venue_id = $1
          AND is_active IS TRUE
          AND (starts_at IS NULL OR starts_at <= NOW())
          AND (ends_at IS NULL OR ends_at >= NOW())
        ORDER BY created_at DESC
        LIMIT 6`,
      [venueId]
    ).catch(err => {
      if (err && (err.code === '42P01' || err.code === '42703')) return { rows: [] };
      throw err;
    }),
  ]);

  const owner_photos = photosResult.rows
    .map(row => {
      const url = safePublicHttps(row.url);
      if (!url) return null;
      return {
        id: row.id,
        url,
        caption: typeof row.caption === 'string' && row.caption.trim() ? row.caption.trim().slice(0, 240) : null,
        sort_order: Number.isInteger(row.sort_order) ? row.sort_order : 0,
      };
    })
    .filter(Boolean);

  const active_promos = promosResult.rows
    .map(row => {
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      if (!title) return null;
      return {
        id: row.id,
        title: title.slice(0, 255),
        description: typeof row.description === 'string' && row.description.trim() ? row.description.trim().slice(0, 800) : null,
        image_url: safePublicHttps(row.image_url) || null,
        starts_at: row.starts_at || null,
        ends_at: row.ends_at || null,
      };
    })
    .filter(Boolean);

  return { owner_photos, active_promos };
}

module.exports = { loadOwnerContent };
