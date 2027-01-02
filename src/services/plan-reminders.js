'use strict';
// In-app plan reminders and post-night review prompts. Email only through the
// existing mailer, and only to verified addresses. Never claims a table is booked.
const mailer = require('./mailer');
const { EVENT_TODAY_SQL } = require('./event-calendar');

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

async function notifyPlan(db, userId, type, roomId, data) {
  await db.query(
    `INSERT INTO notifications (user_id, actor_id, type, ref_type, ref_id, data)
     VALUES ($1, NULL, $2, 'room', $3, $4::jsonb)`,
    [userId, type, roomId, JSON.stringify(data)]
  );
}

async function sendDuePlanReminders(db, { now = () => new Date(), log = console } = {}) {
  const hour = bostonHour(now());
  const due = await db.query(
    `SELECT r.id, r.name, to_char(r.event_date,'YYYY-MM-DD') AS event_date, r.owner_id,
            CASE WHEN r.event_date = ${EVENT_TODAY_SQL} THEN 'morning_of' ELSE 'day_before' END AS kind
       FROM launch_rooms r
      WHERE r.state IN ('planning','confirmed')
        AND r.event_date IS NOT NULL
        AND r.event_date >= ${EVENT_TODAY_SQL}
        AND r.event_date <= (${EVENT_TODAY_SQL} + 1)
        AND (
          (r.event_date = (${EVENT_TODAY_SQL} + 1) AND $1 >= 10)
          OR (r.event_date = ${EVENT_TODAY_SQL} AND $1 >= 8)
        )`,
    [hour]
  );
  let sent = 0;
  for (const room of due.rows) {
    const members = await db.query(
      `SELECT $1::uuid AS user_id
       UNION
       SELECT m.user_id FROM launch_room_members m
        WHERE m.room_id=$2 AND m.status='accepted'
          AND COALESCE(m.rsvp_status,'going') IN ('going','maybe')`,
      [room.owner_id, room.id]
    );
    for (const member of members.rows) {
      const logged = await db.query(
        `INSERT INTO launch_room_reminder_log (user_id, room_id, kind) VALUES ($1,$2,$3)
         ON CONFLICT DO NOTHING RETURNING room_id`,
        [member.user_id, room.id, room.kind]
      );
      if (!logged.rows.length) continue;
      const when = room.kind === 'morning_of' ? 'today' : 'tomorrow';
      const message = (room.name || 'Your plan') + ' is ' + when + '. This is not a venue reservation.';
      await notifyPlan(db, member.user_id, 'room_reminder', room.id, {
        message, name: room.name, date: room.event_date, href: '/plan-with-friends?room_id=' + room.id, kind: room.kind,
      });
      await maybeEmail(db, member.user_id, 'SceneLink reminder: ' + (room.name || 'your plan'), message + '\nhttps://scenelink.app/plan-with-friends?room_id=' + room.id).catch(() => {});
      sent++;
    }
  }

  if (hour >= 11) {
    const past = await db.query(
      `SELECT r.id, r.name, r.owner_id, r.selected_venue_id, v.name AS venue_name, to_char(r.event_date,'YYYY-MM-DD') AS event_date
         FROM launch_rooms r
         LEFT JOIN venues v ON v.id=r.selected_venue_id
        WHERE r.state='confirmed' AND r.event_date IS NOT NULL
          AND r.event_date < ${EVENT_TODAY_SQL}
          AND r.event_date >= (${EVENT_TODAY_SQL} - 3)`
    );
    for (const room of past.rows) {
      const members = await db.query(
        `SELECT $1::uuid AS user_id
         UNION
         SELECT m.user_id FROM launch_room_members m
          WHERE m.room_id=$2 AND m.status='accepted' AND COALESCE(m.rsvp_status,'going')='going'`,
        [room.owner_id, room.id]
      );
      for (const member of members.rows) {
        const logged = await db.query(
          `INSERT INTO launch_room_reminder_log (user_id, room_id, kind) VALUES ($1,$2,'review_prompt')
           ON CONFLICT DO NOTHING RETURNING room_id`,
          [member.user_id, room.id]
        );
        if (!logged.rows.length) continue;
        const venue = room.venue_name || 'the venue';
        const message = 'How was ' + venue + '? Leave a review if you went.';
        await notifyPlan(db, member.user_id, 'room_review_prompt', room.id, {
          message, venue_id: room.selected_venue_id, venue_name: room.venue_name,
          href: room.selected_venue_id ? '/explore?venue=' + room.selected_venue_id : '/plan-with-friends?room_id=' + room.id,
        });
        sent++;
      }
    }
  }
  if (sent) log.log('[plans] reminders sent=' + sent);
  return { sent };
}

let timer = null;
function start(pool, { env = process.env, log = console } = {}) {
  if (env.NODE_ENV === 'test' || env.PLAN_REMINDERS_ENABLED === 'false') return null;
  const run = () => sendDuePlanReminders(pool, { log }).catch(err => log.error('[plans] reminders failed:', String(err && err.message || err).slice(0, 160)));
  const first = setTimeout(run, 50000); first.unref?.();
  timer = setInterval(run, 15 * 60 * 1000); timer.unref?.();
  log.log('[plans] in-app reminders every 15m');
  return timer;
}

module.exports = { start, sendDuePlanReminders, bostonHour };
