import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { aiLogFetch, readAiLog } from './ai-log.ts';

const init = { method: 'POST', headers: { authorization: 'Bearer ' + 'k'.repeat(12) }, body: JSON.stringify({ model: 'm', messages: [{ content: 'rules' }, { content: 'question' }] }) };

test('writes each AI call and its answer, never the key, and leaves the answer readable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ai-log-'));
  const file = join(dir, 'ai-log.jsonl');
  try {
    const response = await aiLogFetch(file, async () => new Response('answer'))('https://ai.example.invalid', init);
    assert.equal(await response.text(), 'answer');
    await aiLogFetch(file, async () => new Response('Wrong key ' + 'k'.repeat(12)))('https://ai.example.invalid', init);
    await assert.rejects(aiLogFetch(file, async () => { throw new Error('offline'); })('https://ai.example.invalid', init), /offline/);
    const raw = await readFile(file, 'utf8');
    const [ok, refused, failed] = raw.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual([ok.model, ok.call, ok.request, ok.status, ok.response], ['m', 'rules', 'question', 200, 'answer']);
    assert.equal(refused.response, 'Wrong key [key]');
    assert.equal(failed.error, 'offline');
    assert.deepEqual((await readAiLog(file, 2)).map(entry => entry.type === 'call' && (entry.error ?? entry.response)), ['offline', 'Wrong key [key]']);
    assert.doesNotMatch(raw, /kkkk/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a log that cannot be written does not stop the call', async () => {
  const response = await aiLogFetch('/nonexistent/ai-log.jsonl', async () => new Response('answer'))('https://ai.example.invalid', init);
  assert.equal(await response.text(), 'answer');
});
