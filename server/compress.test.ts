import assert from 'node:assert/strict';
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { gzipAnswers } from './compress.ts';

const long = JSON.stringify({ text: 'Great Ocean Road '.repeat(500) }), JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };

async function ask(answer: (res: ServerResponse) => void, accept = 'gzip, br', method = 'GET'): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const server = createServer((req, res) => { gzipAnswers(req, res); answer(res); }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await new Promise((resolve, reject) => {
      request({ port: (server.address() as { port: number }).port, method, headers: { 'accept-encoding': accept } }, res => {
        const parts: Buffer[] = [];
        res.on('data', part => parts.push(part)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
      }).on('error', reject).end();
    });
  } finally { server.close(); }
}

test('long text is gzipped, with its status, headers and true length', async () => {
  const { status, headers, body } = await ask(res => { res.writeHead(201, { ...JSON_TYPE, 'content-length': long.length, location: '/x' }).end(long); });
  assert.deepEqual([status, headers['content-encoding'], headers.location, headers.vary, Number(headers['content-length'])], [201, 'gzip', '/x', 'accept-encoding', body.length]);
  assert.equal(gunzipSync(body).toString(), long);
  assert.ok(body.length < long.length / 10);
});

test('short text, pictures, HEAD and browsers that refuse gzip get the answer as it is', async () => {
  const plain = (res: ServerResponse) => { res.writeHead(200, JSON_TYPE).end(long); };
  for (const result of [await ask(res => { res.writeHead(200, JSON_TYPE).end('{}'); }), await ask(plain, ''), await ask(plain, 'br, gzip;q=0'), await ask(plain, 'gzip', 'HEAD'),
    await ask(res => { res.writeHead(200, { 'content-type': 'image/webp' }).end(Buffer.alloc(5000)); }), await ask(res => { res.writeHead(204).end(); })]) {
    assert.equal(result.headers['content-encoding'], undefined);
  }
  assert.equal((await ask(plain, 'br, gzip;q=0')).body.toString(), long);
});

test('events and answers sent in parts go out at once', async () => {
  for (const type of ['text/event-stream; charset=utf-8', 'text/plain']) {
    const { headers, body } = await ask(res => { res.writeHead(200, { 'content-type': type }); res.flushHeaders(); res.write('one '); res.end('two ' + 'x'.repeat(5000)); });
    assert.equal(headers['content-encoding'], undefined);
    assert.equal(headers['content-type'], type);
    assert.ok(body.toString().startsWith('one two xxx'));
  }
});
