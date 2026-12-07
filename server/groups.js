/*
 * groups.js  --  group chat logic (owner: Member 4)
 *
 * What it does: REST routes to create and list groups, and getRecipients(),
 * which tells the router WHO should get a copy of each message.
 *
 * Exports: router         (Express Router: GET/POST /api/groups)
 *          getRecipients  (from, toType, to) -> {ok:true, owners:[...]} | {ok:false, error}
 *
 * Why groups never duplicate: every member gets exactly ONE inbox row, and the
 * UNIQUE(owner, sender, msg_id) rule in the database blocks a second copy.
 */
const express = require('express');
const db = require('./db');
const hub = require('./hub');
const { requireAuth } = require('./auth');

const router = express.Router();

// Sends an error in the shared {code, message} shape from A8.
function sendError(res, status, code, message) {
  return res.status(status).json({ code, message });
}

// POST /api/groups  body {name, members:[...]} -> 201 {group}
router.post('/api/groups', requireAuth, (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();

  if (name.length < 1 || name.length > 40) {
    return sendError(res, 400, 'bad_request', 'Group name must be 1-40 characters');
  }
  if (!Array.isArray(body.members) || !body.members.every(m => typeof m === 'string')) {
    return sendError(res, 400, 'bad_request', 'members must be a list of usernames');
  }

  // Lowercase, add the creator, remove duplicates (Set keeps each name once).
  const members = [...new Set(
    [...body.members.map(m => m.trim().toLowerCase()), req.username])];

  if (members.length < 3) {
    return sendError(res, 400, 'bad_request', 'A group needs at least 3 members (including you)');
  }
  for (const m of members) {
    if (!db.getUser(m)) {
      return sendError(res, 400, 'unknown_user', `User '${m}' does not exist`);
    }
  }

  const group = db.createGroup(name, req.username, members);
  hub.emit('group', group); // tells the protocol adapters to notify the members
  res.status(201).json({ group });
});

// GET /api/groups -> {groups: [...]}  (only groups I belong to)
router.get('/api/groups', requireAuth, (req, res) => {
  res.json({ groups: db.getGroupsForUser(req.username) });
});

// Decides whose inbox receives a message. `owners` always includes the sender
// (so their other devices see it) and has no duplicates.
function getRecipients(from, toType, to) {
  if (toType === 'user') {
    if (!db.getUser(to)) {
      return { ok: false, error: { code: 'unknown_user', message: `User '${to}' does not exist` } };
    }
    // Set removes the duplicate when someone messages themselves.
    return { ok: true, owners: [...new Set([from, to])] };
  }

  if (toType === 'group') {
    const g = db.getGroup(Number(to));
    if (!g) {
      return { ok: false, error: { code: 'unknown_group', message: `Group '${to}' does not exist` } };
    }
    // Membership is checked on EVERY send, so non-members cannot post.
    if (!g.members.includes(from)) {
      return { ok: false, error: { code: 'not_member', message: 'You are not a member of this group' } };
    }
    return { ok: true, owners: [...g.members] }; // includes the sender
  }

  return { ok: false, error: { code: 'bad_request', message: "toType must be 'user' or 'group'" } };
}

module.exports = { router, getRecipients };
