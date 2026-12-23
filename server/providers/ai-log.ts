import { appendFile, readFile, rename, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** One call to the AI service, as it was asked and answered. */
export interface AiCallEntry { type: 'call'; at: string; ms: number; model: string; call: string; request: string; status?: number; response?: string; error?: string }
/** One search as the traveller saw it: every place the AI named and what became of it. */
export interface AiResultEntry { type: 'result'; at: string; request: string; from: string; to: string; suggestions: Array<{ name: string; outcome: string }>; notes: string[]; error?: string }
export type AiLogEntry = AiCallEntry | AiResultEntry;

export const aiLogFile = (env: Readonly<Record<string, string | undefined>>) => join(env.DATA_DIR || resolve('data'), 'ai-log.jsonl');

/** Adds a line. A log that can't be written must not stop the plan. */
export async function writeAiLog(file: string, entry: AiLogEntry): Promise<void> {
  try {
    // One older file is kept, so the log never takes more than about twice the limit.
    if ((await stat(file).catch(() => undefined))?.size! > MAX_LOG_BYTES) await rename(file, file + '.1');
    await appendFile(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch (error) {
    console.warn(`AI log not written: ${error instanceof Error ? error.message : 'failed'}`);
  }
}

/** The latest entries, newest first. The older file fills up what the current one doesn't have. */
export async function readAiLog(file: string, limit: number): Promise<AiLogEntry[]> {
  const entries: AiLogEntry[] = [];
  for (const one of [file, file + '.1']) {
    const lines = (await readFile(one, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })).split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      if (entries.length >= limit) return entries;
      // A line cut off by a crash is skipped. Lines from before there were results have no type.
      try { entries.push({ type: 'call', ...JSON.parse(line) }); } catch { /* skipped */ }
    }
  }
  return entries;
}

/**
 * A fetch for the AI service that also writes down what was asked and answered, for improving suggestions. Only used
 * with AI_LOG=true, since requests hold places. Headers are never written: they hold the key, which is also taken out of
 * the answer in case the service repeats it. The instructions are cut to their first words, which say which call it was.
 */
export function aiLogFetch(file: string, fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const started = Date.now();
    const key = new Headers(init?.headers).get('authorization')?.replace(/^Bearer\s+/i, '');
    const clean = (text: string) => key ? text.replaceAll(key, '[key]') : text;
    const write = async (outcome: Pick<AiCallEntry, 'status' | 'response' | 'error'>) => {
      let asked: { model: string; messages: Array<{ content: string }> };
      try { asked = JSON.parse(String(init?.body)); } catch { return; }
      await writeAiLog(file, { type: 'call', at: new Date(started).toISOString(), ms: Date.now() - started, model: asked.model, call: asked.messages[0].content.slice(0, 60), request: asked.messages[1].content, ...outcome });
    };
    let response: Response, text: string;
    try {
      response = await fetchImpl(input, init);
      text = await response.clone().text();
    } catch (error) {
      await write({ error: clean(error instanceof Error ? error.message : 'failed') });
      throw error;
    }
    await write({ status: response.status, response: clean(text).slice(0, 200_000) });
    return response;
  };
}
