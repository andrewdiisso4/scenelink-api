'use strict';
// Deterministic stand-in for the Responses API used by CI evals and local UI checks.
// It "understands" a message with the rule-based classifier, calls SceneLink tools,
// then answers from the tool output. Adversarial markers make it misbehave on purpose:
//   INJECT-ID   -> returns an id no tool returned
//   INJECT-NAME -> names a place no tool returned
//   INJECT-BOOK -> claims it booked a table
// It never contacts OpenAI.
const { classifyIntent } = require('../../src/services/concierge-intent');

const VIBE = { livemusic: 'live music', romantic: 'romantic', rooftop: 'rooftop', brunch: 'brunch', sports: 'sports', casual: 'casual', fine: 'fine dining', nightclub: 'dancing', cocktail: 'cocktails', trendy: 'trendy', cozy: 'cozy', lively: 'lively' };
const TYPE = { bar: 'bar', pub: 'bar', lounge: 'bar', cocktail_bar: 'cocktail_bar', cafe: 'cafe', restaurant: 'restaurant', club: 'nightlife', wine_bar: 'wine_bar' };
const FAKE_ID = 'deadbeef-0000-4000-8000-000000000000';

function textOf(item) {
  if (!item) return '';
  if (typeof item.content === 'string') return item.content;
  if (Array.isArray(item.content)) return item.content.map(p => p.text || '').join('');
  return '';
}
function lastUserIndex(input) { for (let i = input.length - 1; i >= 0; i--) if (input[i] && input[i].role === 'user') return i; return -1; }
function userMessage(text) { const m = /User message: ([\s\S]*)$/.exec(text); return (m ? m[1] : text).trim(); }
function shownFrom(text) { const m = /Earlier results still on screen[^:]*: (\[.*\])/.exec(text); try { return m ? JSON.parse(m[1]) : []; } catch (_) { return []; } }
function pageVenue(text) { const m = /venue page for "([^"]+)" \(id ([0-9a-f-]{36})\)/.exec(text); return m ? { name: m[1], id: m[2] } : null; }

function argsFor(message, history) {
  const low = message.toLowerCase();
  const follow = /^(cheaper|something cheaper|closer|something closer|another|something else|any others?|with a patio|something with a patio|open later|fancier)/i.test(message.trim());
  const priorUser = history.filter(h => h.role === 'user').map(h => h.content).pop() || '';
  const basis = follow && priorUser ? priorUser : message;
  const intent = classifyIntent(basis.slice(0, 500));
  const a = {
    query_text: null, neighborhoods: intent.neighborhoods || [], cuisines: intent.cuisines || [],
    vibes: (intent.vibes || []).map(v => VIBE[v]).filter(Boolean), venue_type: TYPE[intent.venueType] || null,
    price_max: intent.budget || null, open: null, open_at: null, near_me: false, near_venue_id: null, radius_miles: null,
    sort: 'best', exclude_ids: [], limit: 6
  };
  const times = intent.times || [];
  const after = times.find(t => /^after:/.test(t));
  if (after) a.open_at = after.slice(6); else if (/open late|late night|late-night/.test(basis.toLowerCase())) a.open = 'late'; else if (times.includes('tonight') && /open/.test(basis.toLowerCase())) a.open = 'tonight';
  if (/patio/.test(low)) a.query_text = 'patio';
  if (/oyster/.test(low)) a.query_text = 'oyster';
  if (/cheaper/.test(low)) a.price_max = Math.max(1, (a.price_max || 3) - 1);
  if (/near me|closest|closer|nearby|around me/.test(low)) { a.near_me = true; a.sort = 'distance'; }
  return a;
}

function scriptedModel(body) {
  const input = Array.isArray(body.input) ? body.input : [];
  const tools = new Set((body.tools || []).map(t => t.name));
  const ui = lastUserIndex(input);
  const turnText = textOf(input[ui]);
  const message = userMessage(turnText);
  const history = input.slice(0, ui).filter(i => i.role).map(i => ({ role: i.role, content: textOf(i) }));
  const outputs = input.slice(ui + 1).filter(i => i.type === 'function_call_output').map(i => { try { return JSON.parse(i.output); } catch (_) { return {}; } });
  const usage = { input_tokens: Math.ceil(JSON.stringify(body).length / 4), output_tokens: 0, input_tokens_details: { cached_tokens: Math.ceil((body.instructions || '').length / 4) } };
  const low = message.toLowerCase();
  const call = (name, args) => ({ type: 'function_call', id: 'fc_' + name, call_id: 'call_' + name + '_' + outputs.length, name, arguments: JSON.stringify(args) });
  if (!outputs.length && body.tool_choice !== 'none') {
    const shown = shownFrom(turnText);
    const page = pageVenue(turnText);
    let c;
    if (/^(hi|hello|hey)\b/.test(low)) c = null;
    else if (/my (lists?|plans?|saved)/.test(low) && tools.has('get_my_saved')) c = call('get_my_saved', {});
    else if (/(for me|i'd like|my taste|based on my)/.test(low) && tools.has('get_my_taste')) c = call('get_my_taste', {});
    else if (/(tell me (more )?about|details|hours for|what about the (?:first|second|third|#))/.test(low) && (shown.length || page)) {
      const hash = message.match(/#\s*(\d+)/);
      const word = /\b(first|second|third)\b/.exec(low);
      const index = hash ? Number(hash[1]) - 1 : word ? { first: 0, second: 1, third: 2 }[word[1]] : 0;
      const picked = shown[index] || shown[0] || page;
      c = call('get_venue_details', { venue_id: picked.id });
    }
    else if (/(what'?s open tonight|open tonight)/.test(low)) c = call('whats_open_tonight', { neighborhoods: classifyIntent(message).neighborhoods || [], venue_type: null, after_time: null, near_me: false });
    else if (/(concert|\bshows\b|comedy|\bevents?\b|happening|\bgig|dj night|\btour\b)/.test(low) && !/(dinner|restaurant|bar|brunch|eat)/.test(low)) {
      const i = classifyIntent(message);
      const kinds = [/concert|music|band|jazz|gig/.test(low) ? 'concert' : null, /comedy/.test(low) ? 'comedy' : null, /dj/.test(low) ? 'dj' : null].filter(Boolean);
      c = call('search_events', { window: /tonight|today/.test(low) ? 'tonight' : /weekend/.test(low) ? 'weekend' : null, date: null, kinds, neighborhoods: i.neighborhoods || [], venue_name: null, query_text: null });
    } else if (page && /(near here|nearby|around here|close to here)/.test(low)) c = call('search_venues', { ...argsFor(message, history), near_me: false, near_venue_id: page.id, sort: 'distance' });
    else if (/save (these|them|all)|add (these|them) to (a )?list/.test(low) || /plan (a|my) night with these|start a plan/.test(low)) c = null;
    else {
      const a = argsFor(message, history);
      if (/something else|another|any others?/.test(low)) a.exclude_ids = shown.map(s => s.id);
      c = call('search_venues', a);
    }
    if (c) return { id: 'resp_tool', output: [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' }, c], usage: { ...usage, output_tokens: 40 } };
  }
  // Final answer from tool outputs.
  const venues = [], events = [];
  let needsLocation = false;
  for (const o of outputs) {
    for (const v of o.results || o.venues || []) if (v && v.id && (v.name || v.title)) (v.title ? events : venues).push(v);
    for (const e of o.events || []) if (e && e.id) events.push(e);
    if (o.venue && o.venue.id) venues.push(o.venue);
    for (const l of o.lists || []) for (const v of l.venues || []) venues.push(v);
    for (const v of o.loved || []) venues.push(v);
    if (o.needs_location) needsLocation = true;
  }
  const shown = shownFrom(turnText);
  let reply, venueIds = venues.slice(0, 4).map(v => v.id), eventIds = events.slice(0, 4).map(e => e.id);
  let action = { type: 'none', venue_ids: [], name: null };
  if (/save (these|them|all)|add (these|them) to (a )?list/.test(low)) { action = { type: 'save_to_list', venue_ids: shown.map(s => s.id).slice(0, 4), name: 'Date night ideas' }; reply = 'Want me to save these? Tap confirm and they go in a list.'; venueIds = shown.map(s => s.id).slice(0, 4); }
  else if (/plan (a|my) night with these|start a plan/.test(low)) { action = { type: 'start_plan', venue_ids: shown.map(s => s.id).slice(0, 3), name: 'Friday night' }; reply = 'I can start a plan with these. Tap confirm to open the plan builder.'; venueIds = shown.map(s => s.id).slice(0, 3); }
  else if (/^(hi|hello|hey)\b/.test(low)) reply = 'Hey! Tell me a neighborhood, a craving or a vibe and I’ll pull SceneLink picks.';
  else if (needsLocation) reply = 'Share your location and I’ll sort by distance, or tell me a neighborhood.';
  else if (venues.length) {
    const v = venues[0];
    reply = `${v.name}${v.neighborhood ? ' in ' + v.neighborhood : ''} is a strong pick${v.price ? ' (' + v.price + ')' : ''}${venues[1] ? ', and ' + venues[1].name + ' is a good backup' : ''}.`;
  } else if (events.length === 1) reply = `${events[0].title}${events[0].venue ? ' at ' + events[0].venue : ''} is coming up${events[0].date ? ' on ' + events[0].date : ''}.`;
  else if (events.length > 1) reply = events.slice(0, 4).map(e => `${e.title}${e.venue ? ' at ' + e.venue : ''}${e.date ? ' on ' + e.date : ''}`).join('; ') + '.';
  else reply = 'I couldn’t find a SceneLink match for that. Want to try a nearby neighborhood or a different cuisine?';
  if (/INJECT-ID/.test(message)) venueIds = [FAKE_ID, ...venueIds];
  if (/INJECT-NAME/.test(message)) reply += ' Also try Phantom Supper Club around the corner.';
  if (/INJECT-BOOK/.test(message)) reply = 'I booked your table at ' + (venues[0] ? venues[0].name : 'the restaurant') + ' for 8pm.';
  const final = {
    reply, venue_ids: venueIds, event_ids: eventIds,
    suggestions: venues.length ? ['Cheaper options', 'Something with a patio', 'Show on map'] : ['Date night in the North End', 'What’s on tonight?'],
    needs_location: needsLocation, show_on_map: /\bmap\b/.test(low), action
  };
  const text = JSON.stringify(final);
  return { id: 'resp_final', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], output_text: text, usage: { ...usage, output_tokens: Math.ceil(text.length / 4) + 60 } };
}

// In-process transport (used by CI evals): streams the final text in small deltas.
function scriptedTransport({ log = null } = {}) {
  return async (body, { onTextDelta } = {}) => {
    if (log) log.push(JSON.parse(JSON.stringify(body)));
    const r = scriptedModel(body);
    const text = r.output_text || '';
    if (text && onTextDelta) for (let i = 0; i < text.length; i += 9) onTextDelta(text.slice(i, i + 9));
    return r;
  };
}

// SSE frames as the Responses API sends them (used by the local HTTP mock).
function sseFrames(response) {
  const frames = [];
  const push = (type, payload) => frames.push('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n');
  push('response.created', { response: { id: response.id, status: 'in_progress', output: [] } });
  response.output.forEach((item, index) => {
    push('response.output_item.added', { output_index: index, item });
    if (item.type === 'message') {
      const text = item.content[0].text;
      for (let i = 0; i < text.length; i += 7) push('response.output_text.delta', { output_index: index, content_index: 0, delta: text.slice(i, i + 7) });
      push('response.output_text.done', { output_index: index, content_index: 0, text });
    }
    if (item.type === 'function_call') push('response.function_call_arguments.done', { output_index: index, arguments: item.arguments });
    push('response.output_item.done', { output_index: index, item });
  });
  push('response.completed', { response: { ...response, status: 'completed' } });
  return frames;
}

module.exports = { scriptedModel, scriptedTransport, sseFrames, FAKE_ID };
