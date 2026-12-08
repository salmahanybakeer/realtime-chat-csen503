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
  // ----- Chat list -----

  // Get a chat by its key ("user:jannah" or "group:7"), creating it if it's new.
  function ensureChat(key) {
    let chat = state.chats.get(key);
    if (!chat) {
      const colon = key.indexOf(':');
      const type = key.slice(0, colon);    // "user" or "group"
      const name = key.slice(colon + 1);   // "jannah" or "7"
      chat = { key, type, title: name, messages: [], unread: 0 };
      state.chats.set(key, chat);
    }
    return chat;
  }

  // Remember a group and make sure it has a chat, titled with the group's name.
  function addGroup(group) {
    state.groups.set(String(group.id), group);
    ensureChat('group:' + group.id).title = group.name;
  }

  // Redraw the whole chat list, newest conversation first.
  function renderList() {
    const list = $('chat-list');
    list.replaceChildren();   // remove the old rows
    const chats = [...state.chats.values()].sort(
      (a, b) => lastTime(b) - lastTime(a) || a.title.localeCompare(b.title)
    );
    for (const chat of chats) list.appendChild(makeRow(chat));
  }

  // Time of a chat's newest message (0 if none), used for sorting.
  function lastTime(chat) {
    const last = chat.messages[chat.messages.length - 1];
    return last ? last.sentAt : 0;
  }

  // Build one row of the list: dot + name + last message + unread badge.
  // Same structure as in style.css. Text is set with textContent, never innerHTML.
  function makeRow(chat) {
    const row = document.createElement('li');
    row.className = 'chat-row';
    if (chat.type === 'user' && state.online.has(chat.title)) row.classList.add('online');

    const dot = document.createElement('span');
    dot.className = 'online-dot';

    const info = document.createElement('div');
    info.className = 'chat-info';

    const name = document.createElement('div');
    name.className = 'chat-name';
    name.textContent = chat.title;

    const last = document.createElement('div');
    last.className = 'chat-last';
    const lastMsg = chat.messages[chat.messages.length - 1];
    last.textContent = lastMsg ? lastMsg.text : '';

    info.append(name, last);

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = chat.unread;
    badge.hidden = chat.unread === 0;   // no badge when nothing is unread

    row.append(dot, info, badge);
    row.onclick = () => openChat(chat.key);   // tap a row to open that chat
    return row;
  }

  // Open a chat: switch to the conversation screen and show its messages.
  function openChat(key) {
    const chat = state.chats.get(key);
    state.active = key;
    chat.unread = 0;                         // opening it = everything is read
    $('chat-title').textContent = chat.title;
    $('list-screen').hidden = true;
    $('conversation-screen').hidden = false;
    renderLog();                             // (piece 3)
  }

  // Go back to the list of chats.
  function showListScreen() {
    state.active = null;
    $('conversation-screen').hidden = true;
    $('list-screen').hidden = false;
    renderList();
  }

  // Hook up the back button.
  function setupListScreen() {
    $('back-button').onclick = showListScreen;
  }

  // Who's online changed: remember it and redraw the green dots.
  function onPresence(online) {
    state.online = new Set(online);
    renderList();
  }

  // I was added to a new group: add its chat to the list.
  function onGroup(group) {
    addGroup(group);
    renderList();
  }
  
  // The only name this file puts on the page.
  window.App = { start };

})();