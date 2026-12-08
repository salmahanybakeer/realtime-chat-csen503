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

  // (WebSocket and long-polling parts go here, in the next steps.)

  // The only name this file puts on the page.
  window.Transport = { create };

})();