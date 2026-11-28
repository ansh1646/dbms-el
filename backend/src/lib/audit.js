'use strict';
const { AuditLog } = require('../models');

async function audit({ user, action, file_id = null, permission_id = null, ip = null }) {
  return AuditLog.create({
    user_id: user.user_id,
    role: user.role,
    action,
    file_id,
    permission_id,
    ip_address: ip,
    timestamp: new Date(),
  });
}

module.exports = { audit };
