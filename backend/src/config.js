'use strict';
require('dotenv').config();

const env = (k, d = undefined) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);

module.exports = {
  port: Number(env('PORT', 4000)),
  corsOrigin: env('CORS_ORIGIN', '*'),

  mysql: {
    host: env('MYSQL_HOST', '127.0.0.1'),
    port: Number(env('MYSQL_PORT', 3306)),
    socketPath: env('MYSQL_SOCKET'),            // optional, used instead of host/port when set
    user: env('MYSQL_USER', 'medvault'),
    password: env('MYSQL_PASSWORD', 'medvault'),
    database: env('MYSQL_DATABASE', 'medvault'),
  },
  mongoUri: env('MONGO_URI', 'mongodb://127.0.0.1:27017/medvault'),

  jwtSecret: env('JWT_SECRET', 'dev-only-change-me-to-a-long-random-string'),
  jwtExpiresIn: env('JWT_EXPIRES_IN', '1h'),

  // 32-byte key, base64 encoded. Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  encryptionKey: env('MEDVAULT_ENC_KEY'),

  storageMode: env('STORAGE_MODE', 'local'),     // 'local' or 'pinata'
  localStorageDir: env('LOCAL_STORAGE_DIR', './storage-data'),
  pinataJwt: env('PINATA_JWT'),
  pinataGateway: env('PINATA_GATEWAY'),          // e.g. yourname.mypinata.cloud
  pinataGatewayToken: env('PINATA_GATEWAY_TOKEN'),
  pinataUploadUrl: env('PINATA_UPLOAD_URL', 'https://uploads.pinata.cloud/v3/files'),
  pinataApiUrl: env('PINATA_API_URL', 'https://api.pinata.cloud/v3/files/private'),
  pinataGatewayScheme: env('PINATA_GATEWAY_SCHEME', 'https'),

  systemAdminEmail: env('SYSTEM_ADMIN_EMAIL', 'admin@medvault.local'),
  systemAdminPassword: env('SYSTEM_ADMIN_PASSWORD', 'ChangeMe123!'),

  maxUploadBytes: 10 * 1024 * 1024,
  allowedMime: { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' },
};
