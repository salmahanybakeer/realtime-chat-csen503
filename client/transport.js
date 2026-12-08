/*
  transport.js - the phone's connection to the server, for both protocols.
  Owner: Member 3 (phone web app)
  Gives: Transport.create(kind, opts) -> t
    kind = 'ws' (WebSocket) or 'lp' (long-polling)
    t.send(req), t.reconnectNow(), t.ping(), t.close(), t.kind
  Keeps unconfirmed messages in an outbox and resends them after every reconnect.
*/

// Everything is inside this function so our helper names stay private
// and can't clash with names in the other script files.
(function () {

  // Create a connection of the given kind ('ws' or 'lp').
  // opts = the token + the functions app.js wants us to call (onMessages, onSent, ...).
  function create(kind, opts) {
    // Outbox: messages sent but not yet confirmed by the server (id -> message).
    // A Map remembers the order they were added, so resends go out in order.
    const outbox = new Map();

    // Current status: 'connecting', 'online' or 'offline'.
    let status = 'connecting';

    // Change the status and tell app.js (only if it really changed).
    function setStatus(newStatus) {
      if (newStatus !== status) {
        status = newStatus;
        opts.onStatus(newStatus);
      }
    }

    // Server confirmed a message: stop keeping it, then tell app.js.
    function gotSent(sent) {
      outbox.delete(sent.id);
      opts.onSent(sent);
    }

    // Server refused a message: it will never be accepted, so stop resending it.
    function gotError(err) {
      if (err.id) outbox.delete(err.id);
      opts.onError(err);
    }

    // Resend everything still waiting, oldest first.
    // Safe: the server ignores message ids it has already saved.
    function resendOutbox() {
      for (const req of outbox.values()) impl.transmit(req);
    }

    // Pick the protocol. Both give the same 4 functions: transmit, reconnectNow, ping, close.
    const shared = { opts, setStatus, gotSent, gotError, resendOutbox };
    const impl = kind === 'ws' ? wsImpl(shared) : lpImpl(shared);

    // Reconnect at once when the network comes back (e.g. airplane mode turned off)...
    function onOnline() { impl.reconnectNow(); }
    // ...or when the user comes back to the page (phone unlocked, tab opened again).
    function onVisible() { if (!document.hidden) impl.reconnectNow(); }
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);

    return {
      kind,

      // Send a message: put it in the outbox first, then try to send it now.
      // If it can't go out now, the next reconnect resends it.
      send(req) {
        outbox.set(req.id, req);
        impl.transmit(req);
      },

      reconnectNow() { impl.reconnectNow(); },

      // Measure one round trip to the server, in ms (used by the Ping test button).
      ping() { return impl.ping(); },

      // Stop for good: close the connection and remove our listeners
      // (used on logout and when switching protocol).
      close() {
        impl.close();
        window.removeEventListener('online', onOnline);
        document.removeEventListener('visibilitychange', onVisible);
      },
    };
  }

  // ---------- Protocol A: WebSocket ----------
  // One connection that stays open. The server can push messages to us at any time.
  function wsImpl(shared) {
    const { opts, setStatus, gotSent, gotError, resendOutbox } = shared;

    let ws = null;          // the current WebSocket connection
    let authed = false;     // true once the server accepted our token
    let closed = false;     // true after close(): never reconnect again
    let lastHeard = 0;      // time we last received anything from the server (ms)
    let retryDelay = 500;   // how long to wait before reconnecting (grows: 0.5s, 1s, 2s, 4s, max 5s)
    let retryTimer = null;  // the waiting reconnect, so we can cancel it
    let pingTimer = null;   // the heartbeat that runs every 5 seconds
    let batch = [];         // messages that arrived together, waiting to go to app.js

    // Open a new connection to the server (same address as the page, path /ws).
    function connect() {
      if (closed) return;
      authed = false;
      setStatus('connecting');
      const scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
      ws = new WebSocket(scheme + location.host + '/ws');
      ws.onopen = onOpen;
      ws.onmessage = onFrame;
      ws.onclose = onClose;   // also runs after any connection error
    }

    // Connected: log in first. lastSeq tells the server which messages we already have.
    function onOpen() {
      lastHeard = Date.now();
      sendFrame({ type: 'auth', token: opts.token, lastSeq: opts.getLastSeq() });
    }

    // Send one frame to the server, as JSON. Only if the connection is open.
    function sendFrame(obj) {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
    }

    // A frame arrived from the server: look at its type and act on it.
    function onFrame(event) {
      lastHeard = Date.now();
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;   // not valid JSON: ignore it
      }

      switch (frame.type) {
        case 'auth_ok':          // logged in
          authed = true;
          retryDelay = 500;      // good connection: next reconnect waits the minimum again
          setStatus('online');
          opts.onPresence(frame.online);
          resendOutbox();        // resend anything the server hasn't confirmed yet
          startHeartbeat();
          break;
        case 'auth_error':       // bad token: reconnecting won't help, so stop
          closed = true;
          ws.close();
          opts.onError({ code: 'not_authenticated', message: frame.message });
          break;
        case 'msg':              // a message for us: collect it (see flushBatch)
          batch.push(frame);
          if (batch.length === 1) setTimeout(flushBatch, 0);
          break;
        case 'sent':     gotSent(frame); break;              // server saved our message
        case 'error':    gotError(frame); break;             // server refused something
        case 'presence': opts.onPresence(frame.online); break;
        case 'group':    opts.onGroup(frame.group); break;   // we were added to a group
        case 'pong':     gotPong(frame); break;              // answer to our ping
      }
    }

    // Many msg frames often arrive at once (e.g. after a reconnect).
    // Give them to app.js together, then ack the highest seq once.
    function flushBatch() {
      const msgs = batch;
      batch = [];
      opts.onMessages(msgs);
      const highest = Math.max(...msgs.map((m) => m.seq));
      sendFrame({ type: 'ack', seq: highest });
    }

    // Send a chat message now if we're logged in.
    // If not, do nothing: it's in the outbox and goes out after the next auth_ok.
    function transmit(req) {
      if (authed) sendFrame({ type: 'send', ...req });
    }

    // Stop for good (logout or protocol switch).
    function close() {
      closed = true;
      clearTimeout(retryTimer);
      stopHeartbeat();
      if (ws) ws.close();
    }

    // ----- Heartbeat: notice a dead connection even when the browser doesn't -----

    // Every 5 s send a ping. If nothing has arrived for 12 s, the connection is dead.
    function startHeartbeat() {
      stopHeartbeat();
      pingTimer = setInterval(() => {
        if (Date.now() - lastHeard > 12000) {
          forget();    // dead: drop it now...
          onClose();   // ...and handle it like any other disconnect
          return;
        }
        sendFrame({ type: 'ping', t: Date.now() });
      }, 5000);
    }

    // Stop the heartbeat timer.
    function stopHeartbeat() {
      clearInterval(pingTimer);
      pingTimer = null;
    }

    // Drop the current connection without waiting for the browser.
    // We unhook its events first, so the old connection can't trigger anything later.
    function forget() {
      if (!ws) return;
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
      ws = null;
    }

    // ----- Reconnect -----

    // The connection closed (network lost, server restarted, or dead connection).
    // Unless we stopped for good, try again after a short wait that grows each time.
    function onClose() {
      authed = false;
      stopHeartbeat();
      if (closed) return;
      setStatus('offline');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 5000);   // 0.5s, 1s, 2s, 4s, then 5s max
    }

    // Reconnect right now (network came back, or the page is visible again).
    // Skip it if the connection is open and we heard from the server in the last 5 s.
    function reconnectNow() {
      if (closed) return;
      const isOpen = ws && ws.readyState === WebSocket.OPEN;
      if (isOpen && Date.now() - lastHeard < 5000) return;
      clearTimeout(retryTimer);
      stopHeartbeat();
      forget();
      retryDelay = 500;
      connect();
    }

    // ----- Ping test (the "Ping test" button) -----

    const waitingPings = new Map();   // ping time -> function that finishes that ping

    // Send one ping. Returns a Promise that gives the round-trip time in ms.
    function ping() {
      return new Promise((resolve, reject) => {
        if (!authed) return reject(new Error('not connected'));
        const t = performance.now();          // precise clock, with decimals
        waitingPings.set(t, resolve);
        sendFrame({ type: 'ping', t });
        // Give up after 5 s if no pong comes back.
        setTimeout(() => {
          if (waitingPings.delete(t)) reject(new Error('timeout'));
        }, 5000);
      });
    }

    // A pong arrived. If it answers a test ping, finish that ping with the time it took.
    // (Pongs for heartbeat pings aren't in waitingPings, so they're simply ignored.)
    function gotPong(frame) {
      const resolve = waitingPings.get(frame.t);
      if (!resolve) return;
      waitingPings.delete(frame.t);
      resolve(performance.now() - frame.t);
    }

    connect();   // start connecting straight away
    return { transmit, reconnectNow, ping, close };
  }
  
  // ---------- Protocol B: HTTP long-polling ----------
  // No open connection: the phone keeps asking "anything new after lastSeq?",
  // and the server holds each question for up to 8 s until it has an answer.
  function lpImpl(shared) {
    const { opts, setStatus, gotSent, gotError, resendOutbox } = shared;

    const cid = Util.newId();   // this phone's client id, so the server can count it as connected
    let closed = false;         // true after close(): stop polling
    let wasOnline = false;      // did the last poll work? (tells us when we just came back)
    let retryDelay = 1000;      // wait after a failed poll: 1s, 2s, 4s, max 5s
    let controller = null;      // cancel button for the poll that is waiting right now
    let skipWait = false;       // true when we cancelled a poll on purpose, to start a fresh one
    let wakeUp = null;          // ends the wait between failed polls early

    // Every request carries our token, so the server knows who we are.
    const authHeaders = { Authorization: 'Bearer ' + opts.token };

    // Wait ms milliseconds. wakeUp() can end the wait early.
    function sleep(ms) {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        wakeUp = () => { clearTimeout(timer); resolve(); };
      });
    }

    // Keep polling until close(): one poll, then straight away the next.
    async function loop() {
      while (!closed) {
        await pollOnce();
      }
    }

    // One poll: ask for everything after lastSeq and handle the answer.
    async function pollOnce() {
      controller = new AbortController();
      // The server always answers within 8 s. No answer in 15 s = the network is dead.
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const url = '/api/lp/poll?after=' + opts.getLastSeq() + '&cid=' + encodeURIComponent(cid);
        const res = await fetch(url, { headers: authHeaders, cache: 'no-store', signal: controller.signal });

        if (res.status === 401) {          // bad token: polling again won't help
          closed = true;
          opts.onError({ code: 'not_authenticated', message: 'Please log in again' });
          return;
        }
        if (!res.ok) throw new Error('poll failed: ' + res.status);

        const data = await res.json();     // { messages, online, groups }
        setStatus('online');
        retryDelay = 1000;
        if (!wasOnline) {                  // we just came back: resend anything unconfirmed
          wasOnline = true;
          resendOutbox();
        }
        opts.onPresence(data.online);
        data.groups.forEach((g) => opts.onGroup(g));
        if (data.messages.length > 0) opts.onMessages(data.messages);
        // No ack needed: the next poll's "after=" tells the server what we already have.
      } catch (err) {
        if (closed) return;
        if (skipWait) {                    // we cancelled it on purpose: poll again at once
          skipWait = false;
          return;
        }
        // Network problem: show offline, wait a bit (longer each time), then try again.
        wasOnline = false;
        setStatus('offline');
        await sleep(retryDelay);
        wakeUp = null;
        retryDelay = Math.min(retryDelay * 2, 5000);
      } finally {
        clearTimeout(timer);
      }
    }

    // Send a chat message with its own HTTP request.
    // If the network fails, it stays in the outbox and is resent after the next good poll.
    async function transmit(req) {
      try {
        const res = await fetch('/api/lp/send', {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
        });
        const answer = await res.json();   // {type:'sent',...} or {type:'error',...}
        if (answer.type === 'sent') gotSent(answer);
        else gotError(answer);
      } catch {
        // network problem: nothing to do, the outbox keeps the message
      }
    }

    // Reconnect right now (network came back, or the page is visible again).
    function reconnectNow() {
      if (closed) return;
      retryDelay = 1000;
      if (wakeUp) {
        wakeUp();                          // we were waiting after an error: stop waiting
      } else if (controller) {
        skipWait = true;                   // a poll is waiting: cancel it and start a fresh one
        controller.abort();
      }
    }

    // Measure one round trip with GET /api/lp/ping. Gives the time in ms.
    async function ping() {
      const start = performance.now();
      const res = await fetch('/api/lp/ping?t=' + Date.now(), { headers: authHeaders, cache: 'no-store' });
      if (!res.ok) throw new Error('ping failed');
      await res.json();
      return performance.now() - start;
    }

    // Stop for good (logout or protocol switch).
    function close() {
      closed = true;
      if (wakeUp) wakeUp();
      if (controller) controller.abort();
    }

    loop();   // start polling straight away
    return { transmit, reconnectNow, ping, close };
  }

  // The only name this file puts on the page.
  window.Transport = { create };

})();