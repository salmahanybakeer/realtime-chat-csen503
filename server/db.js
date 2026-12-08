/*
 * db.js  --  SQLite storage layer (owner: Member 4)
 *
 * What it does: opens data/chat.db (Node's built-in node:sqlite), creates the
 * tables from the team contract (A7), and wraps every query in a small function.
 * Every message in the whole app is stored through insertInbox().
 *
 * Exports: createUser, getUser, listUsers, createSession, getSessionUser,
 *          createGroup, getGroup, getGroupsForUser, insertInbox, getInboxAfter
 *
 * Safety rule: ALWAYS use ? placeholders, never build SQL with + or `${}`.
 * That stops SQL injection and lets any text (quotes, Arabic, \n ...) be stored.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite'); // built into Node 24+
const { DB_FILE } = require('./config');

// Make sure the data/ folder exists, then open (or create) the database file.
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);

// WAL mode: safe against crashes and fast for many small writes.
db.exec('PRAGMA journal_mode = WAL;');

// Tables and index: exactly as in A7 (do not rename anything).
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  username   TEXT PRIMARY KEY,
  pass_hash  TEXT NOT NULL,
  salt       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  PRIMARY KEY (group_id, username)
);
CREATE TABLE IF NOT EXISTS inbox (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  owner     TEXT NOT NULL,
  msg_id    TEXT NOT NULL,
  sender    TEXT NOT NULL,
  recipient TEXT NOT NULL,
  to_type   TEXT NOT NULL,
  text      TEXT NOT NULL,
  sent_at   INTEGER NOT NULL,
  server_at INTEGER NOT NULL,
  UNIQUE (owner, sender, msg_id)
);
CREATE INDEX IF NOT EXISTS inbox_owner_seq ON inbox (owner, seq);
`);

// ---- Prepared statements: compiled once, reused on every call ----
const stmtInsertUser = db.prepare(
  'INSERT OR IGNORE INTO users (username, pass_hash, salt, created_at) VALUES (?,?,?,?)');
const stmtGetUser = db.prepare(
  'SELECT username, pass_hash, salt FROM users WHERE username = ?');
const stmtListUsers = db.prepare('SELECT username FROM users ORDER BY username');

const stmtInsertSession = db.prepare(
  'INSERT INTO sessions (token, username, created_at) VALUES (?,?,?)');
const stmtGetSession = db.prepare('SELECT username FROM sessions WHERE token = ?');

const stmtInsertGroup = db.prepare(
  'INSERT INTO chat_groups (name, created_by, created_at) VALUES (?,?,?)');
const stmtInsertMember = db.prepare(
  'INSERT OR IGNORE INTO group_members (group_id, username) VALUES (?,?)');
const stmtGetGroupRow = db.prepare('SELECT id, name FROM chat_groups WHERE id = ?');
const stmtGroupMembers = db.prepare(
  'SELECT username FROM group_members WHERE group_id = ? ORDER BY username');
const stmtGroupIdsForUser = db.prepare(
  'SELECT group_id FROM group_members WHERE username = ? ORDER BY group_id');

const stmtInsertInbox = db.prepare(
  'INSERT OR IGNORE INTO inbox (owner, msg_id, sender, recipient, to_type, text, sent_at, server_at) ' +
  'VALUES (?,?,?,?,?,?,?,?)');
const stmtFindInbox = db.prepare(
  'SELECT seq, server_at FROM inbox WHERE owner = ? AND sender = ? AND msg_id = ?');
const stmtInboxAfter = db.prepare(
  'SELECT * FROM inbox WHERE owner = ? AND seq > ? ORDER BY seq LIMIT ?');

// ---- Users ----

// Adds a user. Returns true if created, false if the username already exists.
function createUser(username, passHash, salt) {
  const r = stmtInsertUser.run(username, passHash, salt, Date.now());
  return r.changes === 1;
}

// Returns {username, passHash, salt} or null if there is no such user.
function getUser(username) {
  const row = stmtGetUser.get(username);
  if (!row) return null;
  return { username: row.username, passHash: row.pass_hash, salt: row.salt };
}

// Returns all usernames, sorted A-Z.
function listUsers() {
  return stmtListUsers.all().map(r => r.username);
}

// ---- Sessions (login tokens) ----

// Stores a login token for a user.
function createSession(token, username) {
  stmtInsertSession.run(token, username, Date.now());
}

// Returns the username that owns this token, or null if the token is unknown.
function getSessionUser(token) {
  const row = stmtGetSession.get(token);
  return row ? row.username : null;
}

// ---- Groups ----

// Creates a group and its member rows in ONE transaction (all or nothing).
// Returns {id, name, members} with members sorted.
function createGroup(name, createdBy, members) {
  const sorted = [...new Set(members)].sort();
  db.exec('BEGIN');
  try {
    const r = stmtInsertGroup.run(name, createdBy, Date.now());
    const id = Number(r.lastInsertRowid); // may be BigInt, so convert
    for (const m of sorted) stmtInsertMember.run(id, m);
    db.exec('COMMIT');
    return { id, name, members: sorted };
  } catch (e) {
    db.exec('ROLLBACK'); // undo the half-created group
    throw e;
  }
}

// Returns {id, name, members} for one group, or null if it does not exist.
function getGroup(id) {
  const row = stmtGetGroupRow.get(Number(id));
  if (!row) return null;
  const members = stmtGroupMembers.all(row.id).map(r => r.username);
  return { id: Number(row.id), name: row.name, members };
}

// Returns every group this user belongs to (each with its full members list).
function getGroupsForUser(username) {
  return stmtGroupIdsForUser.all(username).map(r => getGroup(r.group_id));
}

// ---- Inbox (every message copy lives here) ----

// Saves one inbox copy for `owner`. m = {id, from, to, toType, text, sentAt, serverAt}.
// Returns {inserted, seq, serverAt}. If this (owner, sender, id) already exists,
// nothing is saved and the ORIGINAL seq/serverAt come back (safe to resend).
function insertInbox(owner, m) {
  const r = stmtInsertInbox.run(
    owner, m.id, m.from, m.to, m.toType, m.text, m.sentAt, m.serverAt);
  if (r.changes === 1) {
    return { inserted: true, seq: Number(r.lastInsertRowid), serverAt: m.serverAt };
  }
  const old = stmtFindInbox.get(owner, m.from, m.id);
  // INSERT OR IGNORE also skips rows that break NOT NULL; fail loudly in that case.
  if (!old) throw new Error('insertInbox: row rejected but no duplicate found (bad data?)');
  return { inserted: false, seq: Number(old.seq), serverAt: Number(old.server_at) };
}

// Returns up to `limit` messages for `owner` with seq > afterSeq, ordered by seq,
// in the Message shape from A8.
function getInboxAfter(owner, afterSeq, limit) {
  return stmtInboxAfter.all(owner, Number(afterSeq), Number(limit)).map(r => ({
    seq: Number(r.seq),
    id: r.msg_id,
    from: r.sender,
    to: r.recipient,
    toType: r.to_type,
    text: r.text,
    sentAt: Number(r.sent_at),
    serverAt: Number(r.server_at),
  }));
}

module.exports = {
  createUser, getUser, listUsers,
  createSession, getSessionUser,
  createGroup, getGroup, getGroupsForUser,
  insertInbox, getInboxAfter,
};
