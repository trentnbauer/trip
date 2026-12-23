import { appendFile, rename, stat } from 'node:fs/promises';

const MAX_LOG_BYTES = 10 * 1024 * 1024;

/**
 * A fetch for the AI service that also writes down what was asked and answered, one JSON line per call, for improving
 * suggestions. Only used with AI_LOG=true, since requests hold places. Headers are never written: they hold the key.
 * The instructions are cut to their first words, which say which call it was; the full text is in the code.
 */
export function aiLogFetch(file: string, fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const started = Date.now();
    const write = async (outcome: { status?: number; response?: string; error?: string }) => {
      // A log that can't be written must not stop the plan.
      try {
        const { model, messages } = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: string }> };
        const line = JSON.stringify({ at: new Date(started).toISOString(), ms: Date.now() - started, model, call: messages[0].content.slice(0, 60), request: messages[1].content, ...outcome });
        // One older file is kept, so the log never takes more than about twice the limit.
        if ((await stat(file).catch(() => undefined))?.size! > MAX_LOG_BYTES) await rename(file, file + '.1');
        await appendFile(file, line + '\n', { mode: 0o600 });
      } catch (error) {
        console.warn(`AI log not written: ${error instanceof Error ? error.message : 'failed'}`);
      }
    };
    let response: Response, text: string;
    try {
      response = await fetchImpl(input, init);
      text = await response.clone().text();
    } catch (error) {
      await write({ error: error instanceof Error ? error.message : 'failed' });
      throw error;
    }
    await write({ status: response.status, response: text.slice(0, 200_000) });
    return response;
  };
}
