'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const overview = require('../frontend/js/sl-business-overview.js');

test('listing strength counts only fields present on the venue record', () => {
  const empty = overview.scoreListing({venue:{}, photoCount:0, eventCount:0});
  assert.equal(empty.percent, 0);
  assert.equal(empty.missing.length, 8);
  const partial = overview.scoreListing({
    venue:{hours_display:'Tue-Sat 5-10', description:'A neighborhood restaurant', website:'https://example.test', phone:'6175550100', type:'restaurant', reservation_url:'https://example.test/reserve'},
    photoCount:2,
    eventCount:0,
  });
  assert.equal(partial.done, 7);
  assert.equal(partial.percent, 88);
  assert.deepEqual(partial.missing.map(item => item.id), ['events']);
  const full = overview.scoreListing({
    venue:{hours_display:'Daily', description:'Open late', website:'https://example.test', phone:'6175550100', type:'bar', menu_url:'https://example.test/menu'},
    photoCount:1,
    eventCount:1,
  });
  assert.equal(full.percent, 100);
  assert.equal(full.missing.length, 0);
});

test('overview KPI cards use the analytics payload and do not invent plan adds', async t => {
  const root = path.resolve(__dirname, '../frontend');
  const owner = {id:'owner-fixture', role:'business', status:'active', venue_id:'venue-fixture', tier:'starter', owner_name:'Elena Park', email:'owner@example.test', venue_name:'Fixture Café',
    venue:{id:'venue-fixture', name:'Fixture Café', slug:'fixture-cafe', is_active:true, type:'cafe', neighborhood:'Fenway', hours_display:'Daily', description:'Coffee', website:'https://example.test', phone:'6175550100', reservation_url:'https://example.test/book'}};
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'business.html'), 'utf8'), {url:'https://fixture.test/business-dashboard', runScripts:'outside-only'});
  const w = dom.window;
  t.after(() => w.close());
  w.TextEncoder = TextEncoder;
  w.localStorage.setItem('sl_biz_token', 'fixture');
  w.fetch = async url => {
    const reply = data => ({ok:true, status:200, json:async () => data});
    if (url === '/api/business/me') return reply({user:owner});
    if (String(url).includes('/analytics?')) return reply({
      ok:true, venue_id:owner.venue_id, window_days:30, total:9,
      metrics:['save','checkin','review_post','booking_click'],
      counts:{save:4, checkin:2, review_post:1, booking_click:2},
      overview:{
        tracking_started:'2026-11-02T12:00:00.000Z',
        plans_tracked:false,
        cards:[
          {key:'view', label:'Profile views', value:12, previous:7, tracked:true},
          {key:'save', label:'Saves', value:4, previous:4, tracked:true},
          {key:'checkin', label:'Check-ins', value:2, previous:0, tracked:true},
          {key:'website_click', label:'Website clicks', value:3, previous:1, tracked:true},
        ],
        series:[{date:'2026-12-01', views:2, saves:1}],
      },
    });
    if (String(url).includes('/venues')) return reply({venues:[{...owner.venue, is_primary:true}]});
    if (String(url).includes('/photos')) return reply({photos:[{id:'p1'}]});
    if (String(url).includes('/events')) return reply({events:[
      {id:'e1', title:'Tuesday carnitas night', date:'2027-01-07', start_time:'19:30:00'},
      {id:'e2', title:'Late kitchen', date:'2027-01-08'},
    ]});
    if (String(url).includes('/reviews')) return reply({reviews:[], venue_id:owner.venue_id});
    if (String(url).includes('/promos')) return reply({promos:[]});
    if (String(url).includes('/team')) return reply({members:[]});
    return reply({});
  };
  for (const script of w.document.scripts) {
    if (!script.src && (!script.type || script.type === 'text/javascript')) w.eval(script.textContent);
    if (script.src && /\/sl-(?:entitlements|business-access|business-overview|qr|business-app|reset-password)\.js/.test(script.src)) {
      w.eval(fs.readFileSync(path.join(root, new URL(script.src).pathname), 'utf8'));
    }
  }
  for (let i = 0; i < 20 && !/carnitas|upcoming events/i.test(w.document.getElementById('bdOverviewEvents').textContent); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const text = w.document.getElementById('bdKpiRow').textContent;
  assert.match(text, /Profile views/);
  assert.match(text, /12/);
  assert.match(text, /\+5 vs previous 30 days/);
  assert.match(text, /Saves/);
  assert.match(text, /Same as previous 30 days/);
  assert.match(text, /Check-ins/);
  assert.match(text, /Website clicks/);
  assert.equal(w.document.getElementById('bdKpiNote'), null);
  assert.doesNotMatch(text, /Plans with your venue/);
  assert.doesNotMatch(w.document.body.textContent, /Plan adds are not tracked/);
  assert.match(w.document.getElementById('bdPreviewMeta').textContent, /^Cafe · Fenway$/);
  assert.match(w.document.getElementById('bdShareUrl').value, /\/venues\/fixture-cafe$/);
  assert.match(w.document.getElementById('bdGreeting').textContent, /^Good (morning|afternoon|evening), Elena$/);
  assert.match(w.document.getElementById('bdStrengthScore').textContent, /%/);
  assert.match(w.document.getElementById('bdOverviewEvents').textContent, /Thu, Jan 7 · 7:30 PM/);
  assert.match(w.document.getElementById('bdOverviewEvents').textContent, /Fri, Jan 8/);
  assert.doesNotMatch(w.document.getElementById('bdOverviewEvents').textContent, /2027-01-0/);
});
