'use strict';
const mysql = require('mysql2/promise');
const config = require('../config');

function connectionOptions(withDatabase) {
  const c = config.mysql;
  const base = {
    user: c.user,
    password: c.password,
    waitForConnections: true,
    connectionLimit: 10,
    decimalNumbers: true,
    timezone: 'Z',
  };
  if (c.socketPath) base.socketPath = c.socketPath; else { base.host = c.host; base.port = c.port; }
  if (withDatabase) base.database = c.database;
  return base;
}

let pool = null;
function getPool() {
  if (!pool) pool = mysql.createPool(connectionOptions(true));
  return pool;
}

async function closePool() {
  if (pool) { await pool.end(); pool = null; }
}

// Used once at start-up to create the database itself.
async function adminConnection() {
  return mysql.createConnection(connectionOptions(false));
}

// Helper: run a transaction; callback receives a connection.
async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = { getPool, closePool, adminConnection, withTransaction, connectionOptions };
