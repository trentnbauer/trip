import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHandler } from './app.ts';
import type { Auth } from './auth.ts';
import { aiLogFile, writeAiLog } from './providers/ai-log.ts';
import { createSecretBox, SettingsService } from './settings.ts';

test('only admins read the AI log, and the switch turns it on', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trip-ai-log-'));
  const env = { DATA_DIR: directory, AI_LOG: 'false', AI_BASE_URL: 'https://ai.example.invalid/v1', AI_MODEL: 'm' };
  let saved: Record<string, string> = {};
  const settings = new SettingsService({ listAppSettings: () => saved, saveAppSettings: values => { saved = Object.fromEntries(Object.entries({ ...saved, ...values }).filter((item): item is [string, string] => item[1] !== null)); } }, env, createSecretBox({ APP_SECRET_KEY: 'k'.repeat(32) }));
  let role: 'admin' | 'member' = 'member';
  const auth = { disabled: false, handle: async () => false, userFor: () => ({ id: 'u', name: 'U', role }) } as unknown as Auth;
  const server = createServer(createHandler({ auth, settings }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/ai-log`;

  assert.equal((await fetch(url)).status, 403);
  role = 'admin';
  assert.deepEqual(await (await fetch(url)).json(), { entries: [] });
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 405);

  // AI_LOG=false, as .env.example has it, leaves the switch to the app.
  assert.equal(settings.providers.aiLog, undefined);
  settings.save({ AI_LOG: 'true' });
  await settings.providers.aiLog!({ type: 'result', at: 'now', request: 'bridges', from: 'A', to: 'B', suggestions: [{ name: 'Old Bridge', outcome: 'Shown' }], notes: [] });
  await writeAiLog(aiLogFile(env), { type: 'call', at: 'later', ms: 1, model: 'm', call: 'rules', request: 'q', status: 200, response: 'answer' });
  const { entries } = await (await fetch(url)).json() as { entries: Array<{ type: string }> };
  assert.deepEqual(entries.map(entry => entry.type), ['call', 'result']);
});
