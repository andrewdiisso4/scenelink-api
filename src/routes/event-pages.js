'use strict';
// Shareable event pages. Netlify proxies /events/* here; /events itself stays the static list.
const express = require('express');
const pool = require('../config/database');
const {EVENT_COLUMNS, PUBLIC_EVENT, publicEvent} = require('../launch/events');
const {EVENT_STILL_LISTED_SQL} = require('../services/event-calendar');
const {groupEventSlots} = require('../services/event-grouping');
const {renderEventPage, renderEventNotFound} = require('../services/event-html');

const router = express.Router();
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

router.get('/events/:key', async (req, res, next) => {
  const m = UUID.exec(String(req.params.key || ''));
  if (!m) return res.status(404).set('Cache-Control', 'public, max-age=60').type('html').send(renderEventNotFound());
  const id = m[1].toLowerCase();
  if (req.params.key !== id) return res.redirect(301, '/events/' + id);
  try {
    const r = await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE e.id=$1 AND ${PUBLIC_EVENT()}`, [id]);
    if (!r.rows.length) return res.status(404).set('Cache-Control', 'public, max-age=60').type('html').send(renderEventNotFound());
    const event = publicEvent(r.rows[0]);
    const listed = (await pool.query(`SELECT ${EVENT_STILL_LISTED_SQL} AS listed FROM events e WHERE e.id=$1`, [id])).rows[0];
    if (!listed || listed.listed !== true) {
      return res.status(404).set('Cache-Control', 'public, max-age=60').set('X-Robots-Tag', 'noindex').type('html').send(renderEventNotFound());
    }
    const sib = await pool.query(`SELECT ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE ${PUBLIC_EVENT()} AND e.date=$1::date AND lower(e.title)=lower($2) ORDER BY e.start_time NULLS LAST, e.id LIMIT 60`, [event.date, event.title]);
    const card = groupEventSlots(sib.rows.map(publicEvent)).find(c => c.slots.some(s => s.id === event.id));
    if (card && card.grouped) event.slots = card.slots;
    const more = await pool.query(`SELECT * FROM (SELECT DISTINCT ON (lower(e.title)) ${EVENT_COLUMNS} FROM events e LEFT JOIN venues v ON v.id=e.venue_id
      WHERE ${PUBLIC_EVENT()} AND ${EVENT_STILL_LISTED_SQL} AND e.id<>$1 AND lower(e.title)<>lower($3) AND (e.category=$2::text OR $2::text IS NULL)
      ORDER BY lower(e.title), e.date, e.start_time NULLS LAST) x ORDER BY date, start_time NULLS LAST LIMIT 4`, [id, event.category || null, event.title]);
    res.set('Cache-Control', 'public, max-age=300');
    res.set('X-Robots-Tag', 'index, follow');
    res.type('html').send(renderEventPage(event, {more: more.rows.map(publicEvent)}));
  } catch (err) {
    console.error('[event-page]', err.message);
    res.status(503).type('html').send('<!DOCTYPE html><html lang="en"><title>Event unavailable | SceneLink</title><body><h1>Event page unavailable</h1><p>Please try again shortly.</p><p><a href="/events">See all events</a></p></body></html>');
  }
});

module.exports = router;
