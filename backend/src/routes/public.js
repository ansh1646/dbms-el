'use strict';
// Lists that the forms need: approved hospitals (for doctor sign-up) and verified doctors (for granting access).
const express = require('express');
const { getPool } = require('../db/mysql');
const { authenticate, requireRole } = require('../lib/auth');
const { asyncHandler } = require('../lib/errors');

const router = express.Router();

router.get('/hospitals/approved', asyncHandler(async (req, res) => {
  const [rows] = await getPool().query(
    "SELECT hospital_id, name, city FROM hospital WHERE status = 'APPROVED' ORDER BY name"
  );
  res.json({ hospitals: rows });
}));

router.get('/doctors', authenticate(), requireRole('PATIENT'), asyncHandler(async (req, res) => {
  const [rows] = await getPool().query(
    `SELECT d.doctor_id, CONCAT('Dr. ', d.full_name) AS name, d.specialization, h.name AS hospital
     FROM doctor d
     JOIN hospital h ON h.hospital_id = d.hospital_id
     WHERE d.is_verified = TRUE AND h.status = 'APPROVED'
     ORDER BY d.full_name`
  );
  res.json({ doctors: rows });
}));

module.exports = router;
