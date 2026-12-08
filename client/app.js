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
  // An online user we don't know yet registered after we loaded the user list:
  // add them now, so they appear without refreshing the page.
  function onPresence(online) {
    state.online = new Set(online);
    for (const name of online) {
      if (name !== state.me && !state.users.includes(name)) {
        state.users.push(name);        // so the New group dialog lists them too
        ensureChat('user:' + name);
      }
    }
    renderList();
  }

  // I was added to a new group: add its chat to the list.
  function onGroup(group) {
    addGroup(group);
    renderList();
  }
  // ----- Receiving messages -----

  // Which chat a message belongs to.
  // Group messages always go to "group:<id>", so they never show up in a 1-to-1 chat.
  // 1-to-1 messages go to the other person: the sender, or the receiver if I sent it.
  function chatKeyOf(m) {
    if (m.toType === 'group') return 'group:' + m.to;
    return 'user:' + (m.from === state.me ? m.to : m.from);
  }

  // New messages arrived from the server (both protocols call this).
  function onMessages(msgs) {
    const changed = new Set();   // keys of the chats that got something new

    for (const m of msgs) {
      // 1. Remember the highest seq. On reconnect we ask for everything after it.
      state.lastSeq = Math.max(state.lastSeq, m.seq);

      // 2. Duplicate filter: each message is known by "sender:id".
      const k = m.from + ':' + m.id;
      const known = state.seen.get(k);
      if (known) {
        if (known.pending) {          // my own grey message: the server has it, so it's sent
          known.pending = false;
          changed.add(chatKeyOf(known));
        }
        continue;                     // already shown: skip it
      }

      // 3. A new message: add it to its chat.
      const msg = { ...m };
      state.seen.set(k, msg);
      const key = chatKeyOf(msg);
      const chat = ensureChat(key);
      chat.messages.push(msg);
      if (key !== state.active && msg.from !== state.me) chat.unread += 1;
      if (msg.toType === 'group' && !state.groups.has(msg.to)) loadGroups();   // unknown group
      changed.add(key);
    }

    if (changed.size === 0) return;
    renderList();
    if (changed.has(state.active)) renderLog();
  }

  // A message came from a group we don't know yet: reload my groups to get its name.
  async function loadGroups() {
    try {
      const groups = await API.groups(state.token);
      groups.forEach(addGroup);
      renderList();
      if (state.active) $('chat-title').textContent = state.chats.get(state.active).title;
    } catch {
      // Not serious: the chat just shows the group's id until next time.
    }
  }

  let shownChat = null;   // which chat the log is showing now

  // Redraw the messages of the open chat.
  function renderLog() {
    const chat = state.chats.get(state.active);
    if (!chat) return;
    const log = $('chat-log');

    // Stay at the bottom if the user was already near it (or just opened this chat).
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const switched = shownChat !== state.active;
    shownChat = state.active;

    log.replaceChildren(...chat.messages.map((m) => makeBubble(m, chat)));
    if (nearBottom || switched) log.scrollTop = log.scrollHeight;
  }

  // Build one message bubble (same structure as style.css).
  // The text goes in with textContent, never innerHTML, so it shows exactly as typed.
  function makeBubble(m, chat) {
    const mine = m.from === state.me;
    const bubble = document.createElement('div');
    bubble.className = 'msg';
    if (mine) bubble.classList.add('mine');           // right side
    if (m.pending) bubble.classList.add('pending');   // grey, with a clock

    // In groups, show who sent it (not on my own messages).
    if (chat.type === 'group' && !mine) {
      const sender = document.createElement('div');
      sender.className = 'msg-sender';
      sender.textContent = m.from;
      bubble.append(sender);
    }

    const text = document.createElement('div');
    text.className = 'msg-text';
    text.dir = 'auto';            // Arabic right-to-left, English left-to-right
    text.textContent = m.text;    // exactly as typed
    bubble.append(text);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = Util.formatTime(m.sentAt);
    bubble.append(meta);

    if (m.error) {                // the server refused this message
      const note = document.createElement('div');
      note.className = 'msg-error';
      note.textContent = m.error;
      bubble.append(note);
    }
    return bubble;
  }

    // ----- Sending messages -----

  // Hook up the Send button and the Ctrl+Enter shortcut. A plain Enter adds a new line.
  function setupSending() {
    $('send-button').onclick = sendMessage;
    $('message-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();   // don't add a new line
        sendMessage();
      }
    });
  }

  // Send what's in the message box to the open chat.
  function sendMessage() {
    const input = $('message-input');
    const text = input.value;                // exactly as typed: never trimmed or changed
    if (text.trim() === '') return;          // only refuse empty or spaces-only messages

    const chat = state.chats.get(state.active);
    if (!chat) return;

    // The SendRequest from Part A (A8).
    const req = {
      id: Util.newId(),
      to: chat.key.slice(chat.key.indexOf(':') + 1),   // "jannah" or the group id "7"
      toType: chat.type,                               // "user" or "group"
      text,
      sentAt: Date.now(),
    };

    // Show it straight away as pending (grey, clock), and remember it for the duplicate filter.
    const msg = { ...req, from: state.me, pending: true };
    state.seen.set(state.me + ':' + req.id, msg);
    chat.messages.push(msg);

    input.value = '';
    renderList();
    renderLog();
    $('chat-log').scrollTop = $('chat-log').scrollHeight;   // always show my new message

    state.transport.send(req);   // outbox first, then the network
  }

  // The server saved my message: turn the grey clock into a tick.
  // (lastSeq isn't changed here: my own copy also arrives later as a normal message.)
  function onSent(sent) {
    const msg = state.seen.get(state.me + ':' + sent.id);
    if (!msg || !msg.pending) return;
    msg.pending = false;
    if (chatKeyOf(msg) === state.active) renderLog();
  }

  // Something went wrong.
  function onError(err) {
    // Login no longer valid: log out, which shows the login screen again.
    if (err.code === 'not_authenticated') {
      logout();
      return;
    }
    // The server refused one of my messages: show a red note under it.
    const msg = err.id && state.seen.get(state.me + ':' + err.id);
    if (msg) {
      msg.pending = false;
      msg.error = err.message || err.code;
      if (chatKeyOf(msg) === state.active) renderLog();
      return;
    }
    console.warn('Server error:', err);
  }
    // ----- Top-bar buttons -----

  // Hook up the protocol menu and the three buttons in the top bar.
  function setupTopBar() {
    $('protocol-select').onchange = switchProtocol;
    $('ping-button').onclick = pingTest;
    $('new-group-button').onclick = openGroupDialog;
    $('logout-button').onclick = logout;
  }

  // Switch between WebSocket and long-polling without reloading the page.
  // lastSeq and all chats are kept, so nothing is lost or shown twice.
  function switchProtocol() {
    const protocol = $('protocol-select').value;   // 'ws' or 'lp'
    if (protocol === state.protocol) return;
    state.protocol = protocol;
    localStorage.setItem('chat.protocol', protocol);
    if (!state.transport) return;                 // not logged in yet: just remember the choice

    state.transport.close();
    connect();

    // Messages still waiting in the old connection's outbox: hand them to the new one.
    // Safe: the server ignores ids it already has.
    for (const m of state.seen.values()) {
      if (m.pending && m.from === state.me) {
        state.transport.send({ id: m.id, to: m.to, toType: m.toType, text: m.text, sentAt: m.sentAt });
      }
    }
  }

  // Ping test: 20 round trips one after another, then show min / average / max in ms.
  // Member 2 uses these numbers in the performance report.
  async function pingTest() {
    const button = $('ping-button');
    button.disabled = true;
    button.textContent = 'Testing...';
    const times = [];
    try {
      for (let i = 0; i < 20; i++) {
        times.push(await state.transport.ping());
      }
      const min = Math.min(...times);
      const max = Math.max(...times);
      const avg = times.reduce((sum, t) => sum + t, 0) / times.length;
      console.log('Ping times (ms):', times);   // all 20 samples, for the report
      const name = state.protocol === 'ws' ? 'WebSocket' : 'Long-polling';
      alert(name + ' ping, 20 tries:\nmin ' + min.toFixed(1) + ' ms\navg ' +
            avg.toFixed(1) + ' ms\nmax ' + max.toFixed(1) + ' ms');
    } catch (err) {
      alert('Ping test failed: ' + err.message);
    } finally {
      button.disabled = false;
      button.textContent = 'Ping test';
    }
  }

  // Open Member 4's "New group" dialog. When a group is created, add it and open its chat.
  function openGroupDialog() {
    GroupUI.open({
      token: state.token,
      me: state.me,
      users: state.users,
      onCreated(group) {
        addGroup(group);
        openChat('group:' + group.id);
      },
    });
  }
  // The only name this file puts on the page.
  window.App = { start };

})();