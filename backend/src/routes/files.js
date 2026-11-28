'use strict';
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { getPool, withTransaction } = require('../db/mysql');
const { authenticate, requireRole } = require('../lib/auth');
const { HttpError, asyncHandler } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { encrypt, decrypt, loadKey } = require('../lib/crypto');
const { isVerifiedDoctor } = require('../lib/hospital');
const { FileMetadata } = require('../models');
const storage = require('../storage');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes } });
const CATEGORIES = ['BLOOD_TEST', 'XRAY', 'MRI', 'PRESCRIPTION', 'REPORT', 'OTHER'];
const MIME_BY_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png' };

// Upload: encrypt, store the ciphertext, record metadata in SQL and Mongo, write the audit log.
router.post('/', authenticate(), requireRole('PATIENT'), upload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'VALIDATION', 'Choose a file to upload');
  const ext = config.allowedMime[req.file.mimetype];
  if (!ext) throw new HttpError(400, 'VALIDATION', 'Only PDF, JPG and PNG files are allowed');
  const category = (req.body.category || 'OTHER').toUpperCase();
  if (!CATEGORIES.includes(category)) throw new HttpError(400, 'VALIDATION', 'Invalid category');

  let fileName = (req.body.file_name || req.file.originalname || 'file').trim().slice(0, 200);
  if (!fileName.toLowerCase().endsWith('.' + ext)) fileName += '.' + ext;

  let details = {};
  if (req.body.details) {
    try { details = JSON.parse(req.body.details); } catch (_) { throw new HttpError(400, 'VALIDATION', 'details must be JSON'); }
  }
  const tags = req.body.tags ? String(req.body.tags).split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20) : [];

  const key = loadKey(config.encryptionKey);
  const enc = encrypt(req.file.buffer, key);
  const stored = await storage.put(enc.ciphertext);

  let fileId = null;
  try {
    fileId = await withTransaction(async (conn) => {
      const [r] = await conn.query(
        `INSERT INTO medical_file (patient_id, file_name, category, ipfs_cid, pinata_file_id, encryption_iv, auth_tag)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [req.user.profile_id, fileName, category, stored.cid, stored.pinataFileId, enc.iv, enc.tag]
      );
      return r.insertId;
    });
    await FileMetadata.create({ file_id: fileId, patient_id: req.user.profile_id, category, details, tags });
  } catch (err) {
    // roll back the storage object so no orphan file remains
    await storage.remove(stored.cid, stored.pinataFileId).catch(() => {});
    if (fileId) await getPool().query('DELETE FROM medical_file WHERE file_id = ?', [fileId]).catch(() => {});
    throw err;
  }
  await audit({ user: req.user, action: 'UPLOAD_FILE', file_id: fileId, ip: req.ip });
  res.status(201).json({ file_id: fileId, file_name: fileName, category, uploaded: true });
}));

// Patient: list own files (with details from Mongo)
router.get('/', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const [rows] = await getPool().query(
    'SELECT file_id, file_name, category, uploaded_at FROM medical_file WHERE patient_id = ? ORDER BY uploaded_at DESC',
    [req.user.profile_id]
  );
  const meta = await FileMetadata.find({ file_id: { $in: rows.map((r) => r.file_id) } }).lean();
  const byId = Object.fromEntries(meta.map((m) => [m.file_id, m]));
  res.json({
    files: rows.map((r) => ({
      ...r,
      details: byId[r.file_id] ? byId[r.file_id].details : {},
      tags: byId[r.file_id] ? byId[r.file_id].tags : [],
    })),
  });
}));

// View / download (decrypted). Patient: own files. Doctor: only files the patient permitted.
router.get('/:id', authenticate(), asyncHandler(async (req, res) => {
  const fileId = Number(req.params.id);
  const [rows] = await getPool().query(
    'SELECT file_id, patient_id, file_name, ipfs_cid, pinata_file_id, encryption_iv, auth_tag FROM medical_file WHERE file_id = ?',
    [fileId]
  );
  const f = rows[0];
  if (!f) throw new HttpError(404, 'NOT_FOUND', 'File not found');

  let allowed = false;
  if (req.user.role === 'PATIENT') {
    allowed = f.patient_id === req.user.profile_id;
  } else if (req.user.role === 'DOCTOR') {
    if (await isVerifiedDoctor(req.user.profile_id)) {
      const [p] = await getPool().query(
        'SELECT 1 FROM v_doctor_accessible_files WHERE doctor_id = ? AND file_id = ? LIMIT 1',
        [req.user.profile_id, fileId]
      );
      allowed = p.length > 0;
    }
  }
  if (!allowed) {
    await audit({ user: req.user, action: 'DENIED_VIEW', file_id: fileId, ip: req.ip }).catch(() => {});
    throw new HttpError(403, 'FORBIDDEN', 'You do not have access to this file');
  }

  const cipher = await storage.get(f.ipfs_cid);
  let plain;
  try {
    plain = decrypt(cipher, loadKey(config.encryptionKey), f.encryption_iv, f.auth_tag);
  } catch (_) {
    throw new HttpError(500, 'INTEGRITY', 'The file failed its integrity check and was not shown');
  }
  await audit({ user: req.user, action: 'VIEW_FILE', file_id: fileId, ip: req.ip });

  const ext = f.file_name.split('.').pop().toLowerCase();
  res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${f.file_name.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(plain);
}));

// Patient: delete own file (permissions on it are removed by the database cascade)
router.delete('/:id', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const fileId = Number(req.params.id);
  const [rows] = await getPool().query('SELECT ipfs_cid, pinata_file_id FROM medical_file WHERE file_id = ? AND patient_id = ?', [fileId, req.user.profile_id]);
  if (!rows.length) throw new HttpError(404, 'NOT_FOUND', 'File not found');
  await getPool().query('DELETE FROM medical_file WHERE file_id = ?', [fileId]);
  await storage.remove(rows[0].ipfs_cid, rows[0].pinata_file_id).catch(() => {});
  await FileMetadata.deleteOne({ file_id: fileId });
  await audit({ user: req.user, action: 'DELETE_FILE', file_id: fileId, ip: req.ip });
  res.json({ message: 'File deleted' });
}));

module.exports = router;
