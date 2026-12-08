/*
 * api.js  --  REST helpers for the phone (owner: Member 4)
 *
 * What it does: wraps fetch() for our REST routes (register, login, users, groups).
 * Defines the global object API. Every function returns a Promise. On failure it
 * throws an Error whose .code is the server's code (or 'network') and whose
 * .message is readable text.
 *
 * Exports (global): API.register(u,p), API.login(u,p) -> {token, username},
 *   API.users(token) -> string[], API.groups(token) -> Group[],
 *   API.createGroup(token, name, members) -> Group
 */

// Sends one JSON request. Returns the parsed JSON body or throws an Error with .code.
async function call(method, url, body, token) {
  let res;
  try {
    res = await fetch(url, {
      method,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined, // never build JSON by hand
    });
  } catch (err) {
    // fetch() throws when the phone has no connection or the server is down.
    const e = new Error('Cannot reach the server. Check your connection.');
    e.code = 'network';
    throw e;
  }
  const data = await res.json().catch(() => ({})); // body may be empty or not JSON
  if (!res.ok) {
    const e = new Error(data.message || 'Request failed');
    e.code = data.code || 'server_error';
    throw e;
  }
  return data;
}

window.API = {
  register: (u, p) => call('POST', '/api/register', { username: u, password: p }),
  login: (u, p) => call('POST', '/api/login', { username: u, password: p }),
  users: (t) => call('GET', '/api/users', null, t).then(d => d.users),
  groups: (t) => call('GET', '/api/groups', null, t).then(d => d.groups),
  createGroup: (t, name, members) =>
    call('POST', '/api/groups', { name, members }, t).then(d => d.group),
};
