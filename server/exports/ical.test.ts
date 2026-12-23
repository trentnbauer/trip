import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportIcal } from './ical.ts';

const stop = {
  id: 'stop-1', name: 'A lookout, with a view', category: 'scenic_lookout' as const,
  location: { label: 'Ridge, Victoria', latitude: -37.8, longitude: 144.9 },
  description: 'A long description with a comma, semicolon; and a newline\nsecond line.',
  durationMinutes: 45, notes: 'Bring camera',
};
const day = {
  dayNumber: 1, date: '2027-03-12',
  stops: [{
    association: { order: 1, plannedArrival: '10:15', plannedDeparture: '11:00' },
    stop,
  }],
};

test('exports timed calendar events with escaped text and stable metadata', () => {
  const calendar = exportIcal([day], { name: 'Weekend trip', now: new Date('2026-12-21T08:00:00.000Z') });
  assert.ok(calendar.includes('X-WR-CALNAME:Weekend trip'));
  assert.ok(calendar.includes('DTSTART:20270312T101500'));
  assert.ok(calendar.includes('DTEND:20270312T110000'));
  assert.ok(calendar.includes('SUMMARY:A lookout\\, with a view'));
  assert.ok(calendar.replace(/\r\n /g, '').includes('DESCRIPTION:scenic_lookout\\nA long description with a comma\\, semicolon\\; and a newline\\nsecond line.'));
  assert.ok(calendar.includes('GEO:-37.8;144.9'));
  assert.ok(calendar.includes('DTSTAMP:20261221T080000Z'));
});

test('exports unscheduled stops as all-day events', () => {
  const calendar = exportIcal([{ ...day, stops: [{ association: { order: 1 }, stop }] }], { now: new Date('2026-12-21T08:00:00.000Z') });
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20270312'));
  assert.ok(calendar.includes('DTEND;VALUE=DATE:20270313'));
});

test('folds long UTF-8 content lines at no more than 75 octets', () => {
  const calendar = exportIcal([{ ...day, stops: [{ association: { order: 1 }, stop: { ...stop, name: 'Photographic location '.repeat(8) } }] }], { now: new Date('2026-12-21T08:00:00.000Z') });
  for (const line of calendar.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `Line exceeds 75 octets: ${line}`);
  assert.ok(calendar.includes('\r\n '));
});

test('rejects invalid dates and malformed scheduled times', () => {
  assert.throws(() => exportIcal([{ ...day, date: '2027-02-30' }]), /valid calendar date/i);
  assert.throws(() => exportIcal([{ ...day, stops: [{ association: { order: 1, plannedArrival: '25:00' }, stop }] }]), /valid 24-hour/i);
});

test('a stay past midnight ends the next day instead of failing the whole calendar', () => {
  const stay = (association: object, durationMinutes: number) => exportIcal([{ ...day, stops: [{ association: { order: 1, ...association }, stop: { ...stop, durationMinutes } }] }]);
  assert.ok(stay({ plannedArrival: '18:00' }, 900).includes('DTEND:20270313T090000'));
  assert.ok(stay({ plannedArrival: '18:00', plannedDeparture: '09:30' }, 900).includes('DTEND:20270313T093000'));
  assert.ok(stay({ plannedDeparture: '00:30' }, 60).includes('DTSTART:20270312T000000'));
});
