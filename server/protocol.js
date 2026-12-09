/**
 * protocol.js — Message types, error codes and message checking.
 * Owner: Member 1 (Jannah)
 * Exports: TYPES, ERR, validateSend, makeError
 *
 * Every SendRequest from a phone (WebSocket or long-polling) is checked
 * here before the server saves it. Both protocols use the same rules.
 */

const { MAX_TEXT_CHARS } = require('./config');

// Every message "type" used by Protocol A (WebSocket frames).
const TYPES = {
  // phone -> server
  AUTH: 'auth', SEND: 'send', ACK: 'ack', SYNC: 'sync', PING: 'ping',
  // server -> phone
  AUTH_OK: 'auth_ok', AUTH_ERROR: 'auth_error', MSG: 'msg', SENT: 'sent',
  ERROR: 'error', PRESENCE: 'presence', GROUP: 'group', PONG: 'pong',
};

// Every error code the server can send back (same spelling everywhere).
const ERR = {
  BAD_JSON: 'bad_json',
  BAD_REQUEST: 'bad_request',
  UNKNOWN_TYPE: 'unknown_type',
  NOT_AUTHENTICATED: 'not_authenticated',
  UNKNOWN_USER: 'unknown_user',
  UNKNOWN_GROUP: 'unknown_group',
  NOT_MEMBER: 'not_member',
  TEXT_TOO_LONG: 'text_too_long',
  SERVER_ERROR: 'server_error',
};

// Builds an error object: { code, message } plus the message id if we have one.
function makeError(code, message, id) {
  const err = { code, message };
  if (id !== undefined) err.id = id;
  return err;
}

// Small helper: a failed check.
function fail(code, message, id) {
  return { ok: false, error: makeError(code, message, id) };
}

// Checks a SendRequest from a phone.
// Returns { ok: true, value: cleanMessage } or { ok: false, error }.
function validateSend(o) {
  if (!o || typeof o !== 'object') return fail(ERR.BAD_REQUEST, 'Message must be an object');

  const { id, to, toType, text } = o;

  // id: made by the sender's phone, used to detect duplicates
  if (typeof id !== 'string' || id.length < 1 || id.length > 64) {
    return fail(ERR.BAD_REQUEST, 'Missing or bad message id');
  }
  // toType: one-to-one chat or group chat
  if (toType !== 'user' && toType !== 'group') {
    return fail(ERR.BAD_REQUEST, 'toType must be "user" or "group"', id);
  }
  // to: a username, or a group id as text
  if (typeof to !== 'string' || to.length < 1 || to.length > 64) {
    return fail(ERR.BAD_REQUEST, 'Missing or bad recipient', id);
  }
  // text: must not be empty or only spaces
  if (typeof text !== 'string' || text.trim().length === 0) {
    return fail(ERR.BAD_REQUEST, 'Message text is empty', id);
  }
  if (text.length > MAX_TEXT_CHARS) {
    return fail(ERR.TEXT_TOO_LONG, `Message is longer than ${MAX_TEXT_CHARS} characters`, id);
  }

  // sentAt: the phone's clock; use the server time if missing
  const sentAt = Number.isFinite(o.sentAt) ? o.sentAt : Date.now();

  // Return a NEW object with only the allowed fields.
  // The text is kept exactly as typed (never trimmed or changed),
  // so Arabic, quotes, \n and \t arrive unchanged.
  return { ok: true, value: { id, to, toType, text, sentAt } };
}

module.exports = { TYPES, ERR, validateSend, makeError };