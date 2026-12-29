// Where the cards are: folders (one level of subfolders), bundles and decks.
// An entry holds the id of its place in "binder". The folder record holds name and
// parent, so renaming or moving a folder changes one record and none of its cards.
// Global: Places. Uses: Store. Data model: docs/data-model.md
'use strict';
const Places = (() => {
  const DECK = 'deck:'; // "deck:<id>" in "binder": the copy is in that deck
  const SEPARATOR = ' / ';
  const raw = (id) => Store.data.folders.get(id);
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  // Binders of earlier versions have no record until adopt(): the id is their name.
  const isFolder = (id) => Boolean(id) && (raw(id) ? !raw(id).deleted && raw(id).kind === 'folder' : !id.startsWith(DECK));

  // Changes made on two devices could nest too deep or in a circle: then it is shown at the top.
  function parentOf(record) {
    if (!isFolder(record.parent) || record.parent === record.id) return '';
    return record.kind === 'folder' && isFolder(raw(record.parent)?.parent) ? '' : record.parent;
  }

  // { id, kind: 'folder' | 'bundle' | 'deck', name, parent }, or null if there is no such place.
  function get(id) {
    if (!id) return null;
    if (id.startsWith(DECK)) {
      const deck = Store.data.decks.get(id.slice(DECK.length));
      return deck && !deck.deleted ? { id, kind: 'deck', name: deck.name, parent: '' } : null;
    }
    const record = raw(id);
    if (!record) return { id, kind: 'folder', name: id, parent: '' };
    return record.deleted ? null : { ...record, parent: parentOf(record) };
  }

  // The id of the place an entry is in, '' for none. A card that arrived by sync in a
  // folder deleted meanwhile counts for the folder above it.
  function of(entry) {
    let id = entry.binder || '';
    for (let step = 0; id && step < 4; step++) {
      if (get(id)) return id;
      id = raw(id)?.parent || '';
    }
    return '';
  }

  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

  // Folders and bundles, without decks.
  function all() {
    const ids = new Set(Store.data.folders.keys());
    for (const e of Store.entries()) ids.add(of(e));
    for (const f of Store.data.folders.values()) if (!f.deleted) ids.add(f.parent);
    return [...ids].map((id) => get(id)).filter((p) => p && p.kind !== 'deck').sort(byName);
  }
  const decks = () => Store.decks().map((d) => get(DECK + d.id)).sort(byName);

  // The place itself and everything in it.
  function inside(id, places = all()) {
    const ids = new Set([id]);
    for (let step = 0; step < 2; step++) for (const p of places) if (ids.has(p.parent)) ids.add(p.id);
    return ids;
  }

  // "Trade / Rares", also used in CSV files.
  function label(id) {
    const place = get(id);
    if (!place) return '';
    if (place.kind === 'deck') return `Deck: ${place.name}`;
    return place.parent ? `${label(place.parent)}${SEPARATOR}${place.name}` : place.name;
  }

  const save = (record) => {
    const { id, kind, name, parent } = record;
    const updatedAt = Math.max(Date.now(), (raw(id)?.updatedAt || 0) + 1);
    return Store.put('folders', [{ id, kind, name, parent, deleted: Boolean(record.deleted), updatedAt }]);
  };

  // May "place" be put into the folder "parent" ('' = top level)?
  function fits(place, parent, places = all()) {
    if (!parent) return true;
    if (!isFolder(parent) || parent === place.id) return false;
    if (place.kind === 'bundle') return true;
    const hasSubfolders = Boolean(place.id) && places.some((p) => p.kind === 'folder' && p.parent === place.id);
    return !get(parent).parent && !hasSubfolders;
  }

  function check(place) {
    if (!place.name) throw new Error('Please type a name.');
    const places = all();
    if (!fits(place, place.parent, places)) throw new Error('Folders can only have one level of subfolders.');
    // Bundles may share a name, for example several "Playset".
    if (place.kind === 'folder' && places.some((p) => p.kind === 'folder' && p.id !== place.id && p.parent === place.parent && same(p.name, place.name))) {
      throw new Error(`There is already a folder “${place.name}” here.`);
    }
  }

  // Returns the id. A folder at the top gets its name as id if it is free, so the same
  // folder made on two devices is one folder.
  async function create(name, { kind = 'folder', parent = '' } = {}) {
    name = name.trim();
    const place = { id: '', kind, name, parent };
    check(place);
    const free = kind === 'folder' && !parent && !raw(name) && !name.startsWith(DECK) && !/[|~]/.test(name);
    place.id = free ? name : `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await save(place);
    return place.id;
  }

  async function change(id, { name = get(id).name, parent = get(id).parent }) {
    const place = { ...get(id), name: name.trim(), parent };
    check(place);
    await save(place);
  }

  // Everything in it goes to the folder above, or to no folder.
  async function remove(id) {
    const { parent, ...place } = get(id);
    const cards = Store.entries().filter((e) => of(e) === id);
    const children = all().filter((p) => p.parent === id);
    await Store.moveEntries(cards.map((e) => ({ uid: e.uid, qty: e.qty, binder: parent })));
    for (const child of children) await save({ ...child, parent });
    await save({ ...place, parent, deleted: true });
  }

  // The place with this label; missing folders are created (CSV import).
  async function ensure(text) {
    text = text.trim();
    if (!text) return '';
    const found = [...all(), ...decks()].find((p) => same(label(p.id), text));
    if (found) return found.id;
    const cut = text.indexOf(SEPARATOR);
    if (cut < 1) return create(text);
    let parent = await ensure(text.slice(0, cut));
    if (!isFolder(parent)) parent = '';
    return create(text.slice(cut + SEPARATOR.length), { parent });
  }

  // Gives the binders of earlier versions a record, so they stay when they are empty.
  // The time 1 lets every real change win, whatever device it was made on.
  function adopt() {
    const names = new Set(Store.entries().map((e) => e.binder).filter((id) => id && !id.startsWith(DECK) && !raw(id)));
    return Store.put('folders', [...names].map((id) => ({ id, kind: 'folder', name: id, parent: '', deleted: false, updatedAt: 1 })));
  }

  return { get, of, all, decks, inside, label, fits, create, change, remove, ensure, adopt, deckPlace: (deckId) => DECK + deckId };
})();
