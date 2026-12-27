// Run before the client router can replace the address.
(() => {
  const match = /^#write=([\w-]{43})$/.exec(location.hash);
  const read = location.hash === '#read';
  if (read || match) history.replaceState(history.state, '', location.pathname + location.search);
  try {
    if (read) localStorage.removeItem('boardwalk.writeKey');
    if (match) localStorage.setItem('boardwalk.writeKey', match[1]);
    if (localStorage.getItem('boardwalk.writeKey')) return;
  } catch {
    // Storage may be disabled or full. Leave the board available for reading.
  }
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  message.textContent = match
    ? 'This browser could not save the write key. Read only. Allow local storage and open a new write link.'
    : 'Read only. Open a write link to reply.';
  document.addEventListener('DOMContentLoaded', () => document.body.prepend(message));
})();
