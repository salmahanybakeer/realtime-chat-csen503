## 4. Additional Features


### Feature 1: Registration and persistent storage


**What it does**

- Anyone can create an account with a username (3 to 20 letters, digits or underscores) and a password (4 to 100 characters), and then log in from any phone or browser.
- Every message is kept on disk. If you log in on a second device you see your whole history, and if the server is restarted nothing is lost.

**How it works**

- Everything lives in one SQLite file in WAL mode. When a message is sent, we add one row to each recipient's **inbox** and one to the sender's own inbox, so every device just asks for "my rows after number N".
- The message is written to the database **before** the server tells the sender it was sent. That one rule is why a crash or restart cannot lose an accepted message.
- A **UNIQUE(owner, sender, msg_id)** rule in the table means a resent message cannot be stored twice. The server simply answers with the original sequence number.
- Passwords are never saved. We store a **scrypt** hash made with a random 16-byte salt, and we compare hashes with a constant-time function so timing leaks nothing.
- A successful login returns a random 24-byte token, which the phone sends with every request. A wrong username and a wrong password get the same error, so nobody can find out which names exist.
- All SQL uses **?** placeholders. This blocks SQL injection and lets quotes, Arabic text and any other characters be stored safely.

**Known limits**

- There is no password reset, tokens never expire, and messages are stored unencrypted on the laptop.
- It runs on a single server, and the inbox only grows because nothing is ever deleted.

### Feature 2: Group chat


**What it does**

- Any user can create a group with a name (1 to 40 characters) and at least three members, counting themselves.
- Every member gets each group message, and group messages never show up inside one-to-one chats.

**How it works**

- The main design choice was to give each member their own inbox copy. A group message is just several ordinary messages, one per member, so we needed no separate delivery system.
- A member who is offline still gets their copy saved. When they reconnect, the normal sync hands it over by sequence number, and the UNIQUE rule guarantees they receive it exactly once.
- Membership is checked on every send, not only when the group is created, so someone outside the group is rejected with **not_member**.
- The group and its member list are saved in a single database transaction. If anything fails halfway, it is rolled back and no half-made group is left behind.

**Known limits**

- You cannot leave, rename or edit a group, there are no admins, and the member list is fixed once the group is created.
