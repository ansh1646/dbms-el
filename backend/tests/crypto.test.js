'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { encrypt, decrypt, generateKey, loadKey } = require('../src/lib/crypto');

test('AES-256-GCM round trip returns the original bytes', () => {
  const key = loadKey(generateKey());
  const plain = Buffer.from('medical report: haemoglobin 13.5 g/dL');
  const { ciphertext, iv, tag } = encrypt(plain, key);
  assert.strictEqual(iv.length, 12);
  assert.strictEqual(tag.length, 16);
  assert.notDeepStrictEqual(ciphertext, plain);
  assert.deepStrictEqual(decrypt(ciphertext, key, iv, tag), plain);
});

test('a changed byte is detected (integrity check fails)', () => {
  const key = loadKey(generateKey());
  const { ciphertext, iv, tag } = encrypt(Buffer.from('original'), key);
  ciphertext[0] ^= 0x01;
  assert.throws(() => decrypt(ciphertext, key, iv, tag));
});

test('a wrong key cannot decrypt', () => {
  const { ciphertext, iv, tag } = encrypt(Buffer.from('secret'), loadKey(generateKey()));
  assert.throws(() => decrypt(ciphertext, loadKey(generateKey()), iv, tag));
});

test('the key must be 32 bytes', () => {
  assert.throws(() => loadKey(Buffer.from('short').toString('base64')));
  assert.throws(() => loadKey(undefined));
});

test('each encryption uses a fresh IV', () => {
  const key = loadKey(generateKey());
  const a = encrypt(Buffer.from('same'), key);
  const b = encrypt(Buffer.from('same'), key);
  assert.notDeepStrictEqual(a.iv, b.iv);
});

test('schema statement splitter handles DELIMITER blocks', () => {
  const { splitSql } = require('../src/db/schemaRunner');
  const sql = "-- comment\nCREATE TABLE a (x INT);\nDELIMITER //\nCREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW BEGIN SET NEW.x = 1; END//\nDELIMITER ;\nSELECT 1;";
  const parts = splitSql(sql);
  assert.strictEqual(parts.length, 3);
  assert.match(parts[1], /^CREATE TRIGGER/);
  assert.ok(parts[1].endsWith('END'));
});
