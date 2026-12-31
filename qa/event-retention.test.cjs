'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sendDueReminders, notifyFollowersOfNewEvents } = require('../src/services/event-retention');

test('migration adds follows and reminders without dropping existing rows', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/059_event_follows_reminders.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS event_follows/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS event_reminders/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS attraction_name/);
  assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM events/i);
});

test('due reminders notify once and skip members who already received that notice', async () => {
  const inserts = [];
  const db = {
    async query(text, params) {
      if (text.includes('FROM event_reminders')) {
        return { rows: [{ user_id: 'u1', id: 'e1', title: 'Fictional Show', date: '2026-12-31', start_time: '20:00:00', kind: 'morning_of' }] };
      }
      if (text.startsWith('INSERT INTO event_reminder_log')) {
        inserts.push(params);
        return { rows: inserts.length === 1 ? [{ event_id: 'e1' }] : [] };
      }
      if (text.startsWith('INSERT INTO notifications')) return { rows: [] };
      if (text.startsWith('SELECT email')) return { rows: [] };
      return { rows: [] };
    },
  };
  const first = await sendDueReminders(db, { now: () => new Date('2026-12-31T15:00:00Z'), log: { log() {} } });
  const second = await sendDueReminders(db, { now: () => new Date('2026-12-31T15:00:00Z'), log: { log() {} } });
  assert.equal(first.sent, 1);
  assert.equal(second.sent, 0);
});

test('follow notices go only to followers of that venue or attraction', async () => {
  const notices = [];
  const db = {
    async query(text, params) {
      if (text.includes('FROM events WHERE id')) return { rows: [{ id: 'e1', title: 'New Night', venue_id: 'v1', attraction_key: 'A1', date: '2027-01-02' }] };
      if (text.includes('FROM event_follows')) {
        assert.equal(params[0], 'v1');
        assert.equal(params[1], 'A1');
        return { rows: [{ user_id: 'follower' }] };
      }
      if (text.startsWith('INSERT INTO event_follow_notice_log')) return { rows: [{ event_id: 'e1' }] };
      if (text.startsWith('INSERT INTO notifications')) { notices.push(params); return { rows: [] }; }
      return { rows: [] };
    },
  };
  assert.equal(await notifyFollowersOfNewEvents(db, ['e1']), 1);
  assert.equal(notices[0][0], 'follower');
  assert.equal(notices[0][1], 'followed_event');
});
