'use strict';
// In-app event reminders and follow notices. Email is sent only when the existing
// mailer is already configured and the member's email is verified. Push is unused:
// this app has no configured VAPID sender.
const { EVENT_TODAY_SQL } = require('./event-calendar');
const mailer = require('./mailer');

const LOCK_KEY = 728341902;

async function notifyUser(db, userId, type, eventId, data) {
  await db.query(
    `INSERT INTO notifications (user_id, actor_id, type, ref_type, ref_id, data)
     VALUES ($1, NULL, $2, 'event', $3, $4::jsonb)`,
    [userId, type, eventId, JSON.stringify(data || {})]
  );
}

async function enableReminder(db, userId, eventId) {
  await db.query(
    `INSERT INTO event_reminders (user_id, event_id, enabled) VALUES ($1, $2, true)
     ON CONFLICT (user_id, event_id) DO UPDATE SET enabled=true, updated_at=NOW()`,
    [userId, eventId]
  );
}

async function setReminder(db, userId, eventId, enabled) {
  await db.query(
    `INSERT INTO event_reminders (user_id, event_id, enabled) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, event_id) DO UPDATE SET enabled=EXCLUDED.enabled, updated_at=NOW()`,
    [userId, eventId, !!enabled]
  );
}

async function followTarget(db, userId, kind, targetKey, label) {
  if (!['venue', 'attraction'].includes(kind) || !targetKey) return null;
  const r = await db.query(
    `INSERT INTO event_follows (user_id, kind, target_key, label) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, kind, target_key) DO UPDATE SET label=COALESCE(EXCLUDED.label, event_follows.label)
     RETURNING kind, target_key, label, created_at`,
    [userId, kind, String(targetKey).slice(0, 120), label ? String(label).slice(0, 200) : null]
  );
  return r.rows[0];
}

async function unfollowTarget(db, userId, kind, targetKey) {
  const r = await db.query(
    'DELETE FROM event_follows WHERE user_id=$1 AND kind=$2 AND target_key=$3 RETURNING target_key',
    [userId, kind, String(targetKey)]
  );
  return r.rows.length > 0;
}

async function listFollows(db, userId) {
  const r = await db.query(
    'SELECT kind, target_key, label, created_at FROM event_follows WHERE user_id=$1 ORDER BY created_at DESC, kind, target_key',
    [userId]
  );
  return r.rows;
}

async function membership(db, userId, event) {
  if (!userId || !event) return { following_venue: false, following_attraction: false, reminder_enabled: false };
  const venueKey = event.venue_id || null;
  const attractionKey = event.attraction_key || null;
  const r = await db.query(
    `SELECT
       EXISTS(SELECT 1 FROM event_follows WHERE user_id=$1 AND kind='venue' AND target_key=$2) AS following_venue,
       EXISTS(SELECT 1 FROM event_follows WHERE user_id=$1 AND kind='attraction' AND target_key=$3) AS following_attraction,
       EXISTS(SELECT 1 FROM event_reminders WHERE user_id=$1 AND event_id=$4 AND enabled IS TRUE) AS reminder_enabled`,
    [userId, venueKey, attractionKey, event.id]
  );
  return r.rows[0];
}

async function notifyFollowersOfNewEvents(db, eventIds) {
  if (!eventIds || !eventIds.length) return 0;
  const events = await db.query(
    `SELECT id, title, venue_id, attraction_key, to_char(date,'YYYY-MM-DD') AS date
     FROM events WHERE id = ANY($1::uuid[]) AND is_active IS TRUE`,
    [eventIds]
  );
  let sent = 0;
  for (const event of events.rows) {
    const followers = await db.query(
      `SELECT DISTINCT user_id FROM event_follows
       WHERE (kind='venue' AND target_key=$1) OR (kind='attraction' AND target_key=$2)`,
      [event.venue_id, event.attraction_key]
    );
    for (const row of followers.rows) {
      const log = await db.query(
        `INSERT INTO event_follow_notice_log (user_id, event_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING event_id`,
        [row.user_id, event.id]
      );
      if (!log.rows.length) continue;
      await notifyUser(db, row.user_id, 'followed_event', event.id, {
        message: (event.title || 'A followed event') + ' was just listed.',
        title: event.title, date: event.date, href: '/events/' + event.id,
      });
      sent++;
    }
  }
  return sent;
}

function bostonHour(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now));
}

async function maybeEmail(db, userId, subject, text) {
  if (!mailer.isReady || !mailer.isReady()) return false;
  const user = await db.query('SELECT email, email_verified FROM users WHERE id=$1 AND is_active IS TRUE', [userId]);
  if (!user.rows[0] || user.rows[0].email_verified !== true || !user.rows[0].email) return false;
  const result = await mailer.sendMail({ to: user.rows[0].email, subject, text, privateLog: true });
  return !!(result && result.ok);
}

async function sendDueReminders(db, { now = () => new Date(), log = console } = {}) {
  const hour = bostonHour(now());
  const due = await db.query(
    `SELECT r.user_id, e.id, e.title, to_char(e.date,'YYYY-MM-DD') AS date, e.start_time,
            CASE WHEN e.date = ${EVENT_TODAY_SQL} THEN 'morning_of' ELSE 'day_before' END AS kind
     FROM event_reminders r
     JOIN events e ON e.id=r.event_id
     WHERE r.enabled IS TRUE AND e.is_active IS TRUE AND e.source_review_status='reviewed'
       AND e.date >= ${EVENT_TODAY_SQL} AND e.date <= (${EVENT_TODAY_SQL} + 1)
       AND (
         (e.date = (${EVENT_TODAY_SQL} + 1) AND $1 >= 10)
         OR (e.date = ${EVENT_TODAY_SQL} AND $1 >= 8)
       )`,
    [hour]
  );
  let sent = 0;
  for (const row of due.rows) {
    const logRow = await db.query(
      `INSERT INTO event_reminder_log (user_id, event_id, kind) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING event_id`,
      [row.user_id, row.id, row.kind]
    );
    if (!logRow.rows.length) continue;
    const when = row.kind === 'morning_of' ? 'today' : 'tomorrow';
    const message = (row.title || 'Your event') + ' is ' + when + '. RSVP is not a ticket.';
    await notifyUser(db, row.user_id, 'event_reminder', row.id, {
      message, title: row.title, date: row.date, href: '/events/' + row.id, kind: row.kind,
    });
    await maybeEmail(db, row.user_id, 'SceneLink reminder: ' + (row.title || 'your event'), message + '\nhttps://scenelink.app/events/' + row.id).catch(() => {});
    sent++;
  }
  if (sent) log.log('[events] reminders sent=' + sent);
  return { sent, checked: due.rows.length };
}

let timer = null;
function start(pool, { env = process.env, log = console } = {}) {
  if (env.NODE_ENV === 'test' || env.EVENT_REMINDERS_ENABLED === 'false') return null;
  const run = () => sendDueReminders(pool, { log }).catch(err => log.error('[events] reminders failed:', String(err && err.message || err).slice(0, 160)));
  const first = setTimeout(run, 45000); first.unref?.();
  timer = setInterval(run, 15 * 60 * 1000); timer.unref?.();
  log.log('[events] in-app reminders every 15m');
  return timer;
}

module.exports = {
  notifyUser, enableReminder, setReminder, followTarget, unfollowTarget, listFollows,
  membership, notifyFollowersOfNewEvents, sendDueReminders, start, LOCK_KEY,
};
