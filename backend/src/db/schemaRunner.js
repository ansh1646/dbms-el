'use strict';
// Applies database/schema.sql once. MySQL's mysql2 driver does not understand
// the DELIMITER command used for triggers, so the file is split here.
const fs = require('fs');
const path = require('path');
const { adminConnection, getPool } = require('./mysql');

const SCHEMA_FILE = path.join(__dirname, '..', '..', '..', 'database', 'schema.sql');

function splitSql(text) {
  const statements = [];
  let delimiter = ';';
  let buffer = '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!buffer && (trimmed === '' || trimmed.startsWith('--'))) continue;
    const m = /^DELIMITER\s+(\S+)\s*$/i.exec(trimmed);
    if (m) { delimiter = m[1]; continue; }
    buffer += line + '\n';
    const current = buffer.trimEnd();
    if (current.endsWith(delimiter)) {
      const stmt = current.slice(0, -delimiter.length).trim();
      if (stmt) statements.push(stmt);
      buffer = '';
    }
  }
  return statements;
}

async function initDatabase(log = console.log) {
  const dbName = require('../config').mysql.database;

  // 1. create the database if it does not exist
  const admin = await adminConnection();
  await admin.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.end();

  // 2. decide whether the schema is complete, partial, or missing
  const [objs] = await getPool().query(
    `SELECT table_name AS name, table_type AS kind FROM information_schema.tables WHERE table_schema = DATABASE()
     UNION ALL SELECT trigger_name, 'TRIGGER' FROM information_schema.triggers WHERE trigger_schema = DATABASE()
     UNION ALL SELECT event_name, 'EVENT' FROM information_schema.events WHERE event_schema = DATABASE()`
  );
  const names = new Set(objs.map((o) => o.name));
  const required = ['user', 'access_permission', 'permission_file', 'blood_bank_stock', 'v_doctor_accessible_files',
    'v_emergency_blood_search', 'trg_pf_same_patient', 'ev_expire_permissions'];
  const missing = required.filter((n) => !names.has(n));
  if (missing.length === 0) { log('[db] schema complete'); return; }
  if (names.size > 0 && missing.length < required.length) {
    throw new Error(`Partial schema found (missing: ${missing.join(', ')}). ` +
      'Drop the medvault database (DROP DATABASE medvault) and start again.');
  }

  // 3. run every statement (use a dedicated connection so session settings persist)
  const conn = await getPool().getConnection();
  try {
    const statements = splitSql(fs.readFileSync(SCHEMA_FILE, 'utf8'));
    for (const stmt of statements) {
      if (/^CREATE\s+DATABASE/i.test(stmt) || /^USE\s/i.test(stmt)) continue;
      await conn.query(stmt);
    }
    log(`[db] schema created (${statements.length} statements)`);
  } finally {
    conn.release();
  }

  // 4. the expiry job needs the event scheduler; try to switch it on
  try { await getPool().query('SET GLOBAL event_scheduler = ON'); } catch (_) { /* needs privilege; documented in README */ }
}

module.exports = { initDatabase, splitSql };
