'use strict';
const config = require('./config');
const bcrypt = require('bcryptjs');
const app = require('./app');
const { initDatabase } = require('./db/schemaRunner');
const { getPool, closePool } = require('./db/mysql');
const { connectMongo } = require('./db/mongo');
const { loadKey } = require('./lib/crypto');

async function ensureSystemAdmin() {
  const [rows] = await getPool().query("SELECT user_id FROM user WHERE role = 'SYSTEM_ADMIN' LIMIT 1");
  if (rows.length) return;
  const hash = await bcrypt.hash(config.systemAdminPassword, 12);
  await getPool().query("INSERT INTO user (email, password_hash, role) VALUES (?, ?, 'SYSTEM_ADMIN')",
    [config.systemAdminEmail.toLowerCase(), hash]);
  console.log(`[setup] system admin created: ${config.systemAdminEmail}`);
}

async function start() {
  loadKey(config.encryptionKey); // fails fast if the key is missing or wrong
  await initDatabase();
  await ensureSystemAdmin();
  await connectMongo();
  console.log('[db] MongoDB connected');
  const server = app.listen(config.port, () => console.log(`MedVault running on http://localhost:${config.port}`));
  const stop = async () => { server.close(); await closePool(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  start().catch((err) => {
    console.error('Start-up failed:', err.message);
    if (/SUPER privilege|log_bin_trust_function_creators/i.test(err.message)) {
      console.error('Hint: start MySQL with --log-bin-trust-function-creators=1 (already set in docker-compose.yml).');
    }
    process.exit(1);
  });
}

module.exports = { start };
