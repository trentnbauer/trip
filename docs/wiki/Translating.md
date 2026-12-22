# Translating Trip

Trip is ready for other languages. Every word it shows goes through one translation step: pages, messages, emails, notifications and error messages. A language is one file. If you'd like Trip in your language, add that file.

## How it works

- **The English text is the key.** In the code, text is written as `tl('Save')`. The file `lib/locales/en.json` lists every text Trip shows. A language file maps each English text to its translation:

  ```json
  { "Save": "Speichern", "{n} items": "{n} Einträge" }
  ```

- **Placeholders** in braces, such as `{n}` or `{name}`, are filled in by Trip. Keep each one exactly as it is, in whatever position your language needs. A test checks this.
- **Anything left out stays in English.** You can translate a file bit by bit.
- **Dates, numbers and money** follow each person's locale on their own. You don't translate them.
- **Which language a person sees:** their own choice in Settings, else their browser's language, else English.

## Add a language

1. Copy `lib/locales/en.json` to `lib/locales/xx.json`, where `xx` is the two-letter language code, such as `de` or `fr`.
2. Translate the values, the text on the right. Never change the keys on the left.
3. List it in `lib/i18n.ts`:
   - import the file: `import de from './locales/de.json' with { type: 'json' };`
   - add it to `LANGS` with the language's own name: `{ en: 'English', de: 'Deutsch' }`
   - add it to `DICTS`: `{ de }`
4. Run `npm test`. It checks that your file has every key and keeps every placeholder.
5. Open a pull request.

## Keeping a language up to date

When the app's text changes, run `npm run i18n` to rewrite `en.json`. The test then lists the keys each language file is missing, and the ones it no longer needs. A missing key falls back to English until someone translates it.

## For developers

- Put every word a person sees through `tl()`: `tl('Saved')`, or `tl('{n} items', { n })` with values. Write whole sentences with placeholders, not sentences pieced together with `+`. Word order differs between languages.
- Text that's saved, such as activity-log entries, is written in English with `tx()`, for example `tx('renamed “{name}”', { name })`, and shown with `tlog()`. Older entries translate too, as long as their wording matches a key.
- Stored values, such as statuses, stay in English. Translate them where they're shown: `tl(item.status)`.
- On the server, answer errors with `{ error: 'Plain English.' }`; they're listed for translators and sent in the reader's language. For an error you throw that a person will see, write the message with `tx()`: `throw new Error(tx('No API at {address}.', { address }))`.
- The server runs each request in its reader's language, even across `await`. Build text inside the function that sends it, not when a file loads. For an email or notification, use `inLang(lang, locale, () => …)` with the recipient's language.
- Leave prompts to an AI in English, and tell the model which language to answer in.
