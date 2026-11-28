'use strict';
// AES-256-GCM. The 12-byte IV and 16-byte auth tag are stored in MySQL,
// the ciphertext is stored in the file store (local folder or Pinata).
const crypto = require('crypto');

function loadKey(base64Key) {
  if (!base64Key) throw new Error('MEDVAULT_ENC_KEY is not set');
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) throw new Error('MEDVAULT_ENC_KEY must decode to 32 bytes');
  return key;
}

function encrypt(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}

function decrypt(ciphertext, key, iv, tag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  // throws if the ciphertext or tag was changed
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function generateKey() {
  return crypto.randomBytes(32).toString('base64');
}

module.exports = { loadKey, encrypt, decrypt, generateKey };
