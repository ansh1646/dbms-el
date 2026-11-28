'use strict';
const express = require('express');
const { getPool, withTransaction } = require('../db/mysql');
const { authenticate, requireRole } = require('../lib/auth');
const { HttpError, asyncHandler } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { isVerifiedDoctor } = require('../lib/hospital');

const router = express.Router();

// Patient grants a verified doctor access to all files (no file_ids) or to selected files.
router.post('/', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const b = req.body || {};
  const doctorId = Number(b.doctor_id);
  if (!Number.isInteger(doctorId)) throw new HttpError(400, 'VALIDATION', 'Choose a doctor');
  if (!(await isVerifiedDoctor(doctorId))) throw new HttpError(400, 'RULE', 'This doctor is not verified yet');

  const fileIds = Array.isArray(b.file_ids) ? b.file_ids.map(Number) : [];
  if (fileIds.some((n) => !Number.isInteger(n))) throw new HttpError(400, 'VALIDATION', 'Invalid file selection');
  if (fileIds.length) {
    const [owned] = await getPool().query(
      'SELECT file_id FROM medical_file WHERE patient_id = ? AND file_id IN (?)', [req.user.profile_id, fileIds]
    );
    if (owned.length !== new Set(fileIds).size) throw new HttpError(400, 'RULE', 'One or more files are not yours');
  }

  let expiresAt = null;
  if (b.expires_at) {
    expiresAt = new Date(b.expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) {
      throw new HttpError(400, 'VALIDATION', 'Expiry must be a future date');
    }
  }

  let permissionId;
  try {
    permissionId = await withTransaction(async (conn) => {
      const [r] = await conn.query(
        'INSERT INTO access_permission (patient_id, doctor_id, expires_at, status) VALUES (?, ?, ?, ?)',
        [req.user.profile_id, doctorId, expiresAt, 'ACTIVE']
      );
      for (const fid of new Set(fileIds)) {
        // the database trigger also checks that the file belongs to this patient
        await conn.query('INSERT INTO permission_file (permission_id, file_id) VALUES (?, ?)', [r.insertId, fid]);
      }
      return r.insertId;
    });
  } catch (err) {
    if (err.sqlState === '45000') throw new HttpError(400, 'RULE', err.sqlMessage);
    throw err;
  }
  await audit({ user: req.user, action: 'GRANT_ACCESS', permission_id: permissionId, ip: req.ip });
  res.status(201).json({ permission_id: permissionId, scope: fileIds.length ? 'selected files' : 'all files' });
}));

// Patient: list own permissions. Status shows EXPIRED once the end date has passed.
router.get('/', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const [rows] = await getPool().query(
    `SELECT ap.permission_id, ap.doctor_id, CONCAT('Dr. ', d.full_name) AS doctor, d.specialization,
            ap.granted_at, ap.expires_at,
            CASE WHEN ap.status = 'ACTIVE' AND ap.expires_at IS NOT NULL AND ap.expires_at <= NOW()
                 THEN 'EXPIRED' ELSE ap.status END AS status,
            (SELECT GROUP_CONCAT(pf.file_id) FROM permission_file pf WHERE pf.permission_id = ap.permission_id) AS file_ids
     FROM access_permission ap
     JOIN doctor d ON d.doctor_id = ap.doctor_id
     WHERE ap.patient_id = ?
     ORDER BY ap.permission_id DESC`, [req.user.profile_id]
  );
  res.json({
    permissions: rows.map((r) => ({
      ...r,
      scope: r.file_ids ? 'selected files' : 'all files',
      file_ids: r.file_ids ? r.file_ids.split(',').map(Number) : [],
    })),
  });
}));

router.patch('/:id/revoke', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const [r] = await getPool().query(
    "UPDATE access_permission SET status = 'REVOKED' WHERE permission_id = ? AND patient_id = ? AND status = 'ACTIVE'",
    [req.params.id, req.user.profile_id]
  );
  if (!r.affectedRows) throw new HttpError(404, 'NOT_FOUND', 'No active permission with that id');
  await audit({ user: req.user, action: 'REVOKE_ACCESS', permission_id: Number(req.params.id), ip: req.ip });
  res.json({ message: 'Access revoked' });
}));

// Doctor: files a patient has shared (uses the database view that applies the access rules)
router.get('/shared-with-me', authenticate(), requireRole('DOCTOR'), asyncHandler(async (req, res) => {
  if (!(await isVerifiedDoctor(req.user.profile_id))) throw new HttpError(403, 'NOT_VERIFIED', 'Your account is not verified yet');
  const [rows] = await getPool().query(
    `SELECT DISTINCT v.file_id, v.file_name, v.category, v.patient_id, p.name AS patient
     FROM v_doctor_accessible_files v
     JOIN patient p ON p.patient_id = v.patient_id
     WHERE v.doctor_id = ?
     ORDER BY v.file_id DESC`, [req.user.profile_id]
  );
  res.json({ files: rows });
}));

module.exports = router;
