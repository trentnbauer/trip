import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRevisionCreate } from './revision-validation.ts';

test('accepts an empty revision request or a trimmed reason', () => {
  assert.deepEqual(parseRevisionCreate({}), { ok: true, value: {} });
  assert.deepEqual(parseRevisionCreate({ reason: '  Before major edits  ' }), {
    ok: true,
    value: { reason: 'Before major edits' },
  });
});

test('rejects malformed bodies and server-controlled fields', () => {
  assert.equal(parseRevisionCreate(null).ok, false);
  assert.equal(parseRevisionCreate([]).ok, false);
  const result = parseRevisionCreate({ id: 'revision-id', tripId: 'trip-id', snapshot: {} });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.issues.some(issue => issue.path === 'id'));
    assert.ok(result.issues.some(issue => issue.path === 'tripId'));
    assert.ok(result.issues.some(issue => issue.path === 'snapshot'));
  }
});

test('rejects empty and oversized reasons', () => {
  assert.equal(parseRevisionCreate({ reason: '  ' }).ok, false);
  assert.equal(parseRevisionCreate({ reason: 'x'.repeat(201) }).ok, false);
  assert.equal(parseRevisionCreate({ reason: 123 }).ok, false);
});
