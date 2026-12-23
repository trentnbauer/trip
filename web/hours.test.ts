import assert from 'node:assert/strict';
import { test } from 'node:test';
import './hours.js';

const openTimes = (globalThis as any).openTimes as (hours: string[] | undefined, date?: string) => number[][] | undefined;
const [mon, tue, wed, fri, sat, sun] = ['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-12', '2027-03-13', '2027-03-14'];
const at = (hours: string, date: string) => openTimes([hours], date);

test('gives a place\'s open times on a date', () => {
  assert.deepEqual(at('Mo-Fr 09:00-17:00', mon), [[540, 1020]]);
  assert.deepEqual(at('Mo-Fr 09:00-17:00', sat), [], 'a day not named is closed');
  assert.deepEqual(at('10:00-16:00', sun), [[600, 960]]);
  assert.deepEqual(at('Mo-Fr 8:00-12:00, 13:00-17:30', tue), [[480, 720], [780, 1050]]);
  assert.deepEqual(at('Sa-Mo 10:00-16:00', sun), [[600, 960]], 'a range over the weekend');
  assert.deepEqual(openTimes(['Mo-Fr 09:00-17:00', 'Sa 10:00-14:00'], sat), [[600, 840]], 'one rule per entry');
  assert.deepEqual(at('off', mon), []);
});

test('a later rule replaces the ones before it for its days, and a comma adds to them', () => {
  assert.deepEqual(at('Mo-Su 10:00-17:00; Tu off', tue), []);
  assert.deepEqual(at('Mo-Su 10:00-17:00; Tu off', wed), [[600, 1020]]);
  assert.deepEqual(at('Mo-Su 09:00-17:00; Su 10:00-16:00', sun), [[600, 960]]);
  assert.deepEqual(at('Mo-Fr 09:00-12:00, We 13:00-17:00', wed), [[540, 720], [780, 1020]]);
  assert.deepEqual(at('Mo-Fr 09:00-17:00, Sa 09:00-12:00', sat), [[540, 720]]);
});

test('leaves public holidays out, since it can\'t tell which days they are', () => {
  assert.deepEqual(at('Mo-Su,PH 09:00-17:00', mon), [[540, 1020]]);
  assert.deepEqual(at('Mo-Fr 09:00-17:00; PH off', mon), [[540, 1020]]);
  assert.deepEqual(at('Mo-Sa 09:00-17:00; Su,PH closed;', sun), []);
  assert.equal(at('PH off', mon), undefined);
});

test('carries on past midnight', () => {
  assert.deepEqual(at('Fr 22:00-02:00', fri), [[1320, 1560]]);
  assert.deepEqual(at('Fr 22:00-02:00', sat), [[0, 120]]);
  assert.deepEqual(at('Mo-Su 17:00-00:00', fri), [[1020, 1440]]);
  assert.deepEqual(at('24/7', fri), [[0, 2880]]);
});

test('reads hours the way people type them', () => {
  const typed = (globalThis as any).typedHours as (text: string) => string | undefined;
  for (const [text, hours] of [
    ['Mon-Fri 7am-3pm; Sat 8:30am - 2pm; Sun closed', 'Mo-Fr 07:00-15:00; Sa 08:30-14:00; Su closed'],
    ['Monday to Friday 7.30 am to 12 pm, Saturdays 8am–2pm', 'Mo-Fr 07:30-12:00, Sa 08:00-14:00'],
    ['Tues & Thurs: 9:00-17:00', 'Tu, Th 9:00-17:00'],
    ['daily 6pm-12am', 'Mo-Su 18:00-00:00'], ['weekdays 9am-5pm, weekends 10am-4pm', 'Mo-Fr 09:00-17:00, Sa-Su 10:00-16:00'],
    ['Open 24 hours', '24/7'], ['Wednesday closed', 'We closed'], ['Mo-Su,PH 08:00-15:00', 'Mo-Su, PH 08:00-15:00'],
  ] as const) {
    assert.equal(typed(text), hours, text);
    assert.ok(openTimes([hours], wed) || text.startsWith('Tues'), text);
  }
  assert.deepEqual(at(typed('Mon-Fri 7am-3pm; Sat 8am-2pm')!, sat), [[480, 840]]);
  for (const text of ['', ' ; ', '7-3', '7-3pm', '1:00-3:00pm', '7am-3:00', 'Mon-Fri', '13pm-15pm', 'whenever', 'Mon-Fri 7am-3pm ring first', 'monkey 7am-3pm'])
    assert.equal(typed(text), undefined, text);
});

test('doesn\'t guess at hours it can\'t read', () => {
  for (const hours of ['Mo-Fr sunrise-sunset', 'Oct-Apr 09:00-17:00', 'Mo-Fr 09:00+', 'Sa[1] 09:00-12:00', 'SH 09:00-17:00', 'Sa,SH 09:00-17:00', '"by appointment"', 'Mo-Fr', 'Mo-Fr 09:00-17:00 "ring first"', 'Mo-Fr 09:00-25:00', 'Tu off', ''])
    assert.equal(at(hours, wed), undefined, hours);
  assert.equal(openTimes(undefined, wed), undefined);
  assert.equal(at('24/7', undefined as never), undefined, 'no date');
  assert.equal(at('24/7', '2027-02-30'), undefined);
});
