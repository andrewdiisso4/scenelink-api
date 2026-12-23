/* SceneLink connected contract. Same-origin only; no optimistic persistence or provider booking claims. */
(function (root) {
  'use strict';
  const pending = new Map();
  const token = () => { try { return root.localStorage.getItem('sl_jwt_token') || ''; } catch (_) { return ''; } };
  function esc(value) { return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function safeUrl(value, local) {
    if (typeof value !== 'string' || /[\x00-\x20\\]/.test(value)) return null;
    if (local && /^\/(?!\/)/.test(value)) return value;
    try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch (_) { return null; }
  }
  function error(message, status, code) { const e = new Error(message); e.status = status; e.code = code; return e; }
  async function request(path, opts) {
    opts = opts || {};
    if (!/^\/[a-z]/i.test(path) || path.includes('://') || path.startsWith('//')) throw error('Invalid API path', 400);
    // Public catalog reads (anonymous) never send a stored token and never fail because the
    // session changed mid-flight, e.g. an expired token cleared by the auth check on page load.
    const anonymous = opts.anonymous === true;
    const session = anonymous ? '' : token(), method = opts.method || 'GET';
    if (method !== 'GET' && !session) throw error('Sign in to save this change.', 401, 'AUTH_REQUIRED');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
    const abort = () => controller.abort();
    if (opts.signal) { if (opts.signal.aborted) abort(); else opts.signal.addEventListener('abort', abort, {once:true}); }
    try {
      const headers = {'Accept':'application/json'};
      if (session) headers.Authorization = 'Bearer ' + session;
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await root.fetch('/api' + path, {method, headers, credentials:'omit', cache:'no-store', signal:controller.signal,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body)});
      let data;
      try { data = await response.json(); } catch (_) { throw error('The service returned an unreadable response. Please retry.', response.status); }
      if (!anonymous && session !== token()) throw error('Your session changed. Refresh before continuing.', 401, 'SESSION_CHANGED');
      if (!response.ok || data && data.ok === false) throw error(data && (data.error || data.message) || 'The service could not complete this request.', response.status, data && data.code);
      if (!data || typeof data !== 'object') throw error('The service did not confirm this request.', response.status);
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw error(method === 'GET' ? 'Loading timed out. Please retry.' : 'Confirmation timed out. Refresh to check whether your change was saved before retrying.', 408, 'TIMEOUT');
      throw e;
    } finally { clearTimeout(timer); if (opts.signal) opts.signal.removeEventListener('abort', abort); }
  }
  function once(key, action) {
    const id = token() + ':' + key;
    if (pending.has(id)) return pending.get(id);
    const promise = Promise.resolve().then(action).finally(() => pending.delete(id)); pending.set(id, promise); return promise;
  }
  function coordinate(value, limit) {
    // Do not coerce booleans, arrays, objects or blank strings into invented pins.
    if (typeof value === 'string') {
      value = value.trim();
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return null;
      value = Number(value);
    }
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
  }
  // Reviewed licensed detail-only pilot. Not a provider response or a fuzzy name match.
  const licensedPhotoRegistry = {
  "db32c169-e07a-4de5-bae0-63ae59a4eaf7": {
    "name": "The Alley Bar",
    "address": "14 Pi Alley",
    "city": "Boston",
    "lat": 42.358109,
    "lng": -71.058716,
    "url": "/images/venues/2a7bd0697c6a2d0eae7d87aee86a9ef4c4f5a06adb5c08aba3d8d1c4a83ea5bd.jpg",
    "author": "4300streetcar",
    "title": "The Alley Bar Boston front March 2025.jpg",
    "source": "https://commons.wikimedia.org/wiki/File:The_Alley_Bar_Boston_front_March_2025.jpg",
    "license": "CC-BY-4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
    "date": "2025-03-11",
    "changes": "Resized; no crop.",
    "sha256": "2a7bd0697c6a2d0eae7d87aee86a9ef4c4f5a06adb5c08aba3d8d1c4a83ea5bd",
    "originalSha256": "ea39517dc042329c518115976d15a2ab983db73b8f2061ebcc513cf33ff7de9f"
  },
  "7cc80886-1a90-4404-953b-608a51a9d7d2": {
    "name": "Sullivan's Tap",
    "address": "168 Canal Street",
    "city": "Boston",
    "lat": 42.365106,
    "lng": -71.060995,
    "url": "/images/venues/6bdead242454944ba41f00b3e8bd32a9e1727636ae34231b4f874ad9e9b9d47a.jpg",
    "author": "Ethan Long",
    "title": "Sullivan's Tap on Friend Street with new State Street tower looming overhead, Boston (53232570616).jpg",
    "source": "https://commons.wikimedia.org/wiki/File:Sullivan's_Tap_on_Friend_Street_with_new_State_Street_tower_looming_overhead,_Boston_(53232570616).jpg",
    "license": "CC-BY-SA-2.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/2.0/",
    "date": "2022-11-05",
    "changes": "Original image; no modifications.",
    "sha256": "6bdead242454944ba41f00b3e8bd32a9e1727636ae34231b4f874ad9e9b9d47a",
    "originalSha256": "6bdead242454944ba41f00b3e8bd32a9e1727636ae34231b4f874ad9e9b9d47a"
  },
  "bd74239a-349e-4717-8bb8-77602e291baf": {
    "name": "Aquitaine",
    "address": "569 Tremont Street",
    "city": "Boston",
    "lat": 42.343783,
    "lng": -71.072358,
    "url": "/images/venues/121c8133d9c962ee8e26546b435186acc176bd3716d7647ae1cad6df981c26d6.jpg",
    "author": "Daderot",
    "title": "Aquitaine - South End, Boston, MA - DSC04676.jpg",
    "source": "https://commons.wikimedia.org/wiki/File:Aquitaine_-_South_End%2C_Boston%2C_MA_-_DSC04676.jpg",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "date": "2026-10-20",
    "changes": "Resized and re-encoded as JPEG; metadata removed; no crop.",
    "sha256": "121c8133d9c962ee8e26546b435186acc176bd3716d7647ae1cad6df981c26d6",
    "originalSha256": "107a5d2a8055f6936ace779b7e2eefa1d81ada0a64e09499f3992fbed2e88c4c"
  },
  "eba163b7-f62f-4c67-9291-f62e28d2ff0c": {
    "name": "The Bell in Hand",
    "address": "45-55 Union Street",
    "city": "Boston",
    "lat": 42.361457,
    "lng": -71.057041,
    "url": "/images/venues/3116adc1e02276b08b64b2534ff291e56fac053f89c7c11377f9f9ad2f8411f2.jpg",
    "author": "Seasider53",
    "title": "Bell in Hand Tavern 2023.jpg",
    "source": "https://commons.wikimedia.org/wiki/File:Bell_in_Hand_Tavern_2023.jpg",
    "license": "CC-BY-SA-4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
    "date": "2023-06-22",
    "changes": "Resized and re-encoded as JPEG; metadata removed; no crop.",
    "sha256": "3116adc1e02276b08b64b2534ff291e56fac053f89c7c11377f9f9ad2f8411f2",
    "originalSha256": "56fb82d7822103bbbb48562c5463603ae9247de5fbabfa6e85c8834ad78f613f"
  },
  "e9d0198f-956d-457f-9b3a-f76c30a8b943": {
    "name": "Cheers Beacon Hill",
    "address": "84 Beacon Street",
    "city": "Boston",
    "lat": 42.355953,
    "lng": -71.071258,
    "url": "/images/venues/2497c9406b6e87e4791dbba18bf2ddc9d90430b01029b018f9b6118188612eb8.jpg",
    "author": "Farragutful",
    "title": "Cheers Beacon Hill 2024.jpg",
    "source": "https://commons.wikimedia.org/wiki/File:Cheers_Beacon_Hill_2024.jpg",
    "license": "CC-BY-SA-4.0",
    "licenseUrl": "https://creativecommons.org/licenses/by-sa/4.0/",
    "date": "2024-05-11",
    "changes": "Resized and re-encoded as JPEG; metadata removed; no crop.",
    "sha256": "2497c9406b6e87e4791dbba18bf2ddc9d90430b01029b018f9b6118188612eb8",
    "originalSha256": "1dee4e719ab49b4ebc4f8cf044e6d46a75905fe6131839e286fb4f1f5eb92c1b"
  }
};
  function licensedPhoto(v) {
    if (!v || v.is_active === false) return null;
    if (!Object.prototype.hasOwnProperty.call(licensedPhotoRegistry,v.id)) return creditedPhoto(v);
    const p = licensedPhotoRegistry[v.id];
    const norm = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
    if (!p || ['name','address','city'].some(key => norm(v[key]) !== norm(p[key]))) return null;
    if (coordinate(v.lat,90) === null || coordinate(v.lng,180) === null ||
      Math.abs(Number(v.lat)-p.lat)>0.000001 || Math.abs(Number(v.lng)-p.lng)>0.000001) return null;
    return Object.assign({},p);
  }
  // Website, Wikimedia Commons, Creative Commons Flickr and Mapillary street-view photos come only in photo_credit
  // and are always rendered with that credit plus a report link.
  const creditedKinds = {venue_website: true, wikimedia_commons: true, flickr_cc: true, mapillary: true};
  function creditedPhoto(v) {
    const c = v && v.photo_credit;
    if (!c || typeof c !== 'object' || v.is_active === false || !creditedKinds[c.kind]) return null;
    const url = c.kind === 'mapillary' ? (/^\/api\/street-photo\/[0-9]{5,20}$/.test(String(c.url || '')) ? c.url : null) : safeUrl(c.url);
    const source = safeUrl(c.source_url || c.source);
    if (!url || !source) return null;
    if (c.kind !== 'venue_website' && (!c.author || !c.license)) return null;
    const report = /^\/contact\.html\?subject=photo&venue=[A-Za-z0-9%._~-]*$/.test(String(c.report_url || '')) ? c.report_url : '/contact.html?subject=photo';
    return {credited: true, kind: c.kind, url: url, source: source, title: String(c.title || ''), author: String(c.author || ''),
      license: String(c.license || ''), licenseUrl: safeUrl(c.license_url) || '', date: String(c.observed_at || ''), report_url: report, street_view: c.kind === 'mapillary'};
  }
  function photoCreditHtml(p) {
    if (!p) return '';
    const link = (href, text) => '<a href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">'+esc(text)+'</a>';
    const report = p.credited ? ' · <a href="'+esc(p.report_url)+'">Report photo</a>' : '';
    if (p.kind === 'venue_website') return 'Photo via ' + link(p.source, 'venue website') + report;
    if (p.kind === 'mapillary') return 'Street view © ' + link(p.source, 'Mapillary contributors') + ', ' + link(p.licenseUrl || 'https://creativecommons.org/licenses/by-sa/4.0/', 'CC BY-SA 4.0') + report;
    return 'Photo: ' + link(p.source, (p.title || (p.kind === 'flickr_cc' ? 'Flickr photo' : 'Wikimedia Commons file')) + ' by ' + p.author) + ' · ' + (p.licenseUrl ? link(p.licenseUrl, p.license) : esc(p.license)) + (p.credited ? (p.kind === 'flickr_cc' ? ' (Flickr)' : ' (Wikimedia Commons)') : '') + report;
  }
  // Opt-in rendering only: never leak a licensed URL into uncredited saved-card DTOs.
  function licensedPhotoMarkup(v) {
    const p = licensedPhoto(v); if (!p) return '';
    if (p.credited) {
      return '<figure class="sl-licensed-photo sl-credited-photo" style="margin:0;min-width:0;max-width:100%">' +
        '<img data-sl-licensed-photo src="'+esc(p.url)+'" alt="'+esc(p.street_view ? 'Street view near ' + v.name : v.name)+'" loading="lazy" style="display:block;width:100% !important;height:auto !important;max-height:280px !important;object-fit:cover !important;object-position:center">' +
        '<figcaption class="sl-photo-credit" style="font-size:12px;line-height:1.5;padding:8px 10px;overflow-wrap:anywhere">'+photoCreditHtml(p)+'</figcaption></figure>';
    }
    return '<figure class="sl-licensed-photo" style="margin:0;min-width:0;max-width:100%">' +
      '<img data-sl-licensed-photo src="'+esc(p.url)+'" alt="'+esc(v.name)+' historical exterior, photographed '+esc(p.date)+'" loading="lazy" style="display:block;width:100% !important;height:auto !important;max-height:none !important;object-fit:contain !important;object-position:center">' +
      '<figcaption class="sl-photo-credit" style="font-size:12px;line-height:1.5;padding:10px;overflow-wrap:anywhere">Photo: <a href="'+esc(p.source)+'" target="_blank" rel="noopener noreferrer">'+esc(p.title)+' by '+esc(p.author)+'</a> · <a href="'+esc(p.licenseUrl)+'" target="_blank" rel="noopener noreferrer">'+esc(p.license)+'</a><br>Photographed '+esc(p.date)+'. '+esc(p.changes)+' Historical exterior; not a current appearance or opening-hours guarantee. This photo is separately licensed; general site rights notices do not restrict its linked license.</figcaption></figure>';
  }
  if (root.document && !root.__slLicensedPhotoErrors) {
    root.__slLicensedPhotoErrors = true;
    root.document.addEventListener('error', function(e) {
      const img=e.target;
      if (!img || !img.matches || !img.matches('img[data-sl-licensed-photo]')) return;
      const figure=img.closest('.sl-licensed-photo'); if (!figure) return;
      const credit=figure.querySelector('.sl-photo-credit'); if(credit) credit.remove();
      img.alt='Venue photo unavailable'; img.removeAttribute('srcset');
      if(img.getAttribute('src')!=='/assets/img/placeholder-venue.svg') img.src='/assets/img/placeholder-venue.svg';
      else if(!img.hidden) { img.hidden=true; img.style.display='none'; const label=document.createElement('span');label.textContent='Venue photo unavailable';figure.appendChild(label); }
    }, true);
  }
  // Keep in step with displayableImageUrl in src/services/venue-helpers.js.
  function displayableThumb(url) {
    if (typeof url !== 'string' || !url || /placeholder-|unsplash\.com|pexels\.com/i.test(url)) return false;
    if (url.indexOf('/api/photo?') !== -1) {
      const match = /[?&]name=([^&]*)/.exec(url);
      const name = match ? decodeURIComponent(match[1]) : '';
      return /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/.test(name) || /^places\/[A-Za-z0-9_-]{10,255}\/photos\/latest$/.test(name);
    }
    return true;
  }
  function normalize(v) {
    if (!v || typeof v !== 'object' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,179}$/.test(String(v.id||'')) || typeof v.name !== 'string' || !v.name) throw error('Incomplete venue record', 502);
    const out = Object.assign({}, v);
    // Imported aggregates and provider confidence are not community ratings.
    ['rating','review_count','buzz_score','going_count','friends_going','attending_count','is_open_now','reservation_live'].forEach(k => out[k] = null);
    ['trending','featured','spotlight'].forEach(k => out[k] = false);
    out.metrics_status = 'unverified';
    out.lat = coordinate(v.lat, 90); out.lng = coordinate(v.lng, 180);
    if (out.lat === null || out.lng === null) out.lat = out.lng = null;
    ['website','reservation_url','opentable_url','resy_url','google_maps_url'].forEach(k => out[k] = safeUrl(v[k]));
    const b = v.booking || {}, bookingUrl = b.status === 'external_link' ? safeUrl(b.url) : null;
    out.booking = {status:bookingUrl ? 'external_link':'not_available', url:bookingUrl, provider:bookingUrl ? new URL(bookingUrl).hostname.replace(/^www\./,'') : null,
      requires_external_confirmation:true, reservation_confirmed:false};
    out.reservation_is_confirmed = false;
    // No stock photo is presented as a photo of this venue.
    out.thumbnail_url = safeUrl(v.thumbnail_url, true) || '/assets/img/placeholder-venue.svg';
    if (/unsplash\.com|pexels\.com/i.test(out.thumbnail_url)) out.thumbnail_url = '/assets/img/placeholder-venue.svg';
    out.image_url=out.cover_image_url=out.thumbnail_url;
    out.image_urls=out.thumbnail_url.includes('placeholder-')?[]:[out.thumbnail_url];
    const licensed = licensedPhoto(out);
    const displayable = displayableThumb(out.thumbnail_url);
    if (!displayable && !licensed) {
      out.thumbnail_url = out.image_url = out.cover_image_url = '/assets/img/placeholder-venue.svg';
      out.image_urls = [];
    }
    out.has_real_photo = displayable || Boolean(licensed);
    out.badges=[];
    out.tags = (Array.isArray(v.tags) ? v.tags : []).filter(t => typeof t === 'string' && !/trending|popular|top.?rated|top pick|featured|spotlight|hot tonight/i.test(t));
    return out;
  }
  async function list(params) {
    params = Object.assign({limit:100,offset:0,view:'detail'},params || {});
    const mode = params.mode; delete params.mode;
    if (params.sort == null || params.sort === '') params.sort = String(params.q ?? params.search ?? '').trim() ? 'relevance' : 'name';
    const q = new URLSearchParams(); Object.keys(params).forEach(k => { if (params[k] != null && params[k] !== '') q.set(k, String(params[k])); });
    const data = await request((mode === 'nightlife' ? '/venues/nightlife' : '/venues') + '?' + q, {anonymous: true});
    if (!Array.isArray(data.venues)) throw error('Invalid venue response', 502);
    const venues = data.venues.map(normalize);
    return Object.assign({}, data, {venues, has_more:data.has_more === true || Number(data.total) > Number(params.offset) + data.venues.length});
  }
  async function detail(id) { const data = await request('/venues/' + encodeURIComponent(id)); return normalize(data.venue || data); }
  function sourceText(v) {
    const source = typeof v.source === 'string' ? v.source : 'Source not provided';
    const stamp = v.last_enriched_at || v.enriched_at;
    const date = stamp && Number.isFinite(new Date(stamp).getTime()) ? new Date(stamp).toLocaleDateString() : null;
    return source + (date ? ' · data updated ' + date : ' · update date unavailable') + (v.needs_manual_review ? ' · review needed' : '') + '. Confirm hours and details with the venue.';
  }
  root.SLConnected = {request,once,token,esc,safeUrl,error};
  root.SLVenueData = {list,detail,normalize,sourceText,licensedPhoto,licensedPhotoMarkup,creditedPhoto,photoCreditHtml};
})(window);
