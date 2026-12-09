/*
 * auth-ui.js  --  login / register screen (owner: Member 4)
 *
 * What it does: draws a username field, a password field and two buttons
 * (Log in, Register) inside a container element. Uses createElement only,
 * never innerHTML. On success it calls onLoggedIn({token, username}).
 *
 * Exports (global): AuthUI.mount(containerEl, onLoggedIn)
 */
const AuthUI = (function () {
  // Creates an element with optional class and text (textContent is always safe).
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // Draws the form inside `container` and wires up the buttons.
  function mount(container, onLoggedIn) {
    container.replaceChildren(); // clear old content

    const title = el('h2', 'auth-title', 'Real-Time Chat');
    const username = el('input', 'auth-input');
    username.type = 'text';
    username.placeholder = 'Username';
    username.autocomplete = 'username';
    username.autocapitalize = 'none';
    username.maxLength = 20;

    const password = el('input', 'auth-input');
    password.type = 'password';
    password.placeholder = 'Password';
    password.autocomplete = 'current-password';
    password.maxLength = 100;

    const error = el('div', 'auth-error');
    error.style.color = 'red';
    error.style.minHeight = '1.2em';

    const loginBtn = el('button', 'auth-button', 'Log in');
    loginBtn.type = 'button';
    const registerBtn = el('button', 'auth-button', 'Register');
    registerBtn.type = 'button';

    // Disables the buttons while a request is running (stops double clicks).
    function setBusy(busy) {
      loginBtn.disabled = busy;
      registerBtn.disabled = busy;
    }

    // Shows a red error message under the fields.
    function showError(err) {
      error.textContent = err && err.message ? err.message : 'Something went wrong';
    }

    // Logs in with the typed values; on success hands the result to the app.
    async function doLogin() {
      error.textContent = '';
      setBusy(true);
      try {
        const result = await API.login(username.value, password.value);
        onLoggedIn({ token: result.token, username: result.username });
      } catch (err) {
        showError(err);
      } finally {
        setBusy(false);
      }
    }

    // Registers, then logs in automatically with the same details.
    async function doRegister() {
      error.textContent = '';
      setBusy(true);
      try {
        await API.register(username.value, password.value);
        const result = await API.login(username.value, password.value);
        onLoggedIn({ token: result.token, username: result.username });
      } catch (err) {
        showError(err);
      } finally {
        setBusy(false);
      }
    }

    loginBtn.addEventListener('click', doLogin);
    registerBtn.addEventListener('click', doRegister);
    // Pressing Enter in the password box logs in.
    password.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doLogin();
    });

    container.append(title, username, password, error, loginBtn, registerBtn);
  }

  return { mount };
})();
