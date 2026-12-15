'use strict';

// Sentences a guest can read. Keep these in everyday language.
// A test fails if one of them contains a database field name.

function tidyName(value) {
    const name = String(value || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || /^area$/i.test(name) || /^place$/i.test(name)) return '';
    if (name !== name.toLowerCase()) return name;
    return name.replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

function areaPhrase(area) {
    const name = tidyName(area);
    if (!name) return '';
    if (/^(?:south end|north end|west end|back bay|seaport|fenway|south boston|financial district|theater district|theatre district|leather district)$/i.test(name)) return ' in the ' + name;
    return ' in ' + name;
}

function placeKind(typeLabel) {
    const name = String(typeLabel || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name || /^place$/i.test(name)) return 'place';
    return name;
}

function cheaperMissReply({ typeLabel, area } = {}) {
    const kind = placeKind(typeLabel);
    const where = areaPhrase(area);
    const next = /wine/i.test(kind) ? 'cheaper cozy bars nearby' : 'a cheaper spot nearby';
    return 'I couldn’t find a cheaper ' + kind + where + ' than those. Want me to look at ' + next + '?';
}

function cheaperBroadenNote({ typeLabel, area } = {}) {
    const kind = placeKind(typeLabel);
    const where = areaPhrase(area);
    return 'I couldn’t find a cheaper ' + kind + where + '. Here’s a cheaper nearby option. The listed prices aren’t confirmed.';
}

function cheaperFoundNote() {
    return 'These are a bit cheaper than what was on screen. The listed prices aren’t confirmed, so it’s worth checking with the venue.';
}

function unverifiedPriceNote() {
    return 'These are ordered by the listed price, which isn’t confirmed.';
}

function shownPriceNote() {
    return 'These are the places already on screen, starting with the lower listed prices. Those prices aren’t confirmed.';
}

function relaxedPriceNote() {
    return 'I couldn’t confirm a price in that range, so these matches aren’t limited by price.';
}

module.exports = {
    cheaperMissReply, cheaperBroadenNote, cheaperFoundNote, unverifiedPriceNote, shownPriceNote, relaxedPriceNote, areaPhrase, placeKind
};
