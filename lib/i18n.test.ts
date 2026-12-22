// Translations: the catalogue (lib/locales/en.json) matches the text in the code, and every language file has every key.
// After changing text, run `npm run i18n` to rewrite en.json.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dicts, inLang, lang, LANGS, langOf, locale, localeFor, resolveLang, tl, tlog, tx } from './i18n.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = (dir: string): string[] => !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (['node_modules', 'locales'].includes(d.name) || d.name.startsWith('dist') ? [] : files(join(dir, d.name))) : /\.(ts|tsx|js)$/.test(d.name) && !/\.test\./.test(d.name) ? [join(dir, d.name)] : []));
const unquote = (q: string, body: string) => new Function(`return ${q}${body}${q}`)() as string; // our own source's string literals

/** Every text the code passes to tl() or tx() as a literal, and the server's { error: '…' } answers. */
function keys(): string[] {
  const out = new Set<string>();
  for (const f of ['lib', 'server', 'web'].flatMap((d) => files(join(root, d))).filter((f) => !f.endsWith('i18n.ts'))) { // i18n.ts: only examples in comments
    const src = readFileSync(f, 'utf8');
    // web/app.js helpers that pass their first text through tl() themselves.
    for (const m of src.matchAll(/\b(?:t[lx]|toast|askConfirm|showDrawer|openEditor|row)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g)) out.add(m[1] != null ? unquote("'", m[1]) : unquote('"', m[2]));
    if (f.includes('/web/')) {
      // Field labels for openEditor, and label tables marked "// i18n: labels" (only their readable words, not keys such as NOMINATIM_BASE_URL).
      for (const m of src.matchAll(/\blabel: *'((?:[^'\\\n]|\\.)*)'/g)) out.add(unquote("'", m[1]));
      for (const line of src.split('\n').filter((l) => l.includes('// i18n: labels'))) for (const m of line.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) { const text = unquote("'", m[1]); if (/^[A-Z](?=.*[a-z])[^_]*$/.test(text)) out.add(text); }
    }
    // What a form got wrong, shown beside the field's name (problemText in web/app.js).
    if (/server\/trips\/.*validation\.ts$/.test(f)) for (const m of src.matchAll(/\bmessage: *'((?:[^'\\\n]|\\.)*)'/g)) out.add(unquote("'", m[1]));
    if (f.includes('/server/')) for (const m of src.matchAll(/\berror: *'((?:[^'\\\n]|\\.)*)'/g)) out.add(unquote("'", m[1]));
  }
  for (const text of pageTexts(readFileSync(join(root, 'web/index.html'), 'utf8'))) out.add(text);
  out.delete('');
  return [...out].sort();
}
/** The fixed words in web/index.html's body: text between tags and placeholder, aria-label and title attributes. web/app.js passes the same through tl() at start. */
function pageTexts(html: string): string[] {
  const without = (s: string, open: string, close: string) => s.split(open).map((part, i) => i ? part.split(close).slice(1).join(close) : part).join('');
  const body = [['<!--', '-->'], ['<script', '</script>'], ['<style', '</style>']].reduce((s, [open, close]) => without(s, open, close), html.split(/<body[^>]*>/)[1] ?? '');
  const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' } as Record<string, string>)[e]);
  const out = [...body.matchAll(/>([^<]+)</g)].map((m) => decode(m[1]).trim())
    .concat([...body.matchAll(/\b(?:placeholder|aria-label|title)="([^"]*)"/g)].map((m) => decode(m[1]).trim()));
  return out.filter((t) => /\p{L}/u.test(t));
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('the catalogue lists every text in the code', () => {
  const want = Object.fromEntries(keys().map((k) => [k, k]));
  const path = join(root, 'lib/locales/en.json');
  if (process.env.WRITE_I18N) writeFileSync(path, JSON.stringify(want, null, 1) + '\n');
  const have = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(Object.keys(have).filter((k) => !(k in want)), [], 'in en.json but no longer in the code: run npm run i18n');
  assert.deepEqual(Object.keys(want).filter((k) => !(k in have)), [], 'in the code but not in en.json: run npm run i18n');
});

test('the page\'s fixed words and the label tables reach the catalogue', () => {
  const html = '<html><head><title>x</title></head><body><button aria-label="Close panel">✕</button> <p title="A hint">Plan your <b>trip</b> &amp; go</p><script>"No"</script><!-- <b>No</b> --><style>p{}</style><input placeholder="Search…"></body>';
  assert.deepEqual(pageTexts(html).sort(), ['A hint', 'Close panel', 'Plan your', 'Search…', 'trip', '& go'].sort());
  const en = JSON.parse(readFileSync(join(root, 'lib/locales/en.json'), 'utf8'));
  for (const k of ['Find a stop in this trip…', 'Zoom in', 'Scenic lookout', 'Maps & places', 'Not dated yet', 'Odometer now (optional)']) assert.ok(k in en, k);
  for (const k of ['NOMINATIM_BASE_URL', 'geocoding', 'scenic_lookout']) assert.ok(!(k in en), k);
});

test('every language file has every key, with the same placeholders, and is listed', () => {
  const dir = join(root, 'lib/locales'), en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8'));
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && x !== 'en.json')) {
    const code = f.slice(0, -5), d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    assert.ok(LANGS[code] && dicts()[code], `${f}: add it to LANGS and DICTS in lib/i18n.ts`);
    assert.deepEqual(Object.keys(en).filter((k) => !(k in d)), [], `${f} is missing keys`);
    assert.deepEqual(Object.keys(d).filter((k) => !(k in en)), [], `${f} has keys that aren't in en.json`);
    for (const k of Object.keys(en)) if (d[k]) assert.equal(placeholders(d[k]), placeholders(k), `${f}: "${k}" must keep its {placeholders}`);
  }
});

test('tl fills placeholders, and English is the text itself', () => {
  assert.equal(tl('Save'), 'Save');
  assert.equal(tl('{n} saved', { n: 3 }), '3 saved');
  assert.equal(tl('{a}{b}', { a: 'x', b: false }), 'x'); // false and null show nothing, as in JSX
  assert.equal(tl('Keep {this}'), 'Keep {this}');
});

test('a language comes from the choice, else the browser, else English', () => {
  assert.equal(resolveLang('', ['xx-YY', 'en-AU']), 'en');
  assert.equal(resolveLang('zz', []), 'en');
  assert.equal(localeFor('en', ['de-DE', 'en-AU']), 'en-AU'); // English with Australian dates
  assert.deepEqual(langOf({ locale: 'en-GB' }), ['en', 'en-GB']);
  const was = [lang(), locale()];
  assert.deepEqual(inLang('en', 'en-NZ', () => [lang(), locale()]), ['en', 'en-NZ']);
  assert.deepEqual([lang(), locale()], was);
});

test('saved English text shows translated, values and all', () => {
  const d = dicts();
  d.zz = { 'renamed “{name}”': '„{name}“ umbenannt', 'Not found': 'Nicht gefunden' };
  try {
    assert.equal(tlog(tx('renamed “{name}”', { name: 'Front door' }), 'zz'), '„Front door“ umbenannt');
    assert.equal(tlog('Not found', 'zz'), 'Nicht gefunden');
    assert.equal(tlog('something nobody translated', 'zz'), 'something nobody translated');
  } finally { delete d.zz; }
});
