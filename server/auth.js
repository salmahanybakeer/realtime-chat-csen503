/*
 * auth.js  --  registration, login and token checking (owner: Member 4)
 *
 * What it does: REST routes /api/register, /api/login, /api/me, /api/users,
 * plus helpers that other modules use to find out WHO is making a request.
 *
 * Exports: router        (Express Router with the 4 routes above)
 *          authenticate  (token) -> username | null
 *          requireAuth   (Express middleware: sets req.username or answers 401)
 *
 * Passwords are never stored. We store a scrypt hash made with a random salt.
 */
const express = require('express');
const crypto = require('crypto');
const db = require('./db');

const router = express.Router();

// Username rule from A9: lowercase letters, digits, underscore, 3-20 chars.
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

// Hashes a password with scrypt and a salt (hex string). Returns a 128-char hex string.
function hashPassword(password, saltHex) {
  return crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

// Sends an error in the shared {code, message} shape from A8.
function sendError(res, status, code, message) {
  return res.status(status).json({ code, message });
}

// POST /api/register  body {username, password} -> 201 {ok:true}
router.post('/api/register', (req, res) => {
  const body = req.body || {};
  const username = String(body.username || '').trim().toLowerCase();
  const password = body.password;

  if (!USERNAME_RE.test(username)) {
    return sendError(res, 400, 'bad_request',
      'Username must be 3-20 characters: a-z, 0-9 or _');
  }
  if (typeof password !== 'string' || password.length < 4 || password.length > 100) {
    return sendError(res, 400, 'bad_request', 'Password must be 4-100 characters');
  }

  // A new random salt per user, so equal passwords give different hashes.
  const salt = crypto.randomBytes(16).toString('hex');
  const created = db.createUser(username, hashPassword(password, salt), salt);
  if (!created) return sendError(res, 409, 'username_taken', 'Username is already taken');

  res.status(201).json({ ok: true });
});

// POST /api/login  body {username, password} -> 200 {token, username}
router.post('/api/login', (req, res) => {
  const body = req.body || {};
  const username = String(body.username || '').trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';

  const user = db.getUser(username);

  // If the user does not exist we still compute a hash, so a wrong username
  // takes as long as a wrong password (nobody can probe which usernames exist).
  const salt = user ? user.salt : crypto.randomBytes(16).toString('hex');
  const attempt = Buffer.from(hashPassword(password, salt), 'hex');
  const stored = Buffer.from(user ? user.passHash : '00'.repeat(64), 'hex');

  // timingSafeEqual compares in constant time (needs equal-length buffers: both 64 bytes).
  const ok = user && crypto.timingSafeEqual(attempt, stored);
  if (!ok) return sendError(res, 401, 'bad_credentials', 'Wrong username or password');

  const token = crypto.randomBytes(24).toString('hex'); // 48 hex chars (A7)
  db.createSession(token, username);
  res.json({ token, username });
});

// Returns the username for a token, or null if the token is missing/unknown.
function authenticate(token) {
  return typeof token === 'string' ? db.getSessionUser(token) : null;
}

// Express middleware: reads "Authorization: Bearer <token>", sets req.username,
// or answers 401 not_authenticated.
function requireAuth(req, res, next) {
  const header = req.get('Authorization') || '';
  if (header.startsWith('Bearer ')) {
    const username = authenticate(header.slice(7).trim());
    if (username) {
      req.username = username;
      return next();
    }
  }
  return sendError(res, 401, 'not_authenticated', 'Please log in');
}

// GET /api/me -> {username}
router.get('/api/me', requireAuth, (req, res) => {
  res.json({ username: req.username });
});

// GET /api/users -> {users: [...]} sorted A-Z
router.get('/api/users', requireAuth, (req, res) => {
  res.json({ users: db.listUsers() });
});

module.exports = { router, authenticate, requireAuth };
