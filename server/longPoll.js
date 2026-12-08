/**
 * longPoll.js - owned by Member 2 (Mariam)
 * Protocol B: HTTP long-polling. Three routes: POST /api/lp/send, GET /api/lp/poll, GET /api/lp/ping.
 * It is a thin adapter: all real logic (validation, saving, routing) is in router.js.
 * Exports: { router } (an Express Router that index.js plugs into the server).
 */

const express = require('express');
const hub = require('./hub');                              // shared event bus
const core = require('./router');                          // protocol-independent core (Member 1)
const auth = require('./auth');                            // requireAuth middleware (Member 4)
const metrics = require('./metrics');                      // our counters
const { LP_HOLD_MS, LP_GRACE_MS } = require('./config');   // 8000 ms hold, 2000 ms grace

const router = express.Router();

// One session per phone connection id (cid):
// cid -> { cid, username, waiting: null | {res, timer, after}, lastSeen, deliveredAt: Map(seq -> time), pendingGroups: [] }
const sessions = new Map();

// Build an error object in the team's format
function errorBody(code, message) {
  return { type: 'error', code, message };
}

// Send a JSON answer with no-store caching and count the bytes sent
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.status(status).set('Cache-Control', 'no-store').type('application/json').send(text);
  metrics.bytesOut('lp', Buffer.byteLength(text));
}

// Approximate size of an incoming HTTP request (address + headers + body), in bytes
function requestBytes(req) {
  let n = Buffer.byteLength(req.originalUrl) + Buffer.byteLength(JSON.stringify(req.headers));
  if (req.method === 'POST') n += Buffer.byteLength(JSON.stringify(req.body || {}));
  return n;
}

// Answer a poll: send messages + online users + new groups, and remember when each message was pushed
function answer(s, res, msgs) {
  if (s.waiting) clearTimeout(s.waiting.timer);
  s.waiting = null;
  s.lastSeen = Date.now();
  const body = { messages: msgs, online: core.onlineUsers(), groups: s.pendingGroups.splice(0) };
  const now = Date.now();
  for (const m of msgs) s.deliveredAt.set(m.seq, now);
  sendJson(res, 200, body);
}

// New message saved for a user: wake up that user's waiting polls
hub.on('inbox', (owner) => {
  for (const s of sessions.values()) {
    if (s.username === owner && s.waiting) {
      const msgs = core.fetchAfter(owner, s.waiting.after);
      if (msgs.length) answer(s, s.waiting.res, msgs);
    }
  }
});

// User was added to a new group: remember it and wake up waiting polls
hub.on('group', (group) => {
  for (const s of sessions.values()) {
    if (group.members.includes(s.username)) {
      s.pendingGroups.push(group);
      if (s.waiting) answer(s, s.waiting.res, core.fetchAfter(s.username, s.waiting.after));
    }
  }
});

// Every second: a session with no waiting poll for more than 2 s counts as disconnected
setInterval(() => {
  const now = Date.now();
  for (const [cid, s] of sessions) {
    if (!s.waiting && now - s.lastSeen > LP_GRACE_MS) {
      sessions.delete(cid);
      core.sessionClosed(s.username, 'lp', cid);
    }
  }
}, 1000);

// POST /api/lp/send - body is a SendRequest. Answers {type:'sent',...} or {type:'error',...}
router.post('/api/lp/send', auth.requireAuth, (req, res) => {
  try {
    metrics.bytesIn('lp', requestBytes(req));
    const r = core.handleSend(req.username, req.body);
    if (r.ok) return sendJson(res, 200, { type: 'sent', ...r.sent });
    return sendJson(res, 400, { type: 'error', ...r.error });
  } catch (err) {
    return sendJson(res, 500, errorBody('server_error', 'Something went wrong on the server'));
  }
});

// GET /api/lp/poll?after=<lastSeq>&cid=<cid> - waits up to 8 s for new messages
router.get('/api/lp/poll', auth.requireAuth, (req, res) => {
  try {
    metrics.bytesIn('lp', requestBytes(req));

    // 1. Check the input
    const cid = String(req.query.cid || '');
    const after = req.query.after === undefined ? 0 : Number(req.query.after);
    if (cid.length < 1 || cid.length > 64 || !Number.isFinite(after) || after < 0) {
      return sendJson(res, 400, errorBody('bad_request', 'cid must be 1-64 characters and after must be a number'));
    }

    // 2. Get or create this phone's session (a new session = a new connection)
    let s = sessions.get(cid);
    if (s && s.username !== req.username) {
      return sendJson(res, 400, errorBody('bad_request', 'cid belongs to another user'));
    }
    if (!s) {
      s = { cid, username: req.username, waiting: null, lastSeen: Date.now(), deliveredAt: new Map(), pendingGroups: [] };
      sessions.set(cid, s);
      core.sessionOpened(req.username, 'lp', cid);
    }
    s.lastSeen = Date.now();

    // 3. "after" is also the ack: everything up to "after" was received, so measure delivery time
    for (const [seq, t] of s.deliveredAt) {
      if (seq <= after) {
        metrics.deliveryLatency('lp', Date.now() - t);
        s.deliveredAt.delete(seq);
      }
    }

    // 4. An older poll of the same phone is still waiting: answer it empty first
    if (s.waiting) answer(s, s.waiting.res, []);

    // 5. Anything new already? Answer at once
    const msgs = core.fetchAfter(req.username, after);
    if (msgs.length || s.pendingGroups.length) return answer(s, res, msgs);

    // 6. Nothing new: hold the request until a message arrives or 8 s pass
    s.waiting = { res, after, timer: setTimeout(() => answer(s, res, []), LP_HOLD_MS) };

    // 7. The phone vanished while waiting: stop waiting (the session expires 2 s later)
    res.on('close', () => {
      if (s.waiting && s.waiting.res === res) {
        clearTimeout(s.waiting.timer);
        s.waiting = null;
        s.lastSeen = Date.now();
      }
    });
  } catch (err) {
    return sendJson(res, 500, errorBody('server_error', 'Something went wrong on the server'));
  }
});

// GET /api/lp/ping?t=<ms> - answers the same t (used to measure round-trip time)
router.get('/api/lp/ping', auth.requireAuth, (req, res) => {
  metrics.bytesIn('lp', requestBytes(req));
  sendJson(res, 200, { t: Number(req.query.t) });
});

// What other files can use (index.js plugs this router into the server)
module.exports = { router };
