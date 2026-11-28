'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('./errors');

function signToken(payload) {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

// Reads "Authorization: Bearer <token>" and sets req.user; optional when `required` is false.
function authenticate(required = true) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) {
      if (!required) return next();
      return next(new HttpError(401, 'UNAUTHORIZED', 'Please log in first'));
    }
    try {
      req.user = jwt.verify(token, config.jwtSecret);
      return next();
    } catch (_) {
      return next(new HttpError(401, 'TOKEN_INVALID', 'Your session has expired. Please log in again'));
    }
  };
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new HttpError(401, 'UNAUTHORIZED', 'Please log in first'));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, 'FORBIDDEN', 'Your account type cannot do this'));
    }
    return next();
  };
}

module.exports = { signToken, authenticate, requireRole };
