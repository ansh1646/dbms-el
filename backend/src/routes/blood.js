'use strict';
const express = require('express');
const { getPool } = require('../db/mysql');
const { authenticate, requireRole } = require('../lib/auth');
const { HttpError, asyncHandler } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { ownApprovedHospital } = require('../lib/hospital');

const router = express.Router();
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

// Simple per-IP limit for the public search: 30 requests per minute.
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const entry = hits.get(req.ip) || { start: now, count: 0 };
  if (now - entry.start > 60000) { entry.start = now; entry.count = 0; }
  entry.count += 1;
  hits.set(req.ip, entry);
  if (entry.count > 30) return next(new HttpError(429, 'RATE_LIMIT', 'Too many searches. Please wait a minute'));
  return next();
}

// Public emergency search (no login). Reads only the view of approved hospitals with stock.
router.get('/search', rateLimit, asyncHandler(async (req, res) => {
  const where = [];
  const params = [];
  if (req.query.group) {
    if (!BLOOD.includes(req.query.group)) throw new HttpError(400, 'VALIDATION', 'Invalid blood group');
    where.push('blood_group = ?'); params.push(req.query.group);
  }
  if (req.query.city) { where.push('city LIKE ?'); params.push(`%${String(req.query.city).slice(0, 80)}%`); }
  const sql = `SELECT hospital, city, blood_group, units_available, last_updated FROM v_emergency_blood_search
               ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY units_available DESC LIMIT 100`;
  const [rows] = await getPool().query(sql, params);
  res.json({ results: rows });
}));

// Hospital admin: own stock
router.get('/stock', authenticate(), requireRole('HOSPITAL_ADMIN'), asyncHandler(async (req, res) => {
  const hid = await ownApprovedHospital(req.user);
  const [rows] = await getPool().query(
    'SELECT blood_group, units_available, last_updated FROM blood_bank_stock WHERE hospital_id = ? ORDER BY blood_group', [hid]
  );
  res.json({ stock: rows });
}));

// Hospital admin: set units for one blood group (creates the row if missing)
router.put('/stock', authenticate(), requireRole('HOSPITAL_ADMIN'), asyncHandler(async (req, res) => {
  const hid = await ownApprovedHospital(req.user);
  const group = req.body && req.body.blood_group;
  const units = Number(req.body && req.body.units_available);
  if (!BLOOD.includes(group)) throw new HttpError(400, 'VALIDATION', 'Invalid blood group');
  if (!Number.isInteger(units) || units < 0) throw new HttpError(400, 'VALIDATION', 'Units must be a whole number, 0 or more');
  await getPool().query(
    `INSERT INTO blood_bank_stock (hospital_id, blood_group, units_available) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE units_available = VALUES(units_available)`,
    [hid, group, units]
  );
  await audit({ user: req.user, action: 'UPDATE_STOCK', ip: req.ip });
  res.json({ message: `${group} set to ${units} units` });
}));

module.exports = router;
