'use strict';
// Blocks an email address for 15 minutes after 5 failed logins in 15 minutes.
// In memory: resets when the server restarts (fine for a single-server project).
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const attempts = new Map();

function key(email) { return String(email || '').trim().toLowerCase(); }

function isBlocked(email) {
  const e = attempts.get(key(email));
  if (!e) return false;
  if (e.blockedUntil && e.blockedUntil > Date.now()) return true;
  if (e.blockedUntil && e.blockedUntil <= Date.now()) attempts.delete(key(email));
  return false;
}

function recordFailure(email) {
  const k = key(email);
  const now = Date.now();
  const e = attempts.get(k) || { first: now, count: 0, blockedUntil: 0 };
  if (now - e.first > WINDOW_MS) { e.first = now; e.count = 0; }
  e.count += 1;
  if (e.count >= MAX_FAILURES) e.blockedUntil = now + WINDOW_MS;
  attempts.set(k, e);
}

function clear(email) { attempts.delete(key(email)); }

module.exports = { isBlocked, recordFailure, clear, MAX_FAILURES };
