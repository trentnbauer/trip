import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';

// Not text/event-stream: its events have to arrive one by one.
const TEXT = /^(?:text\/(?!event-stream)|application\/(?:json|[\w.-]+\+xml)|image\/svg\+xml)/;
const MIN_BYTES = 1024;

/**
 * Sends an answer's text gzipped to browsers that take it. Off the main thread, so a long answer holds up nobody else.
 * The headers wait for end(), which knows how much there is; an answer sent in parts goes out as it is.
 */
export function gzipAnswers(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader('vary', 'accept-encoding');
  if (req.method === 'HEAD' || !/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(String(req.headers['accept-encoding'] ?? ''))) return;
  const writeHead = res.writeHead.bind(res), end = res.end.bind(res), write = res.write.bind(res), flushHeaders = res.flushHeaders.bind(res);
  let held: [number, OutgoingHttpHeaders] | undefined;
  const send = () => { if (held) { const head = held; held = undefined; writeHead(...head); } };
  res.writeHead = ((status: number, headers: OutgoingHttpHeaders = {}) => {
    if (!TEXT.test(String(headers['content-type'] ?? ''))) return writeHead(status, headers);
    held = [status, headers];
    return res;
  }) as typeof res.writeHead;
  res.flushHeaders = () => { send(); flushHeaders(); };
  res.write = ((...args: Parameters<typeof write>) => { send(); return write(...args); }) as typeof res.write;
  res.end = ((body?: unknown, ...rest: []) => {
    if (!held || !(typeof body === 'string' || body instanceof Uint8Array) || Buffer.byteLength(body) < MIN_BYTES) { send(); return end(body as string, ...rest); }
    const [status, headers] = held;
    held = undefined;
    gzip(body, (error, zipped) => {
      if (res.destroyed) return; // the browser left meanwhile
      if (error) writeHead(status, headers).end(body);
      else { writeHead(status, { ...headers, 'content-encoding': 'gzip', 'content-length': zipped.byteLength }); end(zipped); }
    });
    return res;
  }) as typeof res.end;
}
