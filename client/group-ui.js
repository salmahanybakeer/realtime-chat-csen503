/*
 * group-ui.js  --  "New group" dialog (owner: Member 4)
 *
 * What it does: fills the <dialog id="group-dialog"> with a name field, one
 * checkbox per other user, and Create / Cancel buttons. Create stays disabled
 * until a name is typed and at least 2 others are ticked (3 members with you).
 *
 * Exports (global): GroupUI.open({token, me, users, onCreated(group)})
 */
const GroupUI = (function () {
  // Creates an element with optional class and text (textContent is always safe).
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // Builds the dialog content and shows it as a modal.
  function open({ token, me, users, onCreated }) {
    const dialog = document.getElementById('group-dialog');
    dialog.replaceChildren(); // clear old content

    const title = el('h3', 'group-title', 'New group');
    const nameInput = el('input', 'group-name');
    nameInput.type = 'text';
    nameInput.placeholder = 'Group name';
    nameInput.maxLength = 40;

    // One checkbox per user, except me (the creator is added automatically).
    const list = el('div', 'group-members');
    const boxes = [];
    for (const u of users.filter(name => name !== me)) {
      const label = el('label', 'group-member');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = u;
      label.append(box, document.createTextNode(' ' + u));
      list.append(label);
      boxes.push(box);
    }

    const error = el('div', 'group-error');
    error.style.color = 'red';
    error.style.minHeight = '1.2em';

    const createBtn = el('button', 'group-create', 'Create');
    createBtn.type = 'button';
    createBtn.disabled = true;
    const cancelBtn = el('button', 'group-cancel', 'Cancel');
    cancelBtn.type = 'button';

    // Enables Create only when the name is not empty and 2+ others are ticked.
    function refresh() {
      const ticked = boxes.filter(b => b.checked).length;
      createBtn.disabled = nameInput.value.trim().length === 0 || ticked < 2;
    }
    nameInput.addEventListener('input', refresh);
    boxes.forEach(b => b.addEventListener('change', refresh));

    // Sends the new group to the server; on success reports it and closes.
    async function create() {
      error.textContent = '';
      createBtn.disabled = true;
      try {
        const members = boxes.filter(b => b.checked).map(b => b.value);
        const group = await API.createGroup(token, nameInput.value.trim(), members);
        dialog.close();
        onCreated(group);
      } catch (err) {
        error.textContent = err.message;
        refresh();
      }
    }
    createBtn.addEventListener('click', create);
    cancelBtn.addEventListener('click', () => dialog.close());

    dialog.append(title, nameInput, list, error, createBtn, cancelBtn);
    dialog.showModal();
  }

  return { open };
})();
