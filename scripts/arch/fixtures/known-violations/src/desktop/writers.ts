export function session(host) {
  const store = host.workspace.runtime.store;
  const previous = store.get('desktop-face-session', 'id');
  store.put('desktop-face-session', 'id', previous);
}
