// Prints a fresh encryption key and JWT secret for the .env file.
const crypto = require('crypto');
console.log('MEDVAULT_ENC_KEY=' + crypto.randomBytes(32).toString('base64'));
console.log('JWT_SECRET=' + crypto.randomBytes(48).toString('base64'));
