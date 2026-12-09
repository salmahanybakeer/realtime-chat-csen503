/**
 * router.js — The core of the server: sending, fetching, and who is online.
 * Owner: Member 1 (Jannah)
 * Exports: handleSend, fetchAfter, sessionOpened, sessionClosed, onlineUsers
 *
 * Both protocols (wsHandler.js = WebSocket, longPoll.js = long-polling)
 * call these same functions, so both behave exactly the same way.
 */

const hub = require('./hub');
const protocol = require('./protocol');
const config = require('./config');
const db = require('./db');           // Mostafa: saves and reads messages
const groups = require('./groups');   // Mostafa: who receives a message
const metrics = require('./metrics'); // Mariam: counters for the metrics page

// Calls a metrics function only if Mariam's file provides it yet.
function count(fnName, ...args) {
  if (typeof metrics[fnName] === 'function') metrics[fnName](...args);
}

// Who is online: username -> Set of connection ids, e.g. "ws:7" or "lp:abc123".
// One user can be connected on several devices at once.
const sessions = new Map();

/**
 * Handles one SendRequest from a phone.
 * Returns { ok: true, sent: { id, seq, serverAt } } or { ok: false, error }.
 */
function handleSend(username, obj) {
  try {
    // 1. Check the message (protocol.js).
    const v = protocol.validateSend(obj);
    if (!v.ok) return v;
    const m = v.value;

    // 2. Find who should receive it (groups.js). Always includes the sender.
    const r = groups.getRecipients(username, m.toType, m.to);
    if (!r.ok) return { ok: false, error: { ...r.error, id: m.id } };

    // 3. Save one copy in every recipient's inbox (db.js), BEFORE replying "sent".
    //    If the same message id was already saved, db.js does not save it again
    //    and gives back the old seq: this is what prevents duplicates.
    const serverAt = Date.now();
    let mine = null;          // the sender's own copy
    const newOwners = [];     // inboxes that really got a new copy
    for (const owner of r.owners) {
      const res = db.insertInbox(owner, {
        id: m.id, from: username, to: m.to, toType: m.toType,
        text: m.text, sentAt: m.sentAt, serverAt,
      });
      if (owner === username) mine = res;
      if (res.inserted) newOwners.push(owner);
    }

    // 4. Count it for the metrics page (only if it was really new).
    if (newOwners.length > 0) count('messageRouted');

    // 5. Announce on the hub: wsHandler.js / longPoll.js deliver it.
    for (const owner of newOwners) hub.emit('inbox', owner);

    // 6. Tell the sender it is saved, with the seq of their own copy.
    return { ok: true, sent: { id: m.id, seq: mine.seq, serverAt: mine.serverAt } };
  } catch (err) {
    // Never crash the server because of one message.
    console.error('[router] handleSend failed:', err);
    return {
      ok: false,
      error: protocol.makeError(protocol.ERR.SERVER_ERROR, 'Server error, please try again', obj && obj.id),
    };
  }
}

/**
 * Returns the messages in a user's inbox with seq greater than afterSeq.
 * Used when a phone connects or reconnects: "send me everything after #40".
 */
function fetchAfter(username, afterSeq) {
  try {
    return db.getInboxAfter(username, Number(afterSeq) || 0, config.SYNC_BATCH);
  } catch (err) {
    console.error('[router] fetchAfter failed:', err);
    return [];
  }
}

/**
 * A phone connected. protocol is 'ws' or 'lp'; sessionId is unique per connection.
 */
function sessionOpened(username, proto, sessionId) {
  const key = proto + ':' + sessionId;
  let set = sessions.get(username);
  const wasOnline = Boolean(set && set.size > 0);
  if (!set) { set = new Set(); sessions.set(username, set); }
  if (set.has(key)) return;              // already counted, don't count twice
  set.add(key);
  count('connectionOpened', proto);
  if (!wasOnline) hub.emit('presence', onlineUsers());   // user just came online
}

/**
 * A phone disconnected (closed, or detected as dead by the heartbeat).
 */
function sessionClosed(username, proto, sessionId) {
  const key = proto + ':' + sessionId;
  const set = sessions.get(username);
  if (!set || !set.has(key)) return;     // unknown or already closed: do nothing
  set.delete(key);
  count('connectionClosed', proto);
  if (set.size === 0) {                  // no devices left: user went offline
    sessions.delete(username);
    hub.emit('presence', onlineUsers());
  }
}

/** Returns the usernames that are online now, sorted A to Z. */
function onlineUsers() {
  return [...sessions.keys()].sort();
}

module.exports = { handleSend, fetchAfter, sessionOpened, sessionClosed, onlineUsers };