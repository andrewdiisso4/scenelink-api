'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM, VirtualConsole} = require('jsdom');
const concierge = fs.readFileSync(path.join(__dirname, '../frontend/js/ai-concierge-v5.js'), 'utf8');
const connected = fs.readFileSync(path.join(__dirname, '../frontend/js/sl-connected-api.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) {
    for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 2)); }
    assert.fail('The private-shortlist interaction did not settle');
}
const deferred = () => { let resolve; return {promise: new Promise(r => { resolve = r; }), resolve}; };
const venue = i => ({id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), name: 'Fixture venue ' + i,
    type: i === 1 ? 'restaurant' : 'bar', metrics_status: 'unverified', booking: {status: 'not_available'}});
const json = (data, status = 200) => ({ok: status >= 200 && status < 300, status, json: async () => data});
const basicPlan = () => ({title: 'Friday dinner <and drinks>', date: '2026-12-04', summary: 'Meet after work.',
    stops: [{venueId: venue(1).id, notes: 'Discuss menus with the group.'}, {venueId: venue(2).id, bestTime: '8 PM'}]});

async function browser(t, options = {}) {
    const console = new VirtualConsole(), errors = [], calls = [], rooms = new Map();
    console.on('jsdomError', error => errors.push(error.message));
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        url: 'https://scenelink.test/tonight', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console
    });
    const w = dom.window, d = w.document, timeout = w.setTimeout.bind(w), clearTimeout = w.clearTimeout.bind(w);
    const openingFocus = new Map();
    // Keep request deadlines real while shortening presentation animation only.
    w.setTimeout = (fn, ms, ...args) => {
        if (ms === 300 && options.holdOpeningFocus) {
            const id = timeout(() => {}, 60000); openingFocus.set(id, () => fn(...args)); return id;
        }
        return timeout(fn, ms >= 1000 ? ms : Math.min(ms || 0, 5), ...args);
    };
    w.clearTimeout = id => { openingFocus.delete(id); clearTimeout(id); };
    let token = options.guest ? '' : 'fixture-account-a', conciergeCalls = 0;
    const available = new Map((options.venues || [venue(1), venue(2), venue(3)]).map(row => [row.id, row]));
    w.SLAuth = {token: () => token};
    function create(call) {
        const body = call.body;
        if (!rooms.has(body.client_id)) rooms.set(body.client_id, {id: body.client_id, owner: call.token, is_owner: true,
            name: body.name, description: body.description, event_date: body.event_date, state: 'planning', revision: 1,
            options: [], members: []});
        return json({room: {...rooms.get(body.client_id)}}, 201);
    }
    function add(call) {
        const parts = call.path.split('/'), room = rooms.get(parts[3]), row = available.get(parts[5]);
        if (!room || room.owner !== call.token) return json({error: 'Plan unavailable'}, 404);
        if (room.state !== 'planning') return json({error: 'Reopen the plan before changing its options or votes', code: 'ROOM_CLOSED'}, 409);
        if (!row) return json({error: 'Venue unavailable'}, 404);
        if (!room.options.some(option => option.venue_id === row.id)) room.options.push({venue_id: row.id, name: row.name, is_active: true});
        room.revision++;
        return json({ok: true, revision: room.revision});
    }
    w.fetch = async (input, req = {}) => {
        const call = {path: String(input), method: req.method || 'GET', body: req.body ? JSON.parse(req.body) : undefined,
            token: req.headers?.Authorization || '', req};
        assert(call.path.startsWith('/api/'), 'Only the real same-origin API contract is used'); calls.push(call);
        const override = options.intercept?.(call, {rooms, available, create, add, json});
        if (override !== undefined) return await override;
        if (call.path === '/api/concierge/capabilities') return json({ai_pilot: false});
        if (call.path === '/api/concierge/suggestions') return json({suggestions: []});
        if (call.path === '/api/concierge') {
            const rows = options.directory ? [venue(++conciergeCalls)] : [...available.values()];
            return json({ok: true, source: 'rule-based', response: 'Fixture directory options', venues: rows,
                itinerary: options.directory ? null : options.plan || basicPlan()});
        }
        if (/^\/api\/venues\//.test(call.path)) return available.has(call.path.split('/')[3])
            ? json(available.get(call.path.split('/')[3])) : json({error: 'Venue not found'}, 404);
        if (call.path === '/api/rooms' && call.method === 'POST') return create(call);
        if (/^\/api\/rooms\/[^/]+\/options\/[^/]+$/.test(call.path) && call.method === 'PUT') return add(call);
        if (/^\/api\/rooms\/[^/]+$/.test(call.path) && call.method === 'GET') {
            const room = rooms.get(call.path.split('/')[3]);
            if (!room || room.owner !== call.token) return json({error: 'Plan unavailable'}, 404);
            return json({room: {...room, options: room.options.map(option => ({...option, is_active: available.has(option.venue_id)}))}});
        }
        throw new Error('Unexpected API call ' + call.method + ' ' + call.path);
    };
    w.eval(connected); w.eval(concierge);
    await until(() => w.SLConcierge);
    async function ask(message = options.directory ? 'Dinner then drinks' : 'Find venue options in Back Bay') {
        w.SLConcierge.draft(message);
        d.querySelector('.slc-send').click();
        await until(() => d.querySelector('[data-action="invite-friends"]'));
    }
    const review = () => d.querySelector('.slc-shortlist-review');
    const status = () => review()?.querySelector('[data-shortlist-status]').textContent || '';
    async function preview() {
        d.querySelector('[data-action="invite-friends"]').click();
        await until(() => review() && review().getAttribute('aria-busy') !== 'true');
    }
    function submit() { review().querySelector('form').dispatchEvent(new w.Event('submit', {bubbles: true, cancelable: true})); }
    const writes = () => calls.filter(call => call.method !== 'GET' && call.path !== '/api/concierge');
    t.after(() => { assert.deepEqual(errors, []); w.close(); });
    return {w, d, calls, rooms, available, ask, preview, review, status, submit, writes,
        finishOpeningFocus() { for (const [id, fn] of openingFocus) { w.clearTimeout(id); fn(); } },
        switchAccount(next, emit = true) { token = next; if (emit) w.dispatchEvent(new w.Event('sl-auth-changed')); }};
}

test('directory-only Dinner then drinks reviews real options and creates a private shortlist without invitations', async t => {
    const h = await browser(t, {directory: true}); await h.ask();
    assert.equal(h.calls.filter(call => call.path === '/api/concierge').length, 3);
    assert(h.calls.filter(call => call.path === '/api/concierge').every(call => call.body.ai === false));
    assert.equal(h.d.querySelector('[data-action="save-plan"]'), null, 'Directory handoff does not alter legacy save behavior');
    await h.preview();
    assert.equal(h.review().dataset.shortlistState, 'ready');
    assert.equal(h.writes().length, 0);
    assert.match(h.review().textContent, /order and suggested times are not a schedule/);
    h.submit(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'complete');
    assert.equal(h.rooms.size, 1);
    const room = [...h.rooms.values()][0];
    assert.deepEqual(room.options.map(option => option.venue_id), [venue(1).id, venue(2).id, venue(3).id]);
    assert.equal(room.members.length, 0);
    assert.equal(h.writes().filter(call => call.method === 'POST').length, 1);
    assert(h.writes().every(call => /^\/api\/rooms(?:\/[^/]+\/options\/[^/]+)?$/.test(call.path)));
    assert.equal(h.review().querySelector('[data-action="open-shortlist"]').getAttribute('href'), '/plan-with-friends?room_id=' + room.id);
    assert.match(h.status(), /3 of 3 venues.*No invitations were sent and no reservation was made/);
    assert.equal(h.calls.at(-1).method, 'GET');
    assert.equal(h.calls.at(-1).path, '/api/rooms/' + room.id);
    assert.equal(h.calls.filter(call => call.path === '/api/concierge').length, 3);
    assert.equal(h.w.localStorage.length, 0); assert.equal(h.w.sessionStorage.length, 0);
});

test('review deduplicates UUIDs, preserves explicit dates and editable notes, escapes content, and leaves the itinerary untouched', async t => {
    const plan = basicPlan(); plan.date = '2026-12-04T00:00:00.000Z';
    plan.summary = 'Meet <img src=x> after work.';
    plan.stops.push({...plan.stops[0], venueId: plan.stops[0].venueId.toUpperCase()});
    const original = JSON.stringify(plan), h = await browser(t, {plan}); await h.ask(); await h.preview();
    const form = h.review().querySelector('form');
    assert.equal(form.elements.name.value, plan.title);
    assert.equal(form.elements.event_date.value, '2026-12-04');
    assert.match(form.elements.description.value, /Meet <img src=x> after work/);
    assert.match(form.elements.description.value, /suggested time 8 PM \(confirm with venue\)/);
    assert.equal(h.review().querySelector('img'), null);
    assert.equal(h.calls.filter(call => call.path.startsWith('/api/venues/')).length, 2);
    form.elements.description.value += '\nBring an umbrella.';
    h.submit(); await until(() => h.review().dataset.shortlistState === 'complete');
    const room = [...h.rooms.values()][0]; assert.equal(room.options.length, 2);
    assert.equal(room.event_date, '2026-12-04'); assert.match(room.description, /Bring an umbrella/);
    assert.equal(JSON.stringify(plan), original);
});

test('delayed opening focus and same-account refresh preserve a private form; another account clears it', async t => {
    const suggestions = deferred();
    const h = await browser(t, {directory: true, holdOpeningFocus: true, intercept(call) {
        if (call.path === '/api/concierge/suggestions') return suggestions.promise;
    }}); await h.ask(); await h.preview();
    const view = h.review(), form = view.querySelector('form'), name = form.elements.name;
    name.focus(); name.value = 'Our edited dinner shortlist';
    form.elements.event_date.value = '2026-12-12';
    form.elements.description.value = 'Private group notes stay with this account.';
    h.switchAccount('fixture-account-a');
    suggestions.resolve(json({suggestions: ['A late public suggestion']})); await tick(); await tick();
    h.finishOpeningFocus();
    assert.equal(h.review(), view, 'A same-account refresh retains the existing form');
    assert.equal(h.d.activeElement, name, 'Delayed composer focus must not steal the active form field');
    assert.equal(name.value, 'Our edited dinner shortlist');
    assert.equal(form.elements.event_date.value, '2026-12-12');
    assert.equal(form.elements.description.value, 'Private group notes stay with this account.');
    assert.equal(h.d.querySelector('.slc-input').value, '', 'Form editing does not become a chat draft');
    assert.equal(h.writes().length, 0);
    h.submit(); await until(() => h.review().dataset.shortlistState === 'complete');
    const room = [...h.rooms.values()][0];
    assert.equal(room.name, name.value); assert.equal(room.event_date, '2026-12-12');
    assert.equal(room.description, 'Private group notes stay with this account.');
    const writes = h.writes().length;
    h.switchAccount('fixture-account-b'); h.finishOpeningFocus();
    assert.equal(h.review(), null); assert(!view.isConnected);
    assert.doesNotMatch(h.d.body.textContent, /Our edited dinner shortlist|Private group notes/);
    form.dispatchEvent(new h.w.Event('submit', {bubbles: true, cancelable: true}));
    assert.equal(h.writes().length, writes, 'Detached prior-account form cannot submit');
});

test('an unconfirmed create response is read back and never creates a duplicate room', async t => {
    const h = await browser(t, {intercept(call, ctx) {
        if (call.path === '/api/rooms' && call.method === 'POST') { ctx.create(call); return Promise.reject(new Error('Fixture lost create reply')); }
    }}); await h.ask(); await h.preview(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'complete');
    assert.equal(h.rooms.size, 1); assert.equal(h.writes().filter(call => call.method === 'POST').length, 1);
    assert.equal([...h.rooms.values()][0].options.length, 2);
});

test('a failed create resumes with one frozen UUID and body only after a confirmed missing-room readback', async t => {
    let first = true;
    const h = await browser(t, {intercept(call) {
        if (call.path === '/api/rooms' && call.method === 'POST' && first) { first = false; return Promise.reject(new Error('Fixture transport failed before commit')); }
    }}); await h.ask(); await h.preview(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'unverified');
    const form = h.review().querySelector('form'); assert(form.elements.name.disabled);
    form.elements.name.value = 'A different value after an ambiguous submit';
    h.d.querySelector('[data-action="invite-friends"]').click();
    assert.equal(h.d.querySelectorAll('.slc-shortlist-review').length, 1);
    h.submit(); await until(() => h.review().dataset.shortlistState === 'complete');
    const creates = h.writes().filter(call => call.method === 'POST'); assert.equal(creates.length, 2);
    assert.deepEqual(creates[0].body, creates[1].body);
    assert.equal(h.rooms.size, 1);
    const secondIndex = h.calls.indexOf(creates[1]);
    assert.equal(h.calls[secondIndex - 1].path, '/api/rooms/' + creates[0].body.client_id);
    assert.equal(h.calls[secondIndex - 1].method, 'GET');
});

test('a retry never recreates an unconfirmed room while its identity readback is unavailable', async t => {
    const h = await browser(t, {intercept(call, ctx) {
        if (call.path === '/api/rooms' && call.method === 'POST') return Promise.reject(new Error('Fixture create reply lost'));
        if (/^\/api\/rooms\/[^/]+$/.test(call.path)) return ctx.json({error: 'Fixture read unavailable'}, 503);
    }}); await h.ask(); await h.preview(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'unverified');
    h.submit(); await until(() => h.review().dataset.shortlistState === 'unverified' && h.review().getAttribute('aria-busy') === 'false');
    assert.equal(h.writes().filter(call => call.method === 'POST').length, 1);
    assert.equal(h.writes().filter(call => call.method === 'PUT').length, 0);
});

test('partial option writes report actual readback and retry only missing options on the same room', async t => {
    let failed = false;
    const h = await browser(t, {intercept(call, ctx) {
        if (call.method === 'PUT' && call.path.endsWith(venue(2).id) && !failed) {
            failed = true; return ctx.json({error: 'Fixture temporary outage'}, 503);
        }
    }}); await h.ask(); await h.preview(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'partial');
    assert.match(h.status(), /1 of 2 venues.*Not added: Fixture venue 2/);
    h.submit(); await until(() => h.review().dataset.shortlistState === 'complete');
    assert.equal(h.rooms.size, 1);
    assert.equal(h.writes().filter(call => call.method === 'POST').length, 1);
    assert.equal(h.writes().filter(call => call.method === 'PUT' && call.path.endsWith(venue(1).id)).length, 1);
    assert.equal(h.writes().filter(call => call.method === 'PUT' && call.path.endsWith(venue(2).id)).length, 2);
});

test('current venue checks disclose withdrawals; all withdrawn venues create no empty room', async t => {
    for (const withdrawAll of [false, true]) {
        const h = await browser(t); await h.ask();
        h.available.delete(venue(2).id); if (withdrawAll) h.available.delete(venue(1).id);
        await h.preview();
        assert.match(h.review().textContent, /Currently unavailable; will not be added/);
        h.submit();
        if (withdrawAll) { await tick(); assert.equal(h.writes().length, 0); assert.equal(h.rooms.size, 0); }
        else { await until(() => h.review().dataset.shortlistState === 'complete'); assert.equal([...h.rooms.values()][0].options.length, 1); }
    }
});

test('a venue withdrawn between preview and write stays missing and cannot produce a false completion', async t => {
    const h = await browser(t, {intercept(call, ctx) {
        if (call.method === 'PUT' && call.path.endsWith(venue(2).id)) { ctx.available.delete(venue(2).id); return ctx.add(call); }
    }}); await h.ask(); await h.preview(); h.submit();
    await until(() => h.review().dataset.shortlistState === 'partial');
    assert.match(h.status(), /1 of 2 venues/); assert.match(h.status(), /Not added: Fixture venue 2/);
    assert.equal([...h.rooms.values()][0].options.length, 1);
});

test('closing during a committed create pauses further writes and explicit retry reuses the same room', async t => {
    const pending = deferred(); let waiting = false;
    const h = await browser(t, {intercept(call, ctx) {
        if (call.path === '/api/rooms' && call.method === 'POST') { ctx.create(call); waiting = true; return pending.promise; }
    }}); await h.ask(); await h.preview(); h.submit(); await until(() => waiting);
    const view = h.review(), id = [...h.rooms.keys()][0];
    h.w.SLConcierge.close(); h.w.SLConcierge.open();
    pending.resolve(json({room: {...h.rooms.get(id)}})); await tick(); await tick();
    assert.equal(h.review(), view); assert.equal(h.review().dataset.shortlistState, 'paused');
    assert.equal(h.writes().filter(call => call.method === 'PUT').length, 0);
    h.submit(); await until(() => h.review().dataset.shortlistState === 'complete');
    assert.equal(h.rooms.size, 1); assert.equal(h.writes().filter(call => call.method === 'POST').length, 1);
});

test('closing while rechecking invalidates prior readiness until a fresh full check succeeds', async t => {
    const pending = deferred(); let delay = false, waiting = false;
    const h = await browser(t, {intercept(call) {
        if (delay && call.path === '/api/venues/' + venue(1).id) { waiting = true; return pending.promise; }
    }}); await h.ask(); await h.preview(); delay = true;
    h.review().querySelector('[data-action="refresh-shortlist"]').click(); await until(() => waiting);
    h.w.SLConcierge.close(); h.w.SLConcierge.open();
    assert(h.review().querySelector('[data-action="create-shortlist"]').disabled);
    h.submit(); assert.equal(h.writes().length, 0);
    pending.resolve(json(venue(1))); await tick(); delay = false;
    h.review().querySelector('[data-action="refresh-shortlist"]').click();
    await until(() => h.review().dataset.shortlistState === 'ready');
    assert(!h.review().querySelector('[data-action="create-shortlist"]').disabled);
});

test('account switches discard private drafts and stop writes after an in-flight option mutation', async t => {
    const pending = deferred(); let waiting = false;
    const h = await browser(t, {intercept(call, ctx) {
        if (call.method === 'PUT' && call.path.endsWith(venue(1).id)) { ctx.add(call); waiting = true; return pending.promise; }
    }}); await h.ask(); await h.preview(); const old = h.review(); h.submit(); await until(() => waiting);
    h.switchAccount('fixture-account-b'); pending.resolve(json({ok: true})); await tick(); await tick();
    assert.equal(h.review(), null); assert(!old.isConnected);
    old.querySelector('form').dispatchEvent(new h.w.Event('submit', {bubbles: true, cancelable: true}));
    assert.equal(h.writes().filter(call => call.method === 'PUT').length, 1);
    assert(h.writes().every(call => call.token === 'Bearer fixture-account-a'));
    assert.doesNotMatch(h.d.body.textContent, /Friday dinner|Meet after work/);
});

test('guests receive sign-in guidance and cannot start a private write flow', async t => {
    const h = await browser(t, {guest: true}); await h.ask(); h.d.querySelector('[data-action="invite-friends"]').click();
    assert.equal(h.review(), null); assert.match(h.d.body.textContent, /Sign in to save plans/);
    assert.equal(h.writes().length, 0);
    assert.equal(h.calls.filter(call => call.path.startsWith('/api/venues/')).length, 0);
});

test('capacity, invalid identities, and invalid dates fail before private writes', async t => {
    for (const plan of [
        {title: 'Too many options', stops: Array.from({length: 31}, (_, i) => ({venueId: venue(i + 1).id}))},
        {title: 'Invalid identity', stops: [{venueId: 'not-a-venue-id'}]}
    ]) {
        const h = await browser(t, {plan}); await h.ask(); await h.preview(); h.submit();
        assert(h.review().querySelector('[data-action="create-shortlist"]').disabled);
        assert.equal(h.writes().length, 0);
    }
    const h = await browser(t, {plan: {...basicPlan(), date: 'tomorrow'}}); await h.ask(); await h.preview();
    assert.equal(h.review().querySelector('input[name="event_date"]').value, '');
    assert.match(h.review().textContent, /suggested date could not be copied/);
    h.review().querySelector('input[name="event_date"]').value = '2110-01-01'; h.submit();
    assert.equal(h.writes().length, 0); assert.match(h.status(), /2020–2100/);
});

test('ownership, a closed room, or a capacity change stops option writes without making a replacement', async t => {
    for (const scenario of ['owner', 'closed', 'capacity']) {
        const h = await browser(t, {intercept(call, ctx) {
            if (call.path === '/api/rooms' && call.method === 'POST') {
                const response = ctx.create(call), room = ctx.rooms.get(call.body.client_id);
                if (scenario === 'owner') room.is_owner = false;
                if (scenario === 'closed') room.state = 'confirmed';
                if (scenario === 'capacity') room.options = Array.from({length: 29}, (_, i) => ({venue_id: venue(i + 10).id, name: 'Another option', is_active: true}));
                return response;
            }
        }}); await h.ask(); await h.preview(); h.submit();
        await until(() => h.review().dataset.shortlistState === 'unverified');
        assert.equal(h.rooms.size, 1); assert.equal(h.writes().filter(call => call.method === 'PUT').length, 0);
    }
});
