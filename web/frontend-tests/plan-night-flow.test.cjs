'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../frontend');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('plan night flow keeps RSVP, vote, and booking as one honest sequence', () => {
  const plans = read('js/sl-connected-plans.js');
  assert.match(plans, /slp-night-flow/);
  assert.match(plans, /SceneLink does not confirm reservations/);
  assert.match(plans, /Not a venue booking/);
  assert.match(plans, /A confirmed plan date is required before exporting to calendar/);
  assert.doesNotMatch(plans, /SceneLink confirmed/);
  assert.match(read('css/sl-connected.css'), /\.slp-night-flow/);
});

test('notification copy covers canonical friend, plan invite, and RSVP types', () => {
  const social = read('js/sl-social-integration-9a.js');
  assert.match(social, /friend_accepted/);
  assert.match(social, /room_invitation/);
  assert.match(social, /room_rsvp/);
  assert.match(social, /This is not a reservation/);
  const bell = read('js/sl-notifications-bell.js');
  assert.match(bell, /friend_accepted/);
  assert.match(bell, /room_invitation/);
  assert.match(bell, /room_rsvp/);
});
