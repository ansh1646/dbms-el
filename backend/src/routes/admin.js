'use strict';
const express = require('express');
const { getPool, withTransaction } = require('../db/mysql');
const { authenticate, requireRole } = require('../lib/auth');
const { HttpError, asyncHandler } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { ownApprovedHospital } = require('../lib/hospital');

const router = express.Router();

// ---- System admin: hospital approvals ----
router.get('/hospitals', authenticate(), requireRole('SYSTEM_ADMIN'), asyncHandler(async (req, res) => {
  const status = req.query.status;
  const allowed = ['PENDING', 'APPROVED', 'REJECTED'];
  const [rows] = status && allowed.includes(status)
    ? await getPool().query('SELECT hospital_id, name, license_no, city, status FROM hospital WHERE status = ? ORDER BY hospital_id DESC', [status])
    : await getPool().query('SELECT hospital_id, name, license_no, city, status FROM hospital ORDER BY hospital_id DESC');
  res.json({ hospitals: rows });
}));

router.patch('/hospitals/:id', authenticate(), requireRole('SYSTEM_ADMIN'), asyncHandler(async (req, res) => {
  const status = req.body && req.body.status;
  if (!['APPROVED', 'REJECTED'].includes(status)) throw new HttpError(400, 'VALIDATION', 'status must be APPROVED or REJECTED');
  const [r] = await getPool().query('UPDATE hospital SET status = ? WHERE hospital_id = ?', [status, req.params.id]);
  if (!r.affectedRows) throw new HttpError(404, 'NOT_FOUND', 'Hospital not found');
  await audit({ user: req.user, action: status === 'APPROVED' ? 'APPROVE_HOSPITAL' : 'REJECT_HOSPITAL', ip: req.ip });
  res.json({ message: `Hospital ${status.toLowerCase()}` });
}));

// ---- Hospital admin: verify doctors of their own hospital ----
router.get('/doctors', authenticate(), requireRole('HOSPITAL_ADMIN'), asyncHandler(async (req, res) => {
  const hid = await ownApprovedHospital(req.user);
  const [rows] = await getPool().query(
    `SELECT d.doctor_id, d.full_name, d.specialization, d.license_no, d.is_verified
     FROM doctor d WHERE d.hospital_id = ? ORDER BY d.is_verified, d.full_name`, [hid]
  );
  res.json({ doctors: rows });
}));

router.patch('/doctors/:id/verify', authenticate(), requireRole('HOSPITAL_ADMIN'), asyncHandler(async (req, res) => {
  const hid = await ownApprovedHospital(req.user);
  const [r] = await getPool().query(
    'UPDATE doctor SET is_verified = TRUE WHERE doctor_id = ? AND hospital_id = ?', [req.params.id, hid]
  );
  if (!r.affectedRows) throw new HttpError(404, 'NOT_FOUND', 'Doctor not found in your hospital');
  await audit({ user: req.user, action: 'VERIFY_DOCTOR', ip: req.ip });
  res.json({ message: 'Doctor verified' });
}));

module.exports = router;
