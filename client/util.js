/*
  util.js - small helper functions used by the other client files.
  Owner: Member 3 (phone web app)
  Gives: Util.newId() and Util.formatTime(ms)
*/

window.Util = {
  // Make a unique id for a new message, e.g. "mx3k9a1b-4f7q2z".
  // First part = current time, second part = random letters/numbers.
  // We don't use crypto.randomUUID() because it doesn't work on plain http (phones).
  newId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  },

  // Turn a time in milliseconds into "HH:MM", e.g. 1796763000000 -> "09:05".
  formatTime(ms) {
    const d = new Date(ms);
    const hours = d.getHours().toString().padStart(2, '0');     // 9 -> "09"
    const minutes = d.getMinutes().toString().padStart(2, '0'); // 5 -> "05"
    return hours + ':' + minutes;
  },
};