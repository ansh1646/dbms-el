'use strict';
const express = require('express');
const { authenticate } = require('../lib/auth');
const { asyncHandler } = require('../lib/errors');
const { AuditLog } = require('../models');

const router = express.Router();

// Everyone sees their own activity. A system admin can ask for everyone's with ?all=1.
router.get('/', authenticate(), asyncHandler(async (req, res) => {
  const filter = req.user.role === 'SYSTEM_ADMIN' && req.query.all === '1' ? {} : { user_id: req.user.user_id };
  const entries = await AuditLog.find(filter).sort({ timestamp: -1 }).limit(200).lean();
  res.json({ entries: entries.map(({ _id, ...e }) => e) });
}));

module.exports = router;
