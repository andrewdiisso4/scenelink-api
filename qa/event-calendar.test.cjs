'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {EVENT_TIME_ZONE,EVENT_TODAY_SQL}=require('../src/services/event-calendar');
test('Boston event date survives UTC midnight and expires at local midnight, including DST',async()=>{
  const db=new PGlite();
  try {
    const fixtures=[
      ['2026-11-18T00:00:00Z','2026-11-17'],
      ['2026-11-18T04:59:59Z','2026-11-17'],
      ['2026-11-18T05:00:00Z','2026-11-18'],
      ['2026-07-18T03:59:59Z','2026-07-17'],
      ['2026-07-18T04:00:00Z','2026-07-18'],
      ['2026-03-08T06:59:59Z','2026-03-08'],
      ['2026-03-08T07:00:00Z','2026-03-08'],
      ['2026-11-01T05:59:59Z','2026-11-01'],
      ['2026-11-01T06:00:00Z','2026-11-01'],
    ];
    for(const zone of ['UTC','Asia/Tokyo','America/Los_Angeles']) {
      await db.exec(`SET TIME ZONE '${zone}'`);
      for(const [instant,date] of fixtures) {
        const expression=EVENT_TODAY_SQL.replace('CURRENT_TIMESTAMP','$1::timestamptz');
        const result=await db.query(`SELECT to_char(${expression},'YYYY-MM-DD') AS day,
          ($2::date >= ${expression}) AS visible_today,
          (($2::date - 1) >= ${expression}) AS visible_yesterday`,[instant,date]);
        assert.deepEqual(result.rows[0],{day:date,visible_today:true,visible_yesterday:false});
      }
    }
    assert.equal(EVENT_TIME_ZONE,'America/New_York');
  } finally {await db.close();}
});
test('same-day listings expire after the published end or three hours after start',async()=>{
  const {EVENT_STILL_LISTED_SQL}=require('../src/services/event-calendar');
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE events(id int, date date, start_time time, end_time time)`);
    await db.exec(`INSERT INTO events VALUES
      (1,'2027-01-01','12:00','14:00'),
      (2,'2027-01-01','16:00',NULL),
      (3,'2027-01-01','22:00',NULL),
      (4,'2027-01-02','19:00',NULL)`);
    const sql=EVENT_STILL_LISTED_SQL
      .replaceAll(`(CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date`, `'2027-01-01'::date`)
      .replaceAll(`(CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::time`, `'19:15'::time`);
    const rows=(await db.query(`SELECT id FROM events e WHERE ${sql} ORDER BY id`)).rows.map(r=>r.id);
    assert.deepEqual(rows,[3,4]);
  } finally { await db.close(); }
});
test('listing, new RSVPs, concierge and admin use shared calendar; historical access remains',()=>{
  const source=p=>fs.readFileSync(path.join(__dirname,'../',p),'utf8');
  const events=source('src/launch/events.js');
  const concierge=source('src/services/concierge-event-search.js');
  for(const text of [events,concierge,source('src/routes/adminEvents.js')]) {
    assert.match(text,/EVENT_TODAY_SQL/);assert.doesNotMatch(text,/CURRENT_DATE/);
  }
  assert.match(events,/conditions\.push\(EVENT_STILL_LISTED_SQL\)/);
  assert.doesNotMatch(events,/include_past/);
  assert.match(events,/upcoming\?`AND \$\{EVENT_STILL_LISTED_SQL\}/);
  assert.match(source('src/routes/concierge.js'),/queryConciergeEvents\(pool, intent/);
  assert.match(concierge,/EVENT_TODAY_SQL/);
  const history=events.split("router.get('/events/rsvps/mine'")[1].split("router.get('/events/follows/mine'")[0];
  assert.doesNotMatch(history,/EVENT_TODAY_SQL|DELETE FROM|UPDATE events/);
});

test('event integration fixtures use the same Boston day as public filtering',()=>{
  for(const file of ['connected-launch-integration.cjs','event-ingestion-integration.cjs']) {
    const text=fs.readFileSync(path.join(__dirname,file),'utf8');
    assert.match(text,/EVENT_TODAY_SQL/);assert.doesNotMatch(text,/CURRENT_DATE/);
  }
});
