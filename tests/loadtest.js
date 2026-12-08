/**
 * loadtest.js - owned by Member 2 (Mariam)
 * Performance + loss/duplicate test, run from the laptop while the server is running.
 * Usage: node tests/loadtest.js --protocol ws|lp --clients N --messages M --size B [--group] [--url http://localhost:3000]
 * It registers users lt_1..lt_N, lt_1 sends M numbered messages, the receivers measure latency
 * and check for lost (gaps) and duplicate (repeats) messages, then it prints a results table.
 */

const WebSocket = require('ws');

// ---------- 1. Options ----------

// Read "--name value" and "--flag" options from the command line into an object
function parseArgs(argv) {
  const a = {};
  for (let i = 2; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else { a[key] = next; i++; }
  }
  return a;
}

const args = parseArgs(process.argv);
const PROTOCOL = args.protocol === 'lp' ? 'lp' : 'ws';
const CLIENTS = Number(args.clients) || 2;
const MESSAGES = Number(args.messages) || 100;
const SIZE = Number(args.size) || 100;
const GROUP = args.group === true;
const BASE = (typeof args.url === 'string' ? args.url : 'http://localhost:3000').replace(/\/$/, '');
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';
const PASSWORD = 'test1234';
const RUN = Date.now().toString(36);                 // makes message ids unique in every run
const SEND_GAP_MS = 50;                              // pause between two sent messages

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 2. Small helpers ----------

// Call the server over HTTP and return {status, data}
async function http(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (e) { /* no JSON body */ }
  return { status: res.status, data };
}

// Register and log in lt_1..lt_n. Returns [{username, token}]. (409 "taken" is ignored on purpose)
async function setupUsers(n) {
  const users = [];
  for (let i = 1; i <= n; i++) {
    const username = 'lt_' + i;
    await http('POST', '/api/register', { username, password: PASSWORD });
    const r = await http('POST', '/api/login', { username, password: PASSWORD });
    if (r.status !== 200) throw new Error('login failed for ' + username + ': ' + JSON.stringify(r.data));
    users.push({ username, token: r.data.token });
  }
  return users;
}

// Find the newest seq in a user's inbox, so the test starts after the old messages
async function latestSeq(user) {
  let after = 0;
  for (;;) {
    const r = await http('GET', '/api/lp/poll?after=' + after + '&cid=base_' + user.username, null, user.token);
    const msgs = (r.data && r.data.messages) || [];
    if (msgs.length === 0) return after;
    after = Math.max(...msgs.map((m) => m.seq));
    if (msgs.length < 500) return after;
  }
}

// Percentile of a sorted list (p between 0 and 100)
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const i = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, i))];
}

// ---------- 3. What the receivers record ----------

const seen = {};                 // username -> Map(message number k -> how many times it arrived)
const latencies = [];            // end-to-end time (ms) of the first arrival of each message
let duplicates = 0;
let uniqueCount = 0;
let expectedCount = 0;
let finish = null;               // called when every receiver has every message

// A receiver got a message from the server: record latency and count repeats
function onMessage(user, m) {
  const map = seen[user.username];
  if (!map || m.from === user.username) return;          // not a receiver, or our own copy
  const match = /^#(\d+)\|/.exec(m.text);
  if (!match) return;                                    // warm-up or foreign message
  const k = Number(match[1]);
  const count = (map.get(k) || 0) + 1;
  map.set(k, count);
  if (count === 1) {
    latencies.push(Date.now() - m.sentAt);
    uniqueCount++;
    if (uniqueCount >= expectedCount && finish) finish();
  } else {
    duplicates++;
  }
}

// Protocol A: open a WebSocket, log in with auth, ack every message
function connectWs(user, lastSeq) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const timer = setTimeout(() => reject(new Error('WebSocket login timeout for ' + user.username)), 5000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: user.token, lastSeq })));
    ws.on('message', (raw) => {
      let f;
      try { f = JSON.parse(raw); } catch (e) { return; }
      if (f.type === 'auth_ok') { clearTimeout(timer); resolve(ws); }
      else if (f.type === 'auth_error') reject(new Error('auth_error for ' + user.username + ': ' + f.message));
      else if (f.type === 'msg') { onMessage(user, f); ws.send(JSON.stringify({ type: 'ack', seq: f.seq })); }
      else if (f.type === 'error') console.log('server error:', f.code, f.message);
    });
    ws.on('error', reject);
  });
}

// Protocol B: poll again and again; "after" is the ack. Call handle.stop = true to end it
function startLpLoop(user, lastSeq) {
  const cid = 'lt_' + user.username + '_' + RUN;
  let after = lastSeq;
  const handle = { stop: false };
  (async () => {
    while (!handle.stop) {
      try {
        const r = await http('GET', '/api/lp/poll?after=' + after + '&cid=' + cid, null, user.token);
        if (r.status !== 200) { await sleep(500); continue; }
        for (const m of r.data.messages) {
          onMessage(user, m);
          if (m.seq > after) after = m.seq;
        }
      } catch (e) { await sleep(500); }
    }
  })();
  return handle;
}

// Send M numbered messages "#k|xxxx" of SIZE bytes, one every 50 ms
async function sendAll(sender, ws, target) {
  for (let k = 1; k <= MESSAGES; k++) {
    const text = ('#' + k + '|').padEnd(SIZE, 'x');
    const req = { id: RUN + '-' + k, to: target.to, toType: target.toType, text, sentAt: Date.now() };
    if (PROTOCOL === 'ws') {
      ws.send(JSON.stringify({ type: 'send', ...req }));
    } else {
      const r = await http('POST', '/api/lp/send', req, sender.token);
      if (r.status !== 200) console.log('send failed:', JSON.stringify(r.data));
    }
    await sleep(SEND_GAP_MS);
  }
}

// ---------- 4. The whole test ----------

async function main() {
  if (args.protocol && args.protocol !== 'ws' && args.protocol !== 'lp') throw new Error('--protocol must be ws or lp');
  if (GROUP && CLIENTS < 3) throw new Error('--group needs --clients 3 or more (a group has at least 3 members)');
  console.log('Test: protocol=' + PROTOCOL + ' clients=' + CLIENTS + ' messages=' + MESSAGES + ' size=' + SIZE + ' group=' + GROUP);

  // Users and target (lt_1 sends to lt_2, or to a group of everyone)
  const users = await setupUsers(CLIENTS);
  let target = { to: users[1].username, toType: 'user' };
  let receivers = [users[1]];
  if (GROUP) {
    const g = await http('POST', '/api/groups', { name: 'loadtest ' + RUN, members: users.slice(1).map((u) => u.username) }, users[0].token);
    if (g.status !== 201) throw new Error('could not create group: ' + JSON.stringify(g.data));
    target = { to: String(g.data.group.id), toType: 'group' };
    receivers = users.slice(1);
  }
  for (const r of receivers) seen[r.username] = new Map();
  expectedCount = receivers.length * MESSAGES;

  // Warm-up: every user gets one message, so "latest seq" can be found without waiting
  for (const u of users.slice(1)) {
    await http('POST', '/api/lp/send', { id: RUN + '-w-' + u.username, to: u.username, toType: 'user', text: 'warmup', sentAt: Date.now() }, users[0].token);
  }
  const seqs = await Promise.all(users.map(latestSeq));

  // Connect everybody with the chosen protocol
  const sockets = [];
  const loops = [];
  for (let i = 0; i < users.length; i++) {
    if (PROTOCOL === 'ws') sockets[i] = await connectWs(users[i], seqs[i]);
    else loops[i] = startLpLoop(users[i], seqs[i]);
  }
  console.log('All ' + users.length + ' clients connected. Settling for 6 s...');
  await sleep(6000);                                     // lets the metrics window go quiet

  // Measure server bytes: add up (bytes in + out per second) x elapsed time
  let bytesTotal = 0;
  let lastSample = Date.now();
  const sampler = setInterval(async () => {
    try {
      const r = await http('GET', '/api/metrics');
      const now = Date.now();
      bytesTotal += (r.data.bytesInPerSec + r.data.bytesOutPerSec) * ((now - lastSample) / 1000);
      lastSample = now;
    } catch (e) { /* ignore one failed sample */ }
  }, 200);

  // Send, then wait until everything arrived (or 10 s after the last send)
  const allArrived = new Promise((resolve) => { finish = resolve; });
  console.log('Sending...');
  await sendAll(users[0], sockets[0], target);
  await Promise.race([allArrived, sleep(10000)]);
  await sleep(5500);                                     // the 5 s metrics window now covers the whole run
  clearInterval(sampler);
  const snap = (await http('GET', '/api/metrics')).data;

  // Results
  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  const lost = expectedCount - uniqueCount;
  console.log('\nResults');
  console.table([{
    protocol: PROTOCOL, clients: CLIENTS, group: GROUP, messages: MESSAGES, sizeBytes: SIZE,
    min: sorted[0] || 0, avg: Math.round(avg * 10) / 10, p50: percentile(sorted, 50), p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] || 0, lost, duplicates,
    bytesPerMsg: Math.round(bytesTotal / MESSAGES),
  }]);
  console.log('Latency is in ms (sender clock to receiver clock, same laptop).');
  console.log('bytesPerMsg = all server bytes in + out during the run / messages (includes idle polling).');
  console.log('Server says: avgDeliveryMs =', JSON.stringify(snap.avgDeliveryMs));

  // Clean up
  loops.forEach((l) => { if (l) l.stop = true; });
  sockets.forEach((s) => { if (s) s.close(); });
  process.exit(0);
}

main().catch((err) => { console.error('Test failed:', err.message); process.exit(1); });
