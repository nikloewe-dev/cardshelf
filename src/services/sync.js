// Optional sync through your own Supabase project (see README.md, "Sync").
// Only the sign-in token is kept on the device, never the password.
// Global: Sync. Uses: Store. Server side: supabase/setup.sql
'use strict';
const Sync = (() => {
  const KEY = 'cardshelf-sync';
  const TABLE = '/rest/v1/records';
  let config = null;
  let running = null;
  let timer;
  // state: off, busy, ok, offline, paused, waking, signin (sign in again) or error
  const status = { state: 'off', message: '' };
  const WAKE_TIME = 600000, WAKE_STEP = 20000;
  let wakeUntil = 0, wakeTimer;
  let onStatus = () => {};
  let onData = () => {};

  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  const save = () => {
    try {
      if (config) localStorage.setItem(KEY, JSON.stringify(config));
      else localStorage.removeItem(KEY);
    } catch { /* stays signed in until the app is closed */ }
  };

  function report(state, message) {
    Object.assign(status, { state, message });
    onStatus(status);
  }

  const failure = (state, message) => Object.assign(new Error(message), { state });
  // The id of a project hosted by Supabase, also part of its dashboard address.
  const project = (url) => url?.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co$/)?.[1];

  // Why did a request get no answer at all? The address of a paused project does not
  // exist any more, which looks like having no internet. So ask supabase.com as well.
  async function silence() {
    const offline = failure('offline', 'No internet connection.');
    if (!navigator.onLine) return offline;
    if (!project(config?.url)) return failure('error', 'Sync server not reachable.');
    try {
      await fetch('https://supabase.com/favicon.ico', { mode: 'no-cors', cache: 'no-store' });
    } catch {
      return offline;
    }
    return failure('paused', 'The project does not answer. It is probably paused.');
  }

  async function call(url, options) {
    let res;
    try {
      res = await fetch(url, options);
    } catch {
      throw await silence();
    }
    if (res.status === 540) throw failure('paused', 'The project is paused.');
    const text = await res.text();
    let json = null, readable = true;
    try { json = text ? JSON.parse(text) : null; } catch { readable = false; }
    if (!res.ok) {
      const error = new Error(json?.error_description || json?.msg || json?.message || `Sync error ${res.status}.`);
      error.status = res.status;
      throw error;
    }
    if (!readable) throw new Error('Unexpected answer from the sync server. Check the project URL.');
    return json;
  }

  const auth = (grant, body) => call(`${config.url}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  function keep(session) {
    config.token = session.access_token;
    config.refresh = session.refresh_token;
    config.expires = Date.now() + (session.expires_in - 60) * 1000;
    config.user = session.user.id;
    config.email = session.user.email;
    save();
  }

  const headers = (extra) => ({ apikey: config.key, Authorization: `Bearer ${config.token}`, ...extra });
  // The server keeps the higher stamp: a card without mana value (from an earlier
  // version) never replaces one that has it.
  const stamp = (name, row) => (name === 'prices' ? row.fetchedAt : name === 'cards' ? (row.cmc == null ? 1 : 2) : row.updatedAt);
  const cursorKey = () => `cursor|${config.url}|${config.user}`;
  const lastKey = () => `synced|${config.url}|${config.user}`; // time of the last complete sync

  async function pull() {
    const previous = Store.data.meta.get(cursorKey())?.value;
    // One minute of overlap, so rows written while we read are not missed.
    const since = previous ? new Date(Date.parse(previous) - 60000).toISOString() : '1970-01-01T00:00:00Z';
    let newest = previous;
    // Each page starts after the last row of the one before. Counting rows instead
    // would skip some when another device writes while we read.
    for (let after = since; ;) {
      const query = new URLSearchParams({ select: 'kind,id,data,server_at', server_at: `gt.${after}`, order: 'server_at.asc,kind.asc,id.asc', limit: 1000 });
      const rows = await call(`${config.url}${TABLE}?${query}`, { headers: headers() });
      const incoming = Object.fromEntries(Store.SYNCED.map((name) => [name, []]));
      for (const r of rows) {
        if (incoming[r.kind] && Store.valid[r.kind](r.data)) incoming[r.kind].push(r.data);
      }
      await Store.merge(incoming, { remote: true });
      if (rows.length) newest = after = rows.at(-1).server_at;
      if (rows.length < 1000) break;
    }
    await Store.put('meta', [{ key: cursorKey(), value: newest || '1970-01-01T00:00:00Z' }]);
  }

  async function push() {
    const marks = [...Store.data.dirty.values()];
    for (let i = 0; i < marks.length; i += 500) {
      const batch = marks.slice(i, i + 500).map((mark) => ({ mark, row: Store.data[mark.name].get(mark.id) }));
      const body = batch.filter((b) => b.row).map((b) => ({ kind: b.mark.name, id: b.mark.id, updated_at: stamp(b.mark.name, b.row), data: b.row }));
      if (body.length) {
        await call(`${config.url}${TABLE}?on_conflict=user_id,kind,id`, {
          method: 'POST',
          headers: headers({ 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }),
          body: JSON.stringify(body),
        });
      }
      // A record changed during the upload stays marked.
      await Store.clearDirty(batch.filter((b) => Store.data[b.mark.name].get(b.mark.id) === b.row).map((b) => b.mark));
    }
  }

  async function run() {
    const session = config; // changes if the user disconnects while we work
    clearTimeout(wakeTimer);
    if (Date.now() < wakeUntil) report('waking', '');
    else report('busy', '');
    try {
      await Store.reload(); // another tab may have written
      // Another tab may also have renewed the sign-in; an old token would be refused.
      const saved = read();
      if (config && saved?.url === config.url && saved.user === config.user && saved.refresh !== config.refresh) Object.assign(config, saved);
      if (Date.now() > config.expires) keep(await auth('refresh_token', { refresh_token: config.refresh }));
      // First contact with this account: upload everything this device has.
      if (!Store.data.meta.get(cursorKey())?.value) await Store.markAllDirty();
      await pull();
      await push();
      await Store.put('meta', [{ key: lastKey(), value: Date.now() }]);
      if (config !== session) return false;
      wakeUntil = 0;
      report('ok', '');
      onData();
      return true;
    } catch (error) {
      if (config !== session) return false; // disconnected: nothing to report
      const refused = error.status === 400 && /refresh token/i.test(error.message);
      if (error.status === 401 || refused) config.expires = 0;
      if (refused) wakeUntil = 0;
      // While a project starts, it gives all kinds of errors.
      if (Date.now() < wakeUntil) {
        report('waking', '');
        wakeTimer = setTimeout(now, WAKE_STEP);
      } else report(refused ? 'signin' : error.state || 'error', error.message);
      return false;
    }
  }

  // Runs one sync at a time and resolves to true on success.
  function now() {
    if (!config?.refresh) return Promise.resolve(false);
    running ||= run().finally(() => { running = null; });
    return running;
  }

  // The user is resuming the project on supabase.com (only the owner can, signed in
  // there): look every 20 seconds, for 10 minutes, until it answers.
  function wake() {
    if (!config?.refresh) return;
    wakeUntil = Date.now() + WAKE_TIME;
    report('waking', '');
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(now, WAKE_STEP);
  }

  const later = () => {
    if (!config?.refresh) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (running) await running;
      now();
    }, 3000);
  };

  async function connect(url, key, email, password) {
    url = url.trim().replace(/\/(rest\/v1\/?)?$/, '');
    if (!/^https:\/\/[^/]+$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) {
      throw new Error('The project URL looks like https://abc123.supabase.co');
    }
    config = { url, key: key.trim() };
    try {
      keep(await auth('password', { email: email.trim(), password }));
    } catch (error) {
      config = null;
      throw error;
    }
    await running; // a sync of the previous sign-in may still be ending
    // Compare everything again: changes made while signed in elsewhere were not sent here.
    // The server ignores whatever is older than its own copy.
    await Store.put('meta', [{ key: cursorKey(), value: null }]);
    return now();
  }

  function disconnect() {
    config = null;
    stopTimers();
    save();
    report('off', '');
  }

  function stopTimers() {
    clearTimeout(timer);
    clearTimeout(wakeTimer);
    wakeUntil = 0;
  }

  function init(callbacks) {
    ({ onStatus, onData } = callbacks);
    config = read();
    Store.onChange(later);
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (Date.now() - last > 60000 || Date.now() < wakeUntil)) { last = Date.now(); now(); }
    });
    window.addEventListener('online', now);
    window.addEventListener('offline', () => { if (config?.refresh && !running) report('offline', 'No internet connection.'); });
    // Disconnected in another tab: this one must not write the sign-in back.
    window.addEventListener('storage', (event) => {
      if (event.key !== KEY || event.newValue || !config) return;
      config = null;
      stopTimers();
      report('off', '');
    });
    if (config?.refresh) now();
    else report('off', '');
  }

  return {
    init, now, connect, disconnect, wake, status,
    get config() { return config; },
    get connected() { return Boolean(config?.refresh); },
    get last() { return config && Store.data.meta.get(lastKey())?.value; },
    get dashboard() { return `https://supabase.com/dashboard${project(config?.url) ? `/project/${project(config.url)}` : ''}`; },
  };
})();
