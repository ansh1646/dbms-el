'use strict';
const { getPool } = require('../db/mysql');
const { HttpError } = require('./errors');

// Returns the hospital_id of a HOSPITAL_ADMIN, but only if that hospital is APPROVED.
async function ownApprovedHospital(user) {
  const [rows] = await getPool().query(
    'SELECT h.hospital_id, h.status FROM hospital h JOIN user u ON u.hospital_id = h.hospital_id WHERE u.user_id = ?',
    [user.user_id]
  );
  if (!rows.length || rows[0].status !== 'APPROVED') {
    throw new HttpError(403, 'HOSPITAL_NOT_APPROVED', 'Your hospital is not approved yet');
  }
  return rows[0].hospital_id;
}

// Returns true only for a doctor whose record is verified and whose hospital is approved.
async function isVerifiedDoctor(doctorId) {
  const [rows] = await getPool().query(
    `SELECT d.doctor_id FROM doctor d JOIN hospital h ON h.hospital_id = d.hospital_id
     WHERE d.doctor_id = ? AND d.is_verified = TRUE AND h.status = 'APPROVED'`, [doctorId]
  );
  return rows.length > 0;
}

module.exports = { ownApprovedHospital, isVerifiedDoctor };
