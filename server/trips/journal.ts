export interface JournalEntryInput {
  dayId?: string;
  title?: string;
  body: string;
  occurredAt: string;
}
export interface JournalEntry extends JournalEntryInput {
  id: string;
  tripId: string;
  createdAt: string;
  updatedAt: string;
}
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
/** An ISO 8601 time with a time zone. */
export const validTimestamp = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  && Number.isFinite(Date.parse(value));

/** Validates a journal write payload; day ownership is checked by the store/API layer. */
export function validateJournalEntryInput(value: unknown, now = new Date()): JournalEntryInput {
  if (!isObject(value)) throw new TypeError('Journal entry must be an object.');
  const title = value.title === undefined ? '' : value.title;
  if (typeof title !== 'string' || title.trim().length > 120) throw new RangeError('Journal title must be 120 characters or fewer.');
  if (typeof value.body !== 'string' || !value.body.trim()) throw new RangeError('Journal entry text is required.');
  if (value.body.length > 20000) throw new RangeError('Journal entry text must be 20,000 characters or fewer.');
  if (value.dayId !== undefined && value.dayId !== null && (typeof value.dayId !== 'string' || !value.dayId.trim() || value.dayId.length > 100)) {
    throw new RangeError('Journal day ID is invalid.');
  }
  const occurredAt = value.occurredAt === undefined ? now.toISOString() : value.occurredAt;
  if (typeof occurredAt !== 'string' || !validTimestamp(occurredAt)) throw new RangeError('Journal time must be a valid ISO 8601 timestamp.');
  return {
    ...(typeof value.dayId === 'string' ? { dayId: value.dayId } : {}),
    ...(title.trim() ? { title: title.trim() } : {}),
    body: value.body.trim(),
    occurredAt,
  };
}
const normalise = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();

/** Searches all words in title/body and returns newest entries first. */
export function searchJournalEntries(entries: readonly JournalEntry[], query: string, limit = 50): JournalEntry[] {
  const terms = normalise(query.trim()).split(/\s+/).filter(Boolean);
  const boundedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 50;
  const matching = terms.length
    ? entries.filter(entry => {
      const text = normalise(`${entry.title ?? ''} ${entry.body}`);
      return terms.every(term => text.includes(term));
    })
    : [...entries];
  return matching.sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)
    || Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, boundedLimit);
}
