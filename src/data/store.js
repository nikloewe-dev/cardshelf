// Local database (IndexedDB). Every record carries a timestamp so that
// devices can be merged without fetching anything again.
// Global: Store. Uses no other module. Data model: docs/data-model.md
'use strict';
const Store = (() => {
  const keys = { entries: 'uid', cards: 'id', prices: 'id', decks: 'id', folders: 'id', meta: 'key', dirty: 'key' };
  const data = Object.fromEntries(Object.keys(keys).map((name) => [name, new Map()]));
  const SYNCED = ['entries', 'cards', 'prices', 'decks', 'folders'];
  const listeners = [];
  let db, deviceId;

  const wrap = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  async function load(name) {
    const rows = await wrap(db.transaction(name).objectStore(name).getAll());
    data[name] = new Map(rows.map((row) => [row[keys[name]], row]));
  }

  async function open() {
    const req = indexedDB.open('cardshelf', 3);
    req.onupgradeneeded = ({ oldVersion }) => {
      for (const [name, keyPath] of Object.entries(keys)) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath });
      }
      // Version 2 skipped folders made on other devices while syncing: read everything once more.
      if (oldVersion === 2) {
        const walk = req.transaction.objectStore('meta').openCursor(IDBKeyRange.bound('cursor|', 'cursor|\uffff'));
        walk.onsuccess = () => { if (walk.result) { walk.result.delete(); walk.result.continue(); } };
      }
    };
    db = await wrap(req);
    db.onversionchange = () => db.close();
    for (const name of Object.keys(keys)) await load(name);
    // Stays on this device (meta is neither synced nor in the backup).
    deviceId = data.meta.get('device')?.value;
    if (!deviceId) {
      deviceId = Math.random().toString(36).slice(2, 12);
      await put('meta', [{ key: 'device', value: deviceId }]);
    }
  }

  const reload = async () => { for (const name of Object.keys(keys)) await load(name); };

  // remote = true: the rows came from the server and need no upload.
  function put(name, rows, { remote = false } = {}) {
    if (!rows.length) return Promise.resolve();
    const mark = !remote && SYNCED.includes(name);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(mark ? [name, 'dirty'] : [name], 'readwrite');
      const marks = [];
      const token = Math.random(); // tells this change from an earlier one of the same record
      for (const row of rows) {
        tx.objectStore(name).put(row);
        if (mark) {
          const id = row[keys[name]];
          marks.push({ key: `${name}|${id}`, name, id, token });
          tx.objectStore('dirty').put(marks.at(-1));
        }
      }
      tx.oncomplete = () => {
        for (const row of rows) data[name].set(row[keys[name]], row);
        for (const m of marks) data.dirty.set(m.key, m);
        if (mark) listeners.forEach((fn) => fn());
        resolve();
      };
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  function clearDirty(marks) {
    if (!marks.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('dirty', 'readwrite');
      const store = tx.objectStore('dirty');
      const removed = [];
      for (const m of marks) {
        const req = store.get(m.key);
        // A record changed again in the meantime has a new mark, which stays.
        req.onsuccess = () => {
          if (req.result?.token !== m.token) return;
          store.delete(m.key);
          removed.push(m.key);
        };
      }
      tx.oncomplete = () => { for (const key of removed) data.dirty.delete(key); resolve(); };
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  const markAllDirty = async () => {
    const marks = SYNCED.flatMap((name) => [...data[name].keys()].map((id) => ({ key: `${name}|${id}`, name, id })));
    await put('dirty', marks);
  };

  const day = (time) => {
    const d = new Date(time);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  // Combines two price records: newest values win, history is joined by day.
  function mergePrice(a, b) {
    if (!a) return b;
    const [older, newer] = a.fetchedAt <= b.fetchedAt ? [a, b] : [b, a];
    const days = new Map();
    for (const h of [...older.history, ...newer.history]) days.set(h.d, h);
    const joined = { ...newer, history: [...days.values()].sort((x, y) => x.d.localeCompare(y.d)) };
    if (older.substitute) joined.substitute = true; // see Decks: price of another printing
    return joined;
  }

  // Quantities are kept per device (parts: device -> [amount, time]), so that
  // changes made on two devices before a sync add up. qty is their sum.
  const shown = (e) => (!e || e.deleted ? 0 : e.qty);
  const sum = (parts) => Object.values(parts).reduce((s, p) => s + p?.[0], 0);
  // Rows without usable parts (written by an earlier version) are one common share.
  function partsOf(e) {
    if (!e) return {};
    if (e.parts && Math.max(0, sum(e.parts)) === shown(e)) return e.parts;
    return { _: [shown(e), e.updatedAt] };
  }

  // "row" with a new quantity: the difference to the others goes into our share.
  function withQty(current, row, qty) {
    const { [deviceId]: own, ...others } = partsOf(current);
    const time = Math.max(Date.now(), (current?.updatedAt || 0) + 1, (own?.[1] || 0) + 1);
    const parts = { ...others, [deviceId]: [qty - sum(others), time] };
    return { ...row, parts, qty, deleted: qty <= 0, updatedAt: time };
  }

  // Two versions of one entry: every device's latest share counts.
  function mergeEntry(mine, theirs) {
    if (!mine) return theirs;
    const newer = theirs.updatedAt >= mine.updatedAt ? theirs : mine;
    if (!mine.parts && !theirs.parts) return newer;
    const parts = { ...partsOf(mine) };
    for (const [id, part] of Object.entries(partsOf(theirs))) {
      if (!parts[id] || part[1] > parts[id][1]) parts[id] = part;
    }
    const qty = Math.max(0, sum(parts));
    return { ...newer, parts, qty, deleted: qty === 0 };
  }

  function priceRecord(id, eur, eurFoil, fetchedAt) {
    return { id, eur, eurFoil, fetchedAt, history: [{ d: day(fetchedAt), eur, eurFoil }] };
  }

  // Equal content, whatever the order of the fields (the server reorders them).
  const canonical = (value) => JSON.stringify(value, (k, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort()) : v));
  const same = (a, b) => canonical(a) === canonical(b);

  async function saveFetched(list) {
    // Fields the new version lacks are kept (the scan list may hold cards of an earlier version).
    const cards = list.map((x) => ({ ...data.cards.get(x.card.id), ...x.card })).filter((c) => !same(data.cards.get(c.id), c));
    await put('cards', cards);
    await put('prices', list.map((x) => mergePrice(data.prices.get(x.card.id), x.price)));
  }

  const entryId = (e) => [e.cardId, e.finish, e.condition, e.language, e.purchasePrice ?? '', e.currency ?? '']
    .concat(e.binder ? [e.binder] : []).join('|');

  // "also": further entry rows to write in the same transaction.
  async function addEntries(items, also = []) {
    const changed = new Map();
    const now = Date.now();
    for (const item of items) {
      const uid = entryId(item);
      const old = changed.get(uid) || data.entries.get(uid);
      const alive = old && !old.deleted;
      const row = { ...item, uid, addedAt: alive ? old.addedAt : item.addedAt ?? now };
      changed.set(uid, withQty(old, row, shown(old) + item.qty));
    }
    await put('entries', [...also, ...changed.values()]);
  }

  // "old" is the entry as it was shown; a sync may have changed it since then.
  const latest = (old) => data.entries.get(old.uid) || old;

  function removeEntry(old) {
    const current = latest(old);
    return put('entries', [withQty(current, current, 0)]);
  }

  async function replaceEntry(old, next) {
    if (next.qty <= 0) return removeEntry(old);
    const current = latest(old);
    if (entryId(next) === old.uid) {
      const change = next.qty - old.qty;
      if (!change) return;
      return put('entries', [withQty(current, { ...current, ...next }, Math.max(0, shown(current) + change))]);
    }
    // One transaction, so the card cannot get lost halfway. Editing is not adding.
    // Copies that arrived meanwhile stay where they are.
    const rest = Math.max(0, shown(current) - old.qty);
    await addEntries([{ ...next, addedAt: old.addedAt }], [withQty(current, current, rest)]);
  }

  // Moves copies to other places. moves: [{ uid, qty, binder }]. Returns the rows to
  // write and the moves that would undo it. A second move sees the result of the first.
  function planMoves(moves) {
    const rows = new Map(), back = [];
    const now = (uid) => rows.get(uid) || data.entries.get(uid);
    for (const { uid, qty, binder } of moves) {
      const from = now(uid);
      const count = Math.min(qty, shown(from));
      if (!(count > 0)) continue;
      const target = { ...from, binder };
      target.uid = entryId(target);
      if (target.uid === uid) continue;
      rows.set(uid, withQty(from, from, shown(from) - count));
      const old = now(target.uid);
      if (shown(old)) target.addedAt = old.addedAt;
      rows.set(target.uid, withQty(old, target, shown(old) + count));
      back.unshift({ uid: target.uid, qty: count, binder: from.binder || '' });
    }
    return { rows: [...rows.values()], back };
  }

  async function moveEntries(moves) {
    const { rows, back } = planMoves(moves);
    await put('entries', rows);
    return back;
  }

  const entries = () => [...data.entries.values()].filter((e) => !e.deleted);
  const decks = () => [...data.decks.values()].filter((d) => !d.deleted);

  // Rows from a backup or from the server. Entry quantities are combined,
  // price histories joined; otherwise the newer version of a record wins.
  async function merge(incoming, options) {
    // Cards do not change, but one side may lack fields that were added later.
    await put('cards', (incoming.cards || []).map((c) => ({ ...c, ...data.cards.get(c.id) })).filter((c) => !same(c, data.cards.get(c.id))), options);
    const combined = [], ahead = [];
    for (const e of incoming.entries || []) {
      const mine = data.entries.get(e.uid);
      const joined = mergeEntry(mine, e);
      // If this device knows something the server lacks, send it back.
      if (options?.remote && joined.parts && !same(joined, e)) ahead.push(joined);
      else if (!same(joined, mine)) combined.push(joined);
    }
    await put('entries', combined, options);
    await put('entries', ahead);
    for (const name of ['decks', 'folders']) {
      await put(name, (incoming[name] || []).filter((d) => !(data[name].get(d.id)?.updatedAt >= d.updatedAt)), options);
    }
    const changed = [], extended = [];
    for (const p of incoming.prices || []) {
      const mine = data.prices.get(p.id);
      const joined = mergePrice(mine, p);
      if (same(joined, mine)) continue;
      // If this device knew history the other side lacks, send it back.
      (options?.remote && joined.history.length > p.history.length ? extended : changed).push(joined);
    }
    await put('prices', changed, options);
    await put('prices', extended);
  }

  const valid = {
    entries: (e) => e && typeof e.uid === 'string' && Number.isFinite(e.qty),
    cards: (c) => c && typeof c.id === 'string' && typeof c.name === 'string',
    prices: (p) => p && typeof p.id === 'string' && Array.isArray(p.history),
    decks: (d) => d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.text === 'string',
    folders: (f) => f && typeof f.id === 'string' && typeof f.name === 'string' && ['folder', 'bundle'].includes(f.kind),
  };

  const backup = () => ({
    app: 'cardshelf', version: 1, savedAt: Date.now(),
    ...Object.fromEntries(SYNCED.map((name) => [name, [...data[name].values()]])),
  });

  async function restore(file) {
    const ok = file && file.app === 'cardshelf' && file.version === 1
      && SYNCED.every((name) => (['decks', 'folders'].includes(name) && !file[name]) || (Array.isArray(file[name]) && file[name].every(valid[name])));
    if (!ok) throw new Error('This is not a Cardshelf backup file.');
    await merge(file);
  }

  return {
    open, reload, data, entries, decks, put, addEntries, removeEntry, replaceEntry, moveEntries, planMoves, saveFetched, priceRecord,
    backup, restore, merge, mergePrice, mergeEntry, entryId, valid, clearDirty, markAllDirty, day, keys, SYNCED,
    onChange: (fn) => listeners.push(fn),
  };
})();
