import { tl } from '../../lib/i18n.ts';

/** Takes the optional id out of a new note or cost. The app names its own, so one sent again after a lost answer isn't added twice. */
export function takeClientId(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('id' in body)) return undefined;
  const { id } = body;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw new TypeError(tl('The id must be a UUID in lower case.'));
  delete (body as { id?: unknown }).id;
  return id;
}
