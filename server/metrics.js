/**
 * metrics.js — owned by Member 2 (Mariam)
 * Keeps live numbers about the server: connections, messages, bytes, delivery time.
 * Other files call the small functions below to record what happens.
 */

const express = require('express');                    // used later for the /api/metrics routes
const hub = require('./hub');                          // the team's shared event bus
const { METRICS_WINDOW_MS } = require('./config');     // 5000 ms = the 5-second window

const startedAt = Date.now();                          // used later to show uptime

// The notebook: everything we remember lives here, in memory
const counters = { conns: { ws: 0, lp: 0 }, totalMessages: 0 };
const events = [];                                     // notes like {t, kind, n}
const latency = { ws: [], lp: [] };                    // last 100 delivery times per protocol
let onlineUsers = [];                                  // names of users who are online

// When the server says "the online users changed", we update our list
hub.on('presence', (list) => { onlineUsers = list; });

// A client connected: add 1 to its protocol's counter ('ws' or 'lp')
function connectionOpened(protocol) {
  counters.conns[protocol]++;
}

// A client left: subtract 1, but never go below 0
function connectionClosed(protocol) {
  counters.conns[protocol] = Math.max(0, counters.conns[protocol] - 1);
}

// Add one note {time, kind, amount} to the events list.
// Also throw away notes older than 5 seconds, so the list never grows forever.
function addEvent(kind, n) {
  const now = Date.now();
  events.push({ t: now, kind, n });
  while (events.length && now - events[0].t > METRICS_WINDOW_MS) events.shift();
}

// A message was routed (saved and sent on): count it and write a note
function messageRouted() {
  counters.totalMessages++;
  addEvent('msg', 1);
}

// n bytes came IN from a client. (protocol is part of the team contract, we don't need it here)
function bytesIn(protocol, n) {
  addEvent('in', n);
}

// n bytes went OUT to a client
function bytesOut(protocol, n) {
  addEvent('out', n);
}

// Remember how many ms a delivery took. Keep only the last 100 per protocol.
function deliveryLatency(protocol, ms) {
  latency[protocol].push(ms);
  if (latency[protocol].length > 100) latency[protocol].shift();
}

// Round a number to 1 decimal place (e.g. 3.14159 becomes 3.1)
function round1(x) {
  return Math.round(x * 10) / 10;
}

// Average of a list of numbers. An empty list gives 0.
function average(list) {
  if (list.length === 0) return 0;
  const sum = list.reduce((a, b) => a + b, 0);
  return round1(sum / list.length);
}

// Take a picture of all the numbers right now (same field names as the team contract, A13)
function snapshot() {
  const now = Date.now();

  // Throw away notes older than 5 seconds (needed even when nothing new happens)
  while (events.length && now - events[0].t > METRICS_WINDOW_MS) events.shift();

  // Add up the notes that are left, by kind
  let msgs = 0, inBytes = 0, outBytes = 0;
  for (const e of events) {
    if (e.kind === 'msg') msgs += e.n;
    else if (e.kind === 'in') inBytes += e.n;
    else if (e.kind === 'out') outBytes += e.n;
  }

  const seconds = METRICS_WINDOW_MS / 1000;   // 5 seconds

  return {
    time: now,
    uptimeSec: Math.round((now - startedAt) / 1000),
    activeConnections: counters.conns.ws + counters.conns.lp,
    connectionsByProtocol: { ws: counters.conns.ws, lp: counters.conns.lp },
    onlineUsers: onlineUsers,
    messagesPerSec: round1(msgs / seconds),
    totalMessages: counters.totalMessages,
    bytesInPerSec: round1(inBytes / seconds),
    bytesOutPerSec: round1(outBytes / seconds),
    avgDeliveryMs: {
      ws: average(latency.ws),
      lp: average(latency.lp),
      all: average([...latency.ws, ...latency.lp]),
    },
  };
}

// A mini web-router: a small group of web addresses that index.js plugs into the server
const router = express.Router();

// GET /api/metrics -> one snapshot, as JSON
router.get('/api/metrics', (req, res) => {
  res.set('Cache-Control', 'no-store');   // never let the browser reuse an old answer
  res.json(snapshot());
});

// GET /api/metrics/stream -> Server-Sent Events: the server keeps the connection
// open and pushes one snapshot every second (the metrics page listens to this)
router.get('/api/metrics/stream', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.flushHeaders();                     // send the headers now, so the browser starts listening

  // Write one snapshot in the SSE format: "data: <json>" followed by a blank line
  const send = () => res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
  send();                                 // first snapshot immediately
  const timer = setInterval(send, 1000);  // then one every second

  // When the page closes, stop the timer so the server doesn't keep writing to nobody
  req.on('close', () => clearInterval(timer));
});

// What other files can use (exactly the names in the team contract, A14)
module.exports = {
  router,
  connectionOpened,
  connectionClosed,
  messageRouted,
  bytesIn,
  bytesOut,
  deliveryLatency,
  snapshot,
};
