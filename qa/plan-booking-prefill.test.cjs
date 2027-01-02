'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { prefillBookingUrl, bookingLink } = require('../src/services/venue-helpers');
const Rooms = require('../src/launch/rooms');

test('external booking URLs prefill party, date, and time only on known public provider hosts', () => {
  assert.equal(
    prefillBookingUrl('https://www.opentable.com/r/fictional-boston', { party: 4, date: '2027-01-03', time: '19:30' }),
    'https://www.opentable.com/r/fictional-boston?covers=4&dateTime=2027-01-03T19%3A30'
  );
  assert.equal(
    prefillBookingUrl('https://resy.com/cities/bos/fictional', { party: 2, date: '2027-01-03', time: '19:30' }),
    'https://resy.com/cities/bos/fictional?seats=2&date=2027-01-03'
  );
  assert.equal(
    prefillBookingUrl('https://www.exploretock.com/fictional', { party: 3, date: '2027-01-03', time: '20:00' }),
    'https://www.exploretock.com/fictional?size=3&date=2027-01-03&time=20%3A00'
  );
  assert.equal(
    prefillBookingUrl('https://www.sevenrooms.com/reservations/fictional', { party: 5, date: '2027-01-03' }),
    'https://www.sevenrooms.com/reservations/fictional?party_size=5&date=2027-01-03'
  );
  assert.equal(
    prefillBookingUrl('https://fictional.example/book', { party: 2, date: '2027-01-03', time: '19:00' }),
    'https://fictional.example/book'
  );
  const booked = Rooms.stopBooking(
    { is_active: true, resy_url: 'https://resy.com/cities/bos/fictional', phone: '617-555-0100' },
    { party: 2, date: '2027-01-03', time: '19:00' }
  );
  assert.match(booked.reservation_url, /seats=2/);
  assert.equal(booked.reservation_provider, 'Resy');
  assert.equal(booked.reservation_phone, '6175550100');
  assert.equal(bookingLink({ resy_url: 'https://resy.com/cities/bos/fictional' }).reservation_confirmed, false);
});
