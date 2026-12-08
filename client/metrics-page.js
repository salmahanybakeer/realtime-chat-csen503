/**
 * metrics-page.js - owned by Member 2 (Mariam)
 * Logic of metrics.html: listens to the server's live stream (/api/metrics/stream)
 * and updates the tiles and the small chart. Exports nothing (plain browser script).
 */

const $ = (id) => document.getElementById(id);
const history = [];                       // last 60 values of messagesPerSec

// Turn a number of seconds into a readable text like "2 min 5 s"
function formatUptime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return h + ' h ' + m + ' min';
  if (m > 0) return m + ' min ' + s + ' s';
  return s + ' s';
}

// Draw the messages-per-second history as a line on the canvas (no library)
function drawChart() {
  const canvas = $('chart');
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const style = getComputedStyle(document.body);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = style.getPropertyValue('--line');
  ctx.beginPath(); ctx.moveTo(0, h - 1); ctx.lineTo(w, h - 1); ctx.stroke();
  if (history.length < 2) return;
  const max = Math.max(1, ...history);
  ctx.strokeStyle = style.getPropertyValue('--accent');
  ctx.lineWidth = 3;
  ctx.beginPath();
  history.forEach((v, i) => {
    const x = (i / 59) * w;
    const y = h - 8 - (v / max) * (h - 24);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = style.getPropertyValue('--muted');
  ctx.font = '14px sans-serif';
  ctx.fillText('max ' + max, 6, 16);
}


// Put one snapshot (the object from /api/metrics) on the page
function render(s) {
  $('active').textContent = s.activeConnections;
  $('byProto').textContent = 'WS ' + s.connectionsByProtocol.ws + ' / LP ' + s.connectionsByProtocol.lp;
  $('mps').textContent = s.messagesPerSec;
  $('total').textContent = s.totalMessages;
  $('bin').textContent = s.bytesInPerSec;
  $('bout').textContent = s.bytesOutPerSec;
  $('avgAll').textContent = s.avgDeliveryMs.all;
  $('avgProto').textContent = 'WS ' + s.avgDeliveryMs.ws + ' / LP ' + s.avgDeliveryMs.lp;
  $('uptime').textContent = formatUptime(s.uptimeSec);
  $('users').textContent = s.onlineUsers.length ? s.onlineUsers.join(', ') : 'none';
  history.push(s.messagesPerSec);
  if (history.length > 60) history.shift();
  drawChart();
}

// Show the green "live" or red "disconnected" label
function setConnected(ok) {
  const el = $('conn');
  el.textContent = ok ? 'live' : 'disconnected';
  el.className = ok ? 'ok' : 'bad';
}

// Open the live stream. EventSource reconnects by itself if the server restarts.
const es = new EventSource('/api/metrics/stream');
es.onopen = () => setConnected(true);
es.onmessage = (e) => { setConnected(true); render(JSON.parse(e.data)); };
es.onerror = () => setConnected(false);
