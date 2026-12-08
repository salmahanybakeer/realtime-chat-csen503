/**
 * index.js — Starts the whole server.
 * Owner: Member 1 (Jannah)
 * Run with: npm start
 *
 * 1. Creates the Express app and the HTTP server.
 * 2. Connects every part: REST routes, long-polling, metrics, WebSocket.
 * 3. Serves the phone web app from the client/ folder.
 * 4. Listens on PORT and prints the laptop's address + a QR code.
 */

const http = require('http');                    // built into Node.js
const os = require('os');                        // built into Node.js: network info
const path = require('path');                    // built into Node.js: file paths
const express = require('express');              // web server library
const qrcode = require('qrcode-terminal');       // prints a QR code in the terminal
const { PORT } = require('./config');

// Each teammate's part. While a file is still empty, it exports nothing yet.
const auth = require('./auth');           // Mostafa
const groups = require('./groups');       // Mostafa
const longPoll = require('./longPoll');   // Mariam
const metrics = require('./metrics');     // Mariam
const wsHandler = require('./wsHandler'); // Jannah

const app = express();

// Read JSON bodies of requests (max 64 KB, more than enough for a message).
app.use(express.json({ limit: '64kb' }));

// Connect a part's routes only if that part is written yet.
function useRouterIfReady(part, name) {
  if (part && typeof part.router === 'function') {
    app.use(part.router);
    console.log(`  ✓ ${name} connected`);
  } else {
    console.log(`  - ${name} not ready yet (skipped)`);
  }
}

console.log('Starting server...');
useRouterIfReady(auth, 'auth (register/login)');
useRouterIfReady(groups, 'groups');
useRouterIfReady(longPoll, 'long-polling (Protocol B)');
useRouterIfReady(metrics, 'metrics');

// Serve the phone web app: index.html, style.css, app.js ... from client/
app.use(express.static(path.join(__dirname, '..', 'client')));

// One HTTP server for everything: the web page, REST, long-polling, and WebSocket.
const server = http.createServer(app);

// Protocol A: attach the WebSocket server to the same HTTP server.
if (wsHandler && typeof wsHandler.attach === 'function') {
  wsHandler.attach(server);
  console.log('  ✓ WebSocket (Protocol A) connected');
} else {
  console.log('  - WebSocket (Protocol A) not ready yet (skipped)');
}

// Find the laptop's network addresses (IPv4, not internal like 127.0.0.1).
function getLanAddresses() {
  const list = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) list.push(a.address);
    }
  }
  return list;
}

// '0.0.0.0' = accept connections from other devices (phones), not only this laptop.
server.listen(PORT, '0.0.0.0', () => {
  const ips = getLanAddresses();
  console.log(`\nServer running on port ${PORT}`);
  console.log(`  On this laptop:  http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  On phones:       http://${ip}:${PORT}`);
  if (ips.length) {
    console.log('\nScan to open on a phone:');
    qrcode.generate(`http://${ips[0]}:${PORT}`, { small: true });
  }
});

// Safety net: log unexpected errors instead of crashing the server.
process.on('uncaughtException', (err) => console.error('[uncaught error]', err));
process.on('unhandledRejection', (err) => console.error('[unhandled promise]', err));