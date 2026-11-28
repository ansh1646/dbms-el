'use strict';
// Stores ciphertext files in a local folder. Used by default so the project runs without Pinata.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const dir = path.resolve(config.localStorageDir);
fs.mkdirSync(dir, { recursive: true });

const safeName = (id) => /^[a-f0-9]{32}$/.test(id);

async function put(buffer) {
  const id = crypto.randomBytes(16).toString('hex');
  await fs.promises.writeFile(path.join(dir, id + '.bin'), buffer);
  return { cid: 'local-' + id, pinataFileId: 'local-' + id };
}

async function get(cid) {
  const id = cid.replace(/^local-/, '');
  if (!safeName(id)) throw new Error('Invalid storage id');
  return fs.promises.readFile(path.join(dir, id + '.bin'));
}

async function remove(cid) {
  const id = cid.replace(/^local-/, '');
  if (!safeName(id)) return;
  await fs.promises.rm(path.join(dir, id + '.bin'), { force: true });
}

module.exports = { put, get, remove, name: 'local' };
