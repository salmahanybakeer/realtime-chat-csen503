/**
 * wsHandler.js — Protocol A: WebSocket connections with the phones.
 * Owner: Member 1 (Jannah)
 * Exports: attach(httpServer)
 *
 * Every WebSocket frame is one JSON object with a "type" field.
 *   Phone -> server: auth, send, ack, sync, ping
 *   Server -> phone: auth_ok, auth_error, msg, sent, error, presence, group, pong
 * The real logic (checking, saving, routing) is in router.js;
 * this file only receives frames and pushes messages to phones.
 */

const { WebSocketServer } = require('ws');   // WebSocket library
const hub = require('./hub');
const router = require('./router');
const protocol = require('./protocol');
const config = require('./config');
const auth = require('./auth');               // Mostafa: checks login tokens
const metrics = require('./metrics');         // Mariam: metrics counters

const { TYPES, ERR, makeError } = protocol;

// Calls a metrics function only if Mariam's file provides it yet.
function count(fnName, ...args) {
  if (typeof metrics[fnName] === 'function') metrics[fnName](...args);
}

// Checks a login token with Mostafa's auth.js. Returns the username, or null.
function checkToken(token) {
  if (typeof auth.authenticate !== 'function') return null; // auth not ready yet
  return auth.authenticate(token);
}

let nextId = 1;              // a unique number for each connection
const byUser = new Map();    // username -> Set of that user's open connections

// Sends one JSON object to a phone (only if its connection is still open).
function sendJson(conn, obj) {
  if (conn.ws.readyState !== conn.ws.OPEN) return;
  const text = JSON.stringify(obj);           // JSON keeps every character exactly
  conn.ws.send(text);
  count('bytesOut', 'ws', Buffer.byteLength(text));
}

// Sends this phone every inbox message it hasn't received yet.
function push(conn) {
  const msgs = router.fetchAfter(conn.username, conn.pushedSeq);
  for (const m of msgs) {
    sendJson(conn, { type: TYPES.MSG, ...m });
    conn.sendTimes.set(m.seq, Date.now());    // to measure delivery time on ack
    conn.pushedSeq = m.seq;                   // remember the last one sent
  }
  if (msgs.length === config.SYNC_BATCH) push(conn);  // more waiting: send next batch
}

// Handles one frame (one JSON message) received from a phone.
function onFrame(conn, data) {
  // 1. Read the JSON. Bad JSON gets an error reply, never a crash.
  let f;
  try {
    f = JSON.parse(data.toString('utf8'));
  } catch {
    return sendJson(conn, { type: TYPES.ERROR, ...makeError(ERR.BAD_JSON, 'Message is not valid JSON') });
  }
  if (!f || typeof f !== 'object') {
    return sendJson(conn, { type: TYPES.ERROR, ...makeError(ERR.BAD_REQUEST, 'Message must be a JSON object') });
  }

  // 2. Not logged in yet: the only frame allowed is "auth".
  if (!conn.username) {
    if (f.type !== TYPES.AUTH) {
      return sendJson(conn, { type: TYPES.ERROR, ...makeError(ERR.NOT_AUTHENTICATED, 'Send auth first') });
    }
    const username = checkToken(f.token);
    if (!username) {
      sendJson(conn, { type: TYPES.AUTH_ERROR, ...makeError(ERR.NOT_AUTHENTICATED, 'Invalid or expired login') });
      conn.ws.close(4001, 'auth failed');
      return;
    }
    conn.username = username;
    conn.pushedSeq = Number(f.lastSeq) || 0;            // phone's last received message
    if (!byUser.has(username)) byUser.set(username, new Set());
    byUser.get(username).add(conn);
    router.sessionOpened(username, 'ws', conn.id);     // count it as online
    sendJson(conn, { type: TYPES.AUTH_OK, username, online: router.onlineUsers() });
    push(conn);                                         // send everything it missed
    return;
  }

  // 3. Logged in: handle each frame type.
  switch (f.type) {
    case TYPES.SEND: {                                  // phone sends a message
      const r = router.handleSend(conn.username, f);
      if (r.ok) sendJson(conn, { type: TYPES.SENT, ...r.sent });
      else sendJson(conn, { type: TYPES.ERROR, ...r.error });
      break;
    }
    case TYPES.ACK: {                                   // phone: "I have up to seq N"
      const upTo = Number(f.seq) || 0;
      for (const [seq, sentTime] of conn.sendTimes) {
        if (seq <= upTo) {
          count('deliveryLatency', 'ws', Date.now() - sentTime);
          conn.sendTimes.delete(seq);
        }
      }
      break;
    }
    case TYPES.SYNC: {                                  // phone: "send again after N"
      conn.pushedSeq = Number(f.lastSeq) || 0;
      push(conn);
      break;
    }
    case TYPES.PING: {                                  // phone checks the line is alive
      sendJson(conn, { type: TYPES.PONG, t: f.t });
      break;
    }
    default:
      sendJson(conn, { type: TYPES.ERROR, ...makeError(ERR.UNKNOWN_TYPE, `Unknown type: ${f.type}`) });
  }
}

// A connection closed (phone left, or the heartbeat found it dead).
function onClose(conn) {
  if (conn.closed) return;            // handle each close only once
  conn.closed = true;
  clearTimeout(conn.authTimer);
  if (!conn.username) return;         // never logged in: nothing to clean up
  const set = byUser.get(conn.username);
  if (set) {
    set.delete(conn);
    if (set.size === 0) byUser.delete(conn.username);
  }
  router.sessionClosed(conn.username, 'ws', conn.id);   // connection count goes down
}

// Starts the WebSocket server on the same HTTP server (same port 3000), path /ws.
function attach(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  // A phone opened a new WebSocket connection.
  wss.on('connection', (ws) => {
    const conn = {
      id: nextId++, ws, username: null, pushedSeq: 0,
      alive: true, sendTimes: new Map(), closed: false,
    };
    ws.conn = conn;

    // The phone must log in within 5 s, or it is disconnected.
    conn.authTimer = setTimeout(() => {
      if (!conn.username) ws.close(4001, 'auth timeout');
    }, config.AUTH_TIMEOUT_MS);

    ws.on('pong', () => { conn.alive = true; });        // heartbeat answer
    ws.on('message', (data) => {
      count('bytesIn', 'ws', data.length);
      conn.alive = true;
      try {
        onFrame(conn, data);
      } catch (err) {                                    // never crash on one frame
        console.error('[ws] frame failed:', err);
        sendJson(conn, { type: TYPES.ERROR, ...makeError(ERR.SERVER_ERROR, 'Server error') });
      }
    });
    ws.on('close', () => onClose(conn));
    ws.on('error', (err) => console.error('[ws] socket error:', err.message));
  });

  // Heartbeat: every 5 s ping every phone. A phone that didn't answer
  // the last ping is dead (e.g. airplane mode): terminate it.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const conn = ws.conn;
      if (!conn) continue;
      if (!conn.alive) { ws.terminate(); continue; }    // triggers 'close' -> onClose
      conn.alive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, config.HEARTBEAT_MS);
  wss.on('close', () => clearInterval(heartbeat));

  // Hub: a user has a new message -> push it to all their WebSocket connections.
  hub.on('inbox', (owner) => {
    for (const conn of byUser.get(owner) || []) push(conn);
  });

  // Hub: the online list changed -> tell every connected phone.
  hub.on('presence', (online) => {
    for (const set of byUser.values()) {
      for (const conn of set) sendJson(conn, { type: TYPES.PRESENCE, online });
    }
  });

  // Hub: a new group was created -> tell its members who are connected.
  hub.on('group', (group) => {
    for (const member of group.members || []) {
      for (const conn of byUser.get(member) || []) sendJson(conn, { type: TYPES.GROUP, group });
    }
  });
}

module.exports = { attach };