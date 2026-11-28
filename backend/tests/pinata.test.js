'use strict';
// Tests the Pinata adapter against a local stand-in server. It checks the request shape
// (auth header, private network flag, multipart body) and how responses are read.
// It does NOT prove the live Pinata API behaves the same; run one real upload before a demo.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

const stored = new Map();
let lastUpload = null;
const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const auth = req.headers.authorization;
  if (auth !== 'Bearer test-jwt') { res.writeHead(401); return res.end('{"error":"bad auth"}'); }
  if (req.method === 'POST' && req.url === '/v3/files') {
    const text = body.toString('latin1');
    lastUpload = { network: /name="network"\r\n\r\nprivate/.test(text), size: body.length };
    const cid = 'bafy' + Math.random().toString(36).slice(2, 10);
    const id = 'pin-' + cid;
    // keep only the file part (between the part headers and the closing boundary), as Pinata would
    const boundary = req.headers['content-type'].split('boundary=')[1];
    const start = body.indexOf('\r\n\r\n', body.indexOf('name="file"')) + 4;
    const end = body.indexOf('\r\n--' + boundary, start);
    stored.set(cid, body.subarray(start, end));
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ data: { id, cid, network: 'private' } }));
  }
  if (req.method === 'GET' && req.url.startsWith('/files/')) {
    const cid = req.url.replace('/files/', '').split('?')[0];
    if (!stored.has(cid)) { res.writeHead(404); return res.end(); }
    res.writeHead(200);
    return res.end(stored.get(cid));
  }
  if (req.method === 'DELETE' && req.url.startsWith('/v3/files/private/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"data":"deleted"}');
  }
  if (req.url === '/v3/files/private/fail') { res.writeHead(500); return res.end('boom'); }
  res.writeHead(404); res.end();
});

test('Pinata adapter: upload, download, delete against the stand-in', async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  process.env.STORAGE_MODE = 'pinata';
  process.env.PINATA_JWT = 'test-jwt';
  process.env.PINATA_UPLOAD_URL = `http://127.0.0.1:${port}/v3/files`;
  process.env.PINATA_API_URL = `http://127.0.0.1:${port}/v3/files/private`;
  process.env.PINATA_GATEWAY = `127.0.0.1:${port}`;
  process.env.PINATA_GATEWAY_SCHEME = 'http';
  try {
    const pinata = require('../src/storage/pinata');
    const payload = Buffer.from('ciphertext-bytes-0123456789');
    const up = await pinata.put(payload);
    assert.ok(up.cid.startsWith('bafy'));
    assert.ok(up.pinataFileId.startsWith('pin-'));
    assert.strictEqual(lastUpload.network, true, 'upload must request the private network');
    assert.deepStrictEqual(await pinata.get(up.cid), payload);
    await pinata.remove(up.cid, up.pinataFileId); // resolves without throwing
  } finally {
    server.close();
  }
});

test('Pinata adapter: a missing JWT is reported clearly', async () => {
  delete process.env.PINATA_JWT;
  const config = require('../src/config');
  config.pinataJwt = undefined;
  const pinata = require('../src/storage/pinata');
  await assert.rejects(() => pinata.put(Buffer.from('x')), /PINATA_JWT is not set/);
});
