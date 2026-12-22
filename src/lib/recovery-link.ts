// Take the fragment out of browser history before Router, diagnostics or
// Supabase's automatic URL detection see a credential. Never accept URL sessions.
let pendingHash = '';
const isSetupPath = () => /^\/auth\/password\/setup\/?$/i.test(location.pathname);

export function captureRecoveryLink() {
  if (!isSetupPath()) return;
  const match = /^#token_hash=([a-zA-Z0-9_-]{32,256})$/.exec(location.hash);
  pendingHash = match?.[1] ?? '';
  history.replaceState(history.state, '', '/auth/password/setup');
}

export function takeRecoveryHash() {
  const value = pendingHash;
  pendingHash = '';
  return value;
}

// A second email link can replace only the fragment of an already-open setup
// page. Restart the page before Router processes the credential. The fragment
// is never sent with the HTTP request and the fresh bootstrap strips it again.
export function listenForRecoveryLinks() {
  let reloading = false;
  const restart = (event: Event) => {
    if (!isSetupPath() || !location.hash) return;
    event.stopImmediatePropagation();
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  window.addEventListener('popstate', restart, { capture: true });
  window.addEventListener('hashchange', restart, { capture: true });
}
