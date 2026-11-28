'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { getPool, withTransaction } = require('../db/mysql');
const { signToken, authenticate } = require('../lib/auth');
const { HttpError, asyncHandler } = require('../lib/errors');
const { audit } = require('../lib/audit');
const limiter = require('../lib/loginLimiter');

const router = express.Router();
const GENDERS = ['MALE', 'FEMALE', 'OTHER'];
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

function need(body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || String(body[f]).trim() === '') {
      throw new HttpError(400, 'VALIDATION', `"${f}" is required`);
    }
  }
}
function checkEmailPassword(body) {
  need(body, ['email', 'password']);
  if (!/^\S+@\S+\.\S+$/.test(body.email)) throw new HttpError(400, 'VALIDATION', 'Enter a valid email');
  if (String(body.password).length < 8) throw new HttpError(400, 'VALIDATION', 'Password must be at least 8 characters');
}
async function insertUser(conn, email, password, role, hospitalId = null) {
  const hash = await bcrypt.hash(password, 12);
  const [r] = await conn.query(
    'INSERT INTO user (email, password_hash, role, hospital_id) VALUES (?, ?, ?, ?)',
    [email.trim().toLowerCase(), hash, role, hospitalId]
  );
  return r.insertId;
}
function duplicateError(err) {
  if (err && err.code === 'ER_DUP_ENTRY') return new HttpError(409, 'DUPLICATE', 'This email or licence number is already registered');
  if (err && err.sqlState === '45000') return new HttpError(400, 'RULE', err.sqlMessage);
  return err;
}

// Patient self-registration
router.post('/register/patient', asyncHandler(async (req, res) => {
  const b = req.body || {};
  checkEmailPassword(b);
  need(b, ['name', 'dob', 'gender']);
  if (!GENDERS.includes(b.gender)) throw new HttpError(400, 'VALIDATION', 'Invalid gender');
  if (b.blood_group && !BLOOD.includes(b.blood_group)) throw new HttpError(400, 'VALIDATION', 'Invalid blood group');
  try {
    const user = await withTransaction(async (conn) => {
      const userId = await insertUser(conn, b.email, b.password, 'PATIENT');
      await conn.query(
        'INSERT INTO patient (user_id, name, dob, gender, blood_group, address) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, b.name.trim(), b.dob, b.gender, b.blood_group || null, b.address || null]
      );
      return { user_id: userId };
    });
    res.status(201).json({ message: 'Patient account created. You can log in now.', ...user });
  } catch (err) { throw duplicateError(err); }
}));

// Doctor self-registration (waits for the hospital admin to verify)
router.post('/register/doctor', asyncHandler(async (req, res) => {
  const b = req.body || {};
  checkEmailPassword(b);
  need(b, ['full_name', 'hospital_id', 'specialization', 'license_no']);
  const [h] = await getPool().query("SELECT status FROM hospital WHERE hospital_id = ?", [b.hospital_id]);
  if (!h.length || h[0].status !== 'APPROVED') throw new HttpError(400, 'RULE', 'Choose an approved hospital');
  try {
    await withTransaction(async (conn) => {
      const userId = await insertUser(conn, b.email, b.password, 'DOCTOR');
      await conn.query(
        'INSERT INTO doctor (user_id, full_name, hospital_id, specialization, license_no, is_verified) VALUES (?, ?, ?, ?, ?, FALSE)',
        [userId, b.full_name.trim(), b.hospital_id, b.specialization.trim(), b.license_no.trim()]
      );
    });
    res.status(201).json({ message: 'Doctor account created. Your hospital admin must verify you before you can receive files.' });
  } catch (err) { throw duplicateError(err); }
}));

// Hospital registration: creates the hospital (PENDING) and its first admin
router.post('/register/hospital', asyncHandler(async (req, res) => {
  const b = req.body || {};
  checkEmailPassword(b);
  need(b, ['hospital_name', 'license_no', 'city']);
  try {
    await withTransaction(async (conn) => {
      const [h] = await conn.query(
        "INSERT INTO hospital (name, license_no, city, status) VALUES (?, ?, ?, 'PENDING')",
        [b.hospital_name.trim(), b.license_no.trim(), b.city.trim()]
      );
      await insertUser(conn, b.email, b.password, 'HOSPITAL_ADMIN', h.insertId);
    });
    res.status(201).json({ message: 'Hospital registered. A system admin must approve it before doctors can join.' });
  } catch (err) { throw duplicateError(err); }
}));

router.post('/login', asyncHandler(async (req, res) => {
  const b = req.body || {};
  need(b, ['email', 'password']);
  if (limiter.isBlocked(b.email)) {
    throw new HttpError(429, 'LOGIN_BLOCKED', 'Too many failed attempts. Try again in 15 minutes');
  }
  const [rows] = await getPool().query(
    'SELECT user_id, email, password_hash, role, is_active, hospital_id FROM user WHERE email = ?',
    [b.email.trim().toLowerCase()]
  );
  const u = rows[0];
  const ok = u && (await bcrypt.compare(b.password, u.password_hash));
  if (!ok) {
    limiter.recordFailure(b.email);
    throw new HttpError(401, 'BAD_LOGIN', 'Wrong email or password');
  }
  limiter.clear(b.email);
  if (!u.is_active) throw new HttpError(403, 'DISABLED', 'This account is disabled');

  let profileId = null;
  let verified = null;
  let name = u.email;
  if (u.role === 'PATIENT') {
    const [p] = await getPool().query('SELECT patient_id, name FROM patient WHERE user_id = ?', [u.user_id]);
    profileId = p[0] ? p[0].patient_id : null; name = p[0] ? p[0].name : name;
  } else if (u.role === 'DOCTOR') {
    const [d] = await getPool().query('SELECT doctor_id, full_name, is_verified FROM doctor WHERE user_id = ?', [u.user_id]);
    profileId = d[0] ? d[0].doctor_id : null; name = d[0] ? 'Dr. ' + d[0].full_name : name; verified = d[0] ? !!d[0].is_verified : false;
  }
  const user = { user_id: u.user_id, role: u.role, profile_id: profileId, hospital_id: u.hospital_id, verified };
  const token = signToken(user);
  await audit({ user, action: 'LOGIN', ip: req.ip }).catch(() => {});
  res.json({ token, user: { ...user, email: u.email, name } });
}));

router.get('/me', authenticate(), asyncHandler(async (req, res) => {
  res.json({ user: req.user });
}));

module.exports = router;
