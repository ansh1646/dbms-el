'use strict';
// Pinata private storage adapter (Pinata v3 API).
// NOTE: written against the public Pinata v3 documentation. It could not be tested
// live in the build sandbox because no Pinata account was available. Run it once with
// your own keys (STORAGE_MODE=pinata) before the presentation.
const config = require('../config');


function headers() {
  if (!config.pinataJwt) throw new Error('PINATA_JWT is not set');
  return { Authorization: `Bearer ${config.pinataJwt}` };
}

async function put(buffer) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'application/octet-stream' }), 'encrypted.bin');
  form.append('network', 'private');
  const res = await fetch(config.pinataUploadUrl, { method: 'POST', headers: headers(), body: form });
  if (!res.ok) throw new Error(`Pinata upload failed (${res.status}): ${await res.text()}`);
  const json = await res.json();
  return { cid: json.data.cid, pinataFileId: json.data.id };
}

async function get(cid) {
  if (!config.pinataGateway) throw new Error('PINATA_GATEWAY is not set');
  const token = config.pinataGatewayToken ? `?pinataGatewayToken=${config.pinataGatewayToken}` : '';
  const res = await fetch(`${config.pinataGatewayScheme}://${config.pinataGateway}/files/${cid}${token}`, { headers: headers() });
  if (!res.ok) throw new Error(`Pinata download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function remove(cid, pinataFileId) {
  if (!pinataFileId || pinataFileId.startsWith('local-')) return;
  await fetch(`${config.pinataApiUrl}/${pinataFileId}`, { method: 'DELETE', headers: headers() });
}

module.exports = { put, get, remove, name: 'pinata' };
