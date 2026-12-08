/*
  app.js - the phone app's brain: who is logged in, the chats, sending and receiving.
  Owner: Member 3 (phone web app)
  Gives: App.start() - called once when the page loads (last line of index.html).
  Uses: Util, API, Transport, AuthUI, GroupUI (the other client files).
  Saves in localStorage: chat.token, chat.username, chat.protocol.
*/

// Everything is inside this function so our names stay private.
(function () {

  // Everything the app knows right now.
  const state = {
    me: null,            // my username
    token: null,         // my login token
    protocol: 'ws',      // 'ws' (WebSocket) or 'lp' (long-polling)
    transport: null,     // the current connection, from Transport.create
    lastSeq: 0,          // highest seq received so far
    users: [],           // all usernames
    groups: new Map(),   // group id -> group { id, name, members }
    online: new Set(),   // usernames online right now
    chats: new Map(),    // chatKey ("user:jannah" or "group:7") -> chat
    seen: new Map(),     // "from:id" -> message, to ignore duplicates
    active: null,        // chatKey of the open chat (null = on the list screen)
  };

  // Shortcut: find an element by its id.
  const $ = (id) => document.getElementById(id);

  // ----- Start-up and login -----

  // Called once when the page loads.
  async function start() {
    // Read what we saved last time (null if nothing).
    state.token = localStorage.getItem('chat.token');
    state.me = localStorage.getItem('chat.username');
    state.protocol = localStorage.getItem('chat.protocol') || 'ws';
    $('protocol-select').value = state.protocol;

    // Hook up the buttons (these functions are in the pieces below).
    setupListScreen();
    setupSending();
    setupTopBar();

    // Already logged in before? Try to go straight to the chats.
    if (state.token) {
      try {
        await enterChat();
        return;
      } catch (err) {
        // Token no longer valid (or server unreachable): show the login screen.
      }
    }
    showLogin();
  }

  // Show the login screen. Member 4's AuthUI draws the form and calls us back after login.
  function showLogin() {
    $('chat-view').hidden = true;
    $('auth-view').hidden = false;
    AuthUI.mount($('auth-view'), async ({ token, username }) => {
      state.token = token;
      state.me = username;
      localStorage.setItem('chat.token', token);
      localStorage.setItem('chat.username', username);
      await enterChat();
    });
  }

  // After login: load users and groups, build the chat list, show the chats, connect.
  async function enterChat() {
    // Ask for both lists at the same time and wait for both.
    const [users, groups] = await Promise.all([
      API.users(state.token),
      API.groups(state.token),
    ]);

    state.users = users;
    for (const name of users) {
      if (name !== state.me) ensureChat('user:' + name);   // one chat per other user
    }
    for (const group of groups) addGroup(group);           // one chat per group

    // Start from 0 = download my whole history (that's how a 2nd device gets it).
    state.lastSeq = 0;

    $('auth-view').hidden = true;
    $('chat-view').hidden = false;
    showListScreen();
    renderList();
    connect();
  }

  // ----- Connection -----

  // Open a connection with the chosen protocol, and give it our functions to call.
  function connect() {
    onStatus('connecting');
    state.transport = Transport.create(state.protocol, {
      token: state.token,
      getLastSeq: () => state.lastSeq,
      onMessages,   // new messages arrived        (piece 3)
      onSent,       // server saved my message      (piece 4)
      onError,      // server refused something     (piece 4)
      onStatus,     // online / connecting / offline
      onPresence,   // who is online changed        (piece 2)
      onGroup,      // I was added to a new group   (piece 2)
    });
  }

  // Connection status changed: colour the dot (green / orange / red).
  function onStatus(status) {
    $('status-dot').className = status;
    $('status-dot').title = status;
  }

  // Log out: close the connection, forget the saved login, reload the page.
  function logout() {
    if (state.transport) state.transport.close();
    localStorage.removeItem('chat.token');
    localStorage.removeItem('chat.username');
    localStorage.removeItem('chat.protocol');
    location.reload();
  }

  // The only name this file puts on the page.
  window.App = { start };

})();