/**
 * hub.js — The server's internal "announcement board" (event bus).
 * Owner: Member 1 (Jannah)
 * Exports: one shared EventEmitter that all server files use.
 *
 * Files announce events with hub.emit(...) and listen with hub.on(...).
 * This keeps files independent: the router doesn't need to know
 * whether a user is connected by WebSocket or by long-polling.
 *
 * Events used in this project:
 *   'inbox'    (owner)        -> a new message was saved in this user's inbox
 *   'presence' (onlineUsers)  -> the list of online users changed
 *   'group'    (group)        -> a new group was created
 */

const { EventEmitter } = require('events'); // built into Node.js

// One single shared hub: every file that requires this gets the same object.
const hub = new EventEmitter();

// Many files listen to the hub; raise the default limit (10) to avoid warnings.
hub.setMaxListeners(100);

module.exports = hub;