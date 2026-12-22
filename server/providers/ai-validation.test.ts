import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_TRIP_PREFERENCES } from '../trips/model.ts';
import type { AiItineraryRequest, AiItinerarySuggestion } from './contracts.ts';
import { restoreKeptStops, validateAiItinerarySuggestion } from './ai-validation.ts';

const location = { label: 'Example', latitude: -37.8, longitude: 144.9 };
const place = (id: string) => ({
  id,
  name: `Example ${id}`,
  category: 'attraction' as const,
  location,
  source: { provider: 'example-places', providerPlaceId: id },
});

const request = (): AiItineraryRequest => ({
  trip: {
    startDate: '2027-03-12',
    endDate: '2027-03-14',
    startLocation: location,
    preferences: DEFAULT_TRIP_PREFERENCES,
  },
  candidates: ['place-1', 'place-2', 'place-3'].map(id => ({ placeId: id, place: place(id) })),
  requiredPlaceIds: ['place-1'],
  lockedStops: [{ placeId: 'place-2', dayNumber: 2, order: 1 }],
});

const validSuggestion = (): AiItinerarySuggestion => ({
  days: [
    { dayNumber: 1, placeIds: ['place-1'], rationale: 'A short first day.' },
    { dayNumber: 2, placeIds: ['place-2', 'place-3'] },
    { dayNumber: 3, placeIds: [] },
  ],
  warnings: [],
});

test('accepts suggestions that use real candidates and preserve locked stop positions', () => {
  const result = validateAiItinerarySuggestion(request(), validSuggestion());
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.value, validSuggestion());
});


test('rejects dated suggestions that omit a calendar day', () => {
  const suggestion = validSuggestion();
  suggestion.days.pop();
  const result = validateAiItinerarySuggestion(request(), suggestion);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'days' && issue.message.includes('every calendar day')));
  }
});

test('allows partial day numbering when the trip has no fixed date range', () => {
  const input = request();
  delete input.trip.startDate;
  delete input.trip.endDate;
  const suggestion = validSuggestion();
  suggestion.days.pop();
  const result = validateAiItinerarySuggestion(input, suggestion);
  assert.equal(result.ok, true);
});

test('accepts an explicit empty day when no candidate stop fits that date', () => {
  const suggestion = validSuggestion();
  suggestion.days[2].placeIds = [];
  const result = validateAiItinerarySuggestion(request(), suggestion);
  assert.equal(result.ok, true);
});

test('rejects invented places, duplicate place use and duplicate day numbers', () => {
  const suggestion = validSuggestion();
  suggestion.days[0].placeIds = ['place-1', 'hallucinated-place'];
  suggestion.days[1].placeIds = ['place-1', 'place-3'];
  suggestion.days[1].dayNumber = 1;
  const result = validateAiItinerarySuggestion(request(), suggestion);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.message.includes('real place candidate')));
    assert.ok(result.issues.some(issue => issue.message.includes('only once')));
    assert.ok(result.issues.some(issue => issue.message.includes('Day numbers must be unique')));
  }
});

test('rejects missing required places and moved locked stops', () => {
  const suggestion = validSuggestion();
  suggestion.days[0].placeIds = ['place-2'];
  suggestion.days[1].placeIds = ['place-3'];
  const result = validateAiItinerarySuggestion(request(), suggestion);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.message.includes('Required place place-1 is missing')));
    assert.ok(result.issues.some(issue => issue.message.includes('kept places on day 2 must all stay')));
  }
});

test('rejects day numbers outside the trip dates and malformed warning/rationale fields', () => {
  const suggestion = validSuggestion();
  suggestion.days[0].dayNumber = 4;
  suggestion.days[0].rationale = 'x'.repeat(1001);
  suggestion.warnings = [123 as unknown as string];
  const result = validateAiItinerarySuggestion(request(), suggestion);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'days[0].dayNumber'));
    assert.ok(result.issues.some(issue => issue.path === 'days[0].rationale'));
    assert.ok(result.issues.some(issue => issue.path === 'warnings'));
  }
});

test('rejects inconsistent or duplicate candidate identities', () => {
  const input = request();
  input.candidates[1] = { placeId: 'place-2', place: place('different-id') };
  input.candidates.push({ placeId: 'place-2', place: place('place-2') });
  const result = validateAiItinerarySuggestion(input, validSuggestion());
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'request.candidates[1].place.id'));
    assert.ok(result.issues.some(issue => issue.path === 'request.candidates[3].placeId'));
  }
});

test('rejects malformed suggestion objects and unknown fields', () => {
  assert.equal(validateAiItinerarySuggestion(request(), null).ok, false);
  const result = validateAiItinerarySuggestion(request(), {
    ...validSuggestion(),
    generatedPlaceNames: ['made up'],
    days: [{ dayNumber: 1, placeIds: ['place-1'], secret: true }],
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'generatedPlaceNames'));
    assert.ok(result.issues.some(issue => issue.path === 'days[0].secret'));
  }
});

test('on the day being redone, kept places may move but must stay in order', () => {
  const redo = (): AiItineraryRequest => ({ ...request(), requiredPlaceIds: ['place-1', 'place-2'], lockedStops: [{ placeId: 'place-2', dayNumber: 2, order: 1 }, { placeId: 'place-1', dayNumber: 2, order: 2 }], flexibleDay: 2 });
  const day2 = (placeIds: string[]): AiItinerarySuggestion => ({ days: [{ dayNumber: 1, placeIds: [] }, { dayNumber: 2, placeIds }, { dayNumber: 3, placeIds: [] }], warnings: [] });
  assert.equal(validateAiItinerarySuggestion(redo(), day2(['place-3', 'place-2', 'place-1'])).ok, true, 'a new stop before them');
  assert.equal(validateAiItinerarySuggestion(redo(), day2(['place-2', 'place-3', 'place-1'])).ok, true, 'a new stop between them');
  assert.equal(validateAiItinerarySuggestion(redo(), day2(['place-1', 'place-2', 'place-3'])).ok, false, 'swapped');
  assert.equal(validateAiItinerarySuggestion({ ...redo(), flexibleDay: undefined }, day2(['place-3', 'place-2', 'place-1'])).ok, true, 'on any other day too');
  const fixed = restoreKeptStops(redo(), day2(['place-3', 'place-1'])) as AiItinerarySuggestion;
  assert.deepEqual(fixed.days[1].placeIds, ['place-2', 'place-1', 'place-3'], 'a kept place the model dropped is put back');
  assert.equal(validateAiItinerarySuggestion(redo(), fixed).ok, true);
});
