# Real-Time Chat — CSEN 503 Networks Project (Winter 2026)

A real-time messaging app: one laptop runs the server, and each team member's phone is a client through a mobile web page. Phones and laptop share the same Wi-Fi or hotspot.

- One-to-one and group chat, with registration and login.
- Messages are saved in SQLite: nothing is lost if a phone goes offline or the server restarts.
- No message loss and no duplicates: sequence numbers, acks and message ids.
- Offline sync: a phone that comes back online gets its missed messages by itself, with no refresh.
- Two application-layer protocols, running at the same time:
  - **Protocol A:** WebSocket with a custom JSON format.
  - **Protocol B:** HTTP long-polling with the same JSON format.
- Live metrics page: active connections, messages and bytes per second, and average delivery time.

> **Team members:** read this README first, then your guide in `docs/guides/`. The guides contain the full contract (message formats, APIs, module exports) in Part A. Do not change names or formats without agreeing as a team.

## Team

| Member | Name | Part | Main files |
|---|---|---|---|
| 1 | Jannah Elassar | Server core + Protocol A (WebSocket), team lead | `server/index.js`, `config.js`, `hub.js`, `protocol.js`, `router.js`, `wsHandler.js` |
| 2 | Mariam | Protocol B (long-polling) + metrics + performance tests | `server/longPoll.js`, `server/metrics.js`, `client/metrics.*`, `tests/loadtest.js` |
| 3 | Salma | Phone web app (UI, transports, reconnect) | `client/index.html`, `style.css`, `util.js`, `transport.js`, `app.js` |
| 4 | Mostafa | Registration, database, group chat, README | `server/db.js`, `auth.js`, `groups.js`, `client/api.js`, `auth-ui.js`, `group-ui.js` |

## Requirements

- **Node.js 24 LTS or newer.** The project uses Node's built-in SQLite (`node:sqlite`). Check with `node -v`.
- Git, plus a laptop and phones on the same network.
- Phones need nothing installed. They only need a browser (Chrome or Safari).

## How to run

```bash
git clone https://github.com/salmahanybakeer/realtime-chat-csen503.git
cd realtime-chat-csen503
npm install
npm start
```

1. The terminal prints the laptop's address, such as `http://192.168.1.5:3000`, and a QR code.
2. On each phone, scan the QR code or type the address.
3. Register a user on each phone and log in.
4. On the laptop, open `http://localhost:3000/metrics.html` to see the live metrics.
5. To switch protocol, use the **Protocol** menu in the app (WebSocket or Long-polling). You don't need to restart anything.

### Windows notes

- If npm says "running scripts is disabled", run this once:
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  ```
- The first time you run `npm start`, allow Node.js through the firewall on private networks.

**Reset all data (testing only):** stop the server and delete the `data/` folder.

**Performance tests:**

```bash
npm run loadtest -- --protocol ws --clients 2 --messages 100 --size 100
```

See `docs/guides` (Member 2) for all the options.

## Project structure

```
realtime-chat-csen503/
├── package.json        dependencies (express, ws, qrcode-terminal) + start/loadtest scripts
├── .gitignore          ignores node_modules/ and data/*.db*
├── server/             Node.js server
│   ├── index.js        starts Express + HTTP server, prints URL and QR code
│   ├── config.js       all constants (port, timeouts, limits)
│   ├── hub.js          internal event bus between modules
│   ├── protocol.js     message types, validation, error codes
│   ├── router.js       protocol-independent core: send, fetch, presence
│   ├── wsHandler.js    Protocol A: WebSocket
│   ├── longPoll.js     Protocol B: HTTP long-polling
│   ├── metrics.js      live statistics + /api/metrics
│   ├── db.js           SQLite database (users, sessions, groups, inbox)
│   ├── auth.js         register, login, tokens
│   └── groups.js       group creation and recipients
├── client/             Mobile web app (plain HTML/CSS/JS, no build step)
│   ├── index.html, style.css, app.js        UI and state
│   ├── transport.js                         WebSocket + long-polling on the phone, reconnect, outbox
│   ├── api.js, auth-ui.js, group-ui.js      REST calls, login screen, group dialog
│   ├── util.js                              helpers
│   └── metrics.html, metrics-page.js        live metrics page
├── tests/loadtest.js   latency / loss / duplicate / scalability tests
├── docs/
│   ├── report.pdf      3-page design report
│   └── guides/         detailed guide for each member
└── data/               created at runtime (chat.db), not committed
```

## How it works

### Architecture

```
Phones (browser) ──WebSocket /ws──────────┐
                 ──HTTP long-poll /api/lp─┤
                 ──REST /api/*────────────┤
                                          ▼
              wsHandler.js          longPoll.js     (protocol adapters)
                    └──────► router.js ◄──────┘     (one shared core)
                             │     │     │
                     groups.js   db.js   metrics.js
```

Both protocols are thin adapters. All the real logic (validation, storage, routing, sequence numbers) lives in `router.js`, so both protocols behave the same.

Each user has an **inbox** in SQLite. Sending a message saves one copy for every recipient, plus one for the sender. A sender's other devices and their history see it too. Each saved copy gets an increasing number called **seq**. To deliver messages, the server answers one question: *"give me everything after seq N"*.

### Message flow

1. The phone creates a unique `id`, keeps the message in its outbox, and sends it.
2. The server validates it, works out the recipients (the user, or every group member), and saves one inbox row each. Only then does it reply `sent`, and the phone removes the message from its outbox.
3. Each online recipient receives it right away: by a push over WebSocket, or by its waiting long-poll returning.
4. The recipient shows the message, remembers the highest seq (`lastSeq`), and sends an `ack`.

### Reliability

| Requirement | How we meet it |
|---|---|
| No loss | Saved to the database before `sent`. Unconfirmed messages are resent from the outbox. Offline phones catch up from `lastSeq`. |
| No duplicates | Database rule `UNIQUE(owner, sender, msg_id)`, plus the phone ignores message ids it has already shown. |
| Offline sync | The phone reconnects by itself (browser `online` event, page visible again, or heartbeat timeout) and sends `lastSeq`. |
| Dead connections | WebSocket ping every 5 s; long-poll sessions expire 2 s after their last poll. Removed within 10 s, while other users keep chatting. |
| Special characters | Always `JSON.stringify` / `JSON.parse`, shown with `textContent` and `white-space: pre-wrap`. |

### Protocol A: WebSocket (`/ws`)

Each frame is one JSON object with a `type` field.

- **Phone → server:** `auth {token, lastSeq}`, `send {id, to, toType, text, sentAt}`, `ack {seq}`, `sync {lastSeq}`, `ping {t}`
- **Server → phone:** `auth_ok`, `auth_error`, `msg {seq, id, from, to, toType, text, sentAt, serverAt}`, `sent {id, seq, serverAt}`, `error {code, message, id}`, `presence {online}`, `group {group}`, `pong {t}`

### Protocol B: HTTP long-polling

- `POST /api/lp/send`: the body is the same `send` object. The reply is a `sent` or an `error`.
- `GET /api/lp/poll?after=<lastSeq>&cid=<clientId>`: the server answers at once if there are new messages. Otherwise it holds the request for up to 8 s. The reply is `{messages, online, groups}`.
- `GET /api/lp/ping?t=<ms>`: round-trip time test.

### How the two protocols differ

| | WebSocket | Long-polling |
|---|---|---|
| Connection | One TCP connection stays open, and both sides can send at any time | A new HTTP request for every send and every poll |
| Server → phone | Pushed instantly | Delivered when the waiting poll returns |
| Overhead | A few bytes of framing per message | Full HTTP headers on every request |
| Disconnect detection | Ping/pong heartbeat | No poll for more than 2 s |

### REST API

| Route | Purpose |
|---|---|
| `POST /api/register`, `POST /api/login` | Create an account / get a token |
| `GET /api/me`, `GET /api/users` | Who am I / all users |
| `GET /api/groups`, `POST /api/groups` | My groups / create a group (3 or more members) |
| `GET /api/metrics`, `GET /api/metrics/stream` | Metrics snapshot / live stream (Server-Sent Events) |

Protected routes need the header `Authorization: Bearer <token>`.

## Additional features

1. **Registration and persistent storage.** Passwords are hashed with scrypt and a random salt, and plain-text passwords are never stored. Users, sessions, groups and every message are kept in SQLite (`data/chat.db`). Logging in on a second device downloads the full history, and restarting the server loses no accepted message.
2. **Group chat.** Groups have 3 or more members. A group message is saved once per member, so an offline member receives each missed group message exactly once. Group messages only appear in the group's chat, never in one-to-one chats.

## Development workflow

- **Branches:** `m1-server-ws`, `m2-longpoll-metrics`, `m3-client`, `m4-auth-db-groups`. Merge into `main` through Pull Requests.
- **Pull before you start:** `git pull origin main`. Commit small and often, with clear messages such as `ws: resend outbox after reconnect`.
- **Only edit the files you own** (see the team table). Ask before changing someone else's file, or any shared format.
- **Comment your code:** a header comment at the top of every file (purpose, owner, exports), one line above every function, and notes on any tricky logic.

## Demo checklist

- [ ] Member 1 runs the laptop and leads the demo (5 minutes max). Every member has their own phone logged in and ready.
- [ ] Phone screen timeout set to 10 minutes or more. All devices are on the same hotspot, with client isolation off.
- [ ] `npm start`, all phones logged in, `metrics.html` open on the laptop.
- [ ] Test: airplane-mode sync, numbered messages, a special-character message, closing a tab, group chat, a server restart, and switching protocols.

## Troubleshooting

| Problem | Fix |
|---|---|
| Phone can't open the page | Same network? Using the laptop's IP, not `localhost`? Firewall allows Node? Hotspot client isolation off? |
| `node:sqlite` not found | Update Node.js to 24 or newer |
| npm blocked on Windows | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| Port 3000 in use | Close the other server, or run `PORT=3001 npm start` (PowerShell: `$env:PORT=3001; npm start`) |
