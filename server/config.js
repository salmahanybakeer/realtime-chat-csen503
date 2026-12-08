/**
 * config.js — All project settings in one place.
 * Owner: Member 1 (Jannah)
 * Exports: one object with every constant the server uses.
 * Other files read these values instead of writing numbers directly,
 * so a setting is changed here once and everyone uses the new value.
 */

module.exports = {
  // Port the server listens on. Can be changed with the PORT environment variable.
  PORT: Number(process.env.PORT) || 3000,

  // Where the SQLite database file is stored (created automatically).
  DB_FILE: 'data/chat.db',

  // WebSocket heartbeat: the server pings every phone every 5 s.
  // A phone that misses one pong is disconnected (detected within ~10 s).
  HEARTBEAT_MS: 5000,

  // A new WebSocket must send its "auth" message within 5 s, or it is closed.
  AUTH_TIMEOUT_MS: 5000,

  // Long-polling: how long the server holds a waiting request (8 s).
  LP_HOLD_MS: 8000,

  // Long-polling: a phone with no poll for 2 s is counted as disconnected.
  LP_GRACE_MS: 2000,

  // Longest message text allowed (characters).
  MAX_TEXT_CHARS: 4000,

  // Most messages sent to a phone in one go when it catches up.
  SYNC_BATCH: 500,

  // Metrics: "per second" values are averaged over the last 5 s.
  METRICS_WINDOW_MS: 5000,
};