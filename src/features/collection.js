// Collection view: value panel, folders, filters, card tiles, selecting and moving
// cards, "Update prices".
// Global: Collection. Uses: Store, Places, Move, Scryfall, Sync, CardDialog, Stats.series, App
'use strict';
const Collection = (() => {
  const LOOSE = '~loose'; // the pretended folder with the cards that are in none
  let open = ''; // id of the open folder or bundle, LOOSE, or '' for everything
  let selected = null; // while selecting: Set of the keys of tiles
  let tiles = new Map(); // key -> { node, item } of the tiles on screen, in their order
  let lastKey = null; // for selecting a range with Shift
  let dragged = null; // what is being dragged onto a folder: { cards, bundles }

  // Change between the last two days on which prices were fetched.
  function trend(record, finish) {
    if (!record || record.history.length < 2) return null;
    const [a, b] = record.history.slice(-2).map((h) => priceOf(h, finish));
    if (a == null || b == null || a === b) return null;
    return el('span', { className: b > a ? 'up' : 'down', textContent: `${b > a ? '▲' : '▼'} ${euro(Math.abs(b - a))}` });
  }

  function rows() {
    return Store.entries().map((e) => {
      // Defaults for a card whose data is missing; without the id, saving it would lose the link.
      const card = { id: e.cardId, name: 'Unknown card', set: '', cn: '', ...Store.data.cards.get(e.cardId) };
      const record = Store.data.prices.get(e.cardId);
      const price = priceOf(record, e.finish);
      return { e, card, record, price, total: (price || 0) * e.qty, place: Places.of(e) };
    });
  }

  // After any change of stored data: totals, filters and cards.
  function render() {
    const all = rows();
    if (open && open !== LOOSE && !Places.get(open)) open = ''; // deleted, maybe on another device
    $('hero').hidden = !all.length || Boolean(open);
    $('collection-tools').hidden = !all.length;
    $('total-value').textContent = euro(all.reduce((s, r) => s + r.total, 0));
    $('total-cards').textContent = all.reduce((s, r) => s + r.e.qty, 0);
    $('total-different').textContent = `${new Set(all.map((r) => r.e.cardId)).size} different`;
    drawChart(Stats.series(all, 30));

    const times = all.map((r) => r.record?.fetchedAt).filter(Boolean);
    const unpriced = all.filter((r) => r.price == null).length;
    $('price-status').textContent = [
      times.length ? `Oldest price: ${new Date(Math.min(...times)).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : '',
      unpriced ? `${unpriced} ${unpriced === 1 ? 'entry' : 'entries'} without a euro price` : '',
    ].filter(Boolean).join(' · ');

    draw(all);
  }

  // ---- folders

  const worth = (list) => ({ count: list.reduce((s, r) => s + r.e.qty, 0), total: list.reduce((s, r) => s + r.total, 0) });
  const summary = ({ count, total }) => (count ? `${plural(count, 'card')} · ${euro(total)}` : 'Empty');
  // The most valuable cards first, for the pictures of folders and bundles.
  const best = (list) => [...list].sort((a, b) => (b.price || 0) - (a.price || 0));

  // The ids of all places that belong to what is shown as "id", null for everything.
  function scopeOf(id, places) {
    if (id === LOOSE) return new Set(['', ...places.filter((p) => p.kind === 'bundle' && !p.parent).map((p) => p.id)]);
    return id ? Places.inside(id, places) : null;
  }

  // Cards dropped on "node" go to the place "id".
  function dropTarget(node, id) {
    node.ondragover = (event) => {
      if (!dragged || dragged.bundles.includes(id) || (dragged.bundles.length && Places.get(id)?.kind === 'bundle')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      node.classList.add('drop');
    };
    node.ondragleave = () => node.classList.remove('drop');
    node.ondrop = (event) => {
      event.preventDefault();
      node.classList.remove('drop');
      const what = dragged;
      if (!what) return;
      select(false);
      Move.perform(id, what);
    };
  }

  function folderTile(id, name, list) {
    const [top] = best(list);
    const node = el('button', { type: 'button', className: 'folder', onclick: () => App.show('collection', id) },
      top ? art({ name: '', thumb: top.card.thumb }) : el('span', { className: 'no-art' }, icon('folder')),
      el('span', { className: 'name', textContent: name }),
      el('span', { className: 'meta', textContent: summary(worth(list)) }));
    dropTarget(node, id === LOOSE ? '' : id);
    return node;
  }

  // The heading of the open folder and the tiles of the folders in it.
  function drawFolders(all, places, filtering) {
    const place = open === LOOSE ? { name: 'No folder', kind: 'loose', parent: '' } : Places.get(open);
    $('place-head').hidden = !place;
    if (place) {
      const ids = scopeOf(open, places);
      const back = el('button', { type: 'button', className: 'square', onclick: () => App.show('collection', place.parent) }, icon('back'));
      back.setAttribute('aria-label', place.parent ? `Back to ${Places.get(place.parent).name}` : 'Back to all cards');
      const change = place.kind !== 'loose' && el('button', { type: 'button', className: 'square', title: place.kind === 'bundle' ? 'Change bundle' : 'Change folder', onclick: () => Move.edit(open, (parent) => App.show('collection', parent)) }, icon('settings'));
      if (change) change.setAttribute('aria-label', change.title);
      $('place-head').replaceChildren(...[back,
        el('div', {}, place.parent && el('span', { className: 'meta', textContent: Places.label(place.parent) }),
          el('h2', {}, icon(Move.ICONS[place.kind] || 'collection'), place.name),
          el('span', { className: 'meta', textContent: summary(worth(all.filter((r) => ids.has(r.place)))) })), change].filter(Boolean));
    }

    const parent = open === LOOSE ? null : open;
    const folders = places.filter((p) => p.kind === 'folder' && p.parent === parent);
    const mayAdd = !place || (place.kind === 'folder' && !place.parent);
    $('folders').hidden = filtering || !all.length || (!folders.length && !mayAdd);
    const tile = (id, name) => {
      const ids = scopeOf(id, places);
      return folderTile(id, name, all.filter((r) => ids.has(r.place)));
    };
    const nodes = folders.map((p) => tile(p.id, p.name));
    if (!open && folders.length) nodes.push(tile(LOOSE, 'No folder'));
    if (mayAdd) nodes.push(el('button', { type: 'button', className: 'folder add', onclick: () => Move.newFolder(open) }, el('span', { className: 'no-art' }, icon('plus')), el('span', { className: 'name', textContent: open ? 'New subfolder' : 'New folder' })));
    $('folders').replaceChildren(...nodes);
  }

  // Opens a folder or bundle ('' = all cards). Called by App for every change of the address.
  function show(id = '') {
    if (id !== open) select(false);
    open = id;
    render();
  }

  // The line in the value panel, and the change since the fetch before.
  function drawChart(points) {
    $('hero-chart').replaceChildren();
    $('total-change').replaceChildren();
    if (points.length < 2) return;
    const [last, now] = points.slice(-2);
    const change = Math.round((now.value - last.value) * 100) / 100;
    $('total-change').append(
      change ? el('span', { className: change > 0 ? 'up' : 'down', textContent: `${change > 0 ? '▲' : '▼'} ${euro(Math.abs(change))}` }) : 'No change',
      ` since ${last.d.split('-').reverse().join('.')}`);
    const time = (p) => Date.parse(p.d), values = points.map((p) => p.value);
    const from = time(points[0]), low = Math.min(...values), range = Math.max(...values) - low || 1;
    const line = points.map((p) => `${(time(p) - from) / (time(now) - from) * 100},${38 - (p.value - low) / range * 36}`).join(' ');
    $('hero-chart').append(svg('svg', { viewBox: '0 0 100 40', preserveAspectRatio: 'none' }, svg('polyline', { points: line })));
  }

  // ---- cards

  // Where a card is, unless that is the place that is open.
  function where(id) {
    if (!id || id === open) return null;
    const place = Places.get(id);
    return el('span', { className: 'where' }, icon(Move.ICONS[place.kind]), place.name);
  }

  function cardTile(r) {
    return el('button', { className: 'card', type: 'button' },
      art(r.card, r.e.finish, r.e.qty > 1 && el('span', { className: 'tag', textContent: `×${r.e.qty}` })),
      el('span', { className: 'name', textContent: r.card.name }),
      el('span', { className: 'meta' }, `${r.card.set.toUpperCase()} #${r.card.cn}${r.e.finish === 'nonfoil' ? '' : ` · ${FINISHES[r.e.finish]}`}`, where(r.place)),
      el('span', { className: 'price' }, el('b', { textContent: euro(r.price) }), trend(r.record, r.e.finish)));
  }

  function bundleTile(place, list) {
    const { count, total } = worth(list);
    const pictures = best(list).slice(0, 3).reverse();
    const node = el('button', { className: 'card bundle', type: 'button' },
      el('span', { className: 'art stack-art' }, ...(pictures.length ? pictures.map((r) => art(r.card, r.e.finish)) : [el('span', { className: 'noimg' })]),
        el('span', { className: 'tag' }, icon('bundle'), String(count))),
      el('span', { className: 'name', textContent: place.name }),
      el('span', { className: 'meta' }, 'Bundle', where(place.parent)),
      el('span', { className: 'price' }, el('b', { textContent: euro(total) })));
    dropTarget(node, place.id);
    return node;
  }

  // ---- filters

  const PILLS = ['rarity-filter', 'color-filter', 'mana-filter'];
  const TOP_MANA = 7; // the last choice is "7 or more"

  // Does a card pass the filters? null: yes as far as known, but its colors or mana
  // value are not stored (cards saved by earlier versions).
  function matches(card, { text = '', rarity = '', color = '', mana = '' }) {
    if (rarity && card.rarity !== rarity) return false;
    if (!`${card.name} ${card.set} ${card.setName || ''} ${card.type || ''}`.toLowerCase().includes(text)) return false;
    const { colors, cmc } = card;
    if (color && colors) {
      const fits = color === 'multi' ? colors.length > 1 : color === 'none' ? !colors.length : colors.includes(color);
      if (!fits) return false;
    }
    if (mana && cmc != null && Math.min(TOP_MANA, Math.floor(cmc)) !== Number(mana)) return false;
    return (color && !colors) || (mana && cmc == null) ? null : true;
  }

  // Cards the filters leave out because of missing data, and the button to get it.
  function drawMissing(count) {
    $('missing-data').hidden = !count;
    $('missing-text').textContent = `${plural(count, 'card')} left out: colors or mana value not stored yet.`;
  }

  async function loadMissing() {
    const button = $('load-missing');
    const ids = [...new Set(Store.entries().map((e) => e.cardId))].filter((id) => {
      const card = Store.data.cards.get(id);
      return !card?.colors || card.cmc == null;
    });
    button.disabled = true;
    try {
      const missing = await Scryfall.collection(ids.map((id) => ({ id })), async (list, done) => {
        await Store.saveFetched(list);
        button.textContent = `${done} / ${ids.length}`;
      });
      const loaded = ids.length - missing.length;
      toast(`Loaded data for ${plural(loaded, 'card')}.${missing.length ? ` ${missing.length} not found.` : ''}`);
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
      button.textContent = 'Load card data';
      App.refresh();
    }
  }

  // Everything below the value panel, for example after typing in the filter.
  function draw(all = rows()) {
    const [rarity, color, mana] = PILLS.map((id) => $(id).value);
    const text = $('filter').value.trim().toLowerCase();
    const filtering = Boolean(text || rarity || color || mana);
    const places = Places.all();
    drawFolders(all, places, filtering);

    // A bundle is one item, unless it is open or its cards are searched.
    const scope = scopeOf(open, places);
    const bundles = places.filter((p) => p.kind === 'bundle' && p.id !== open && (!scope || scope.has(p.id)));
    const bundled = new Map(bundles.map((p) => [p.id, []]));
    const items = [];
    let unknown = 0;
    for (const r of all) {
      if (scope && !scope.has(r.place)) continue;
      if (!filtering && bundled.has(r.place)) { bundled.get(r.place).push(r); continue; }
      const match = matches(r.card, { text, rarity, color, mana });
      if (match) items.push({ key: `c:${r.e.uid}`, r, name: r.card.name, total: r.total, added: r.e.addedAt, set: r.card.set, cn: r.card.cn });
      else if (match === null) unknown += r.e.qty;
    }
    drawMissing(unknown);
    if (!filtering) {
      for (const p of bundles) {
        const list = bundled.get(p.id);
        items.push({ key: `b:${p.id}`, bundle: p, list, name: p.name, total: worth(list).total, added: Math.max(0, ...list.map((r) => r.e.addedAt)), set: '', cn: '' });
      }
    }
    const sorters = {
      name: (a, b) => a.name.localeCompare(b.name),
      total: (a, b) => b.total - a.total,
      added: (a, b) => b.added - a.added,
      set: (a, b) => a.set.localeCompare(b.set) || a.cn.localeCompare(b.cn, undefined, { numeric: true }),
    };
    items.sort(sorters[$('sort').value]);

    for (const id of PILLS) $(id).classList.toggle('on', $(id).value !== '');
    $('filter-status').textContent = filtering && items.length ? summary(worth(items.map((i) => i.r))) : '';

    tiles = new Map(items.map((item) => [item.key, { item, node: item.bundle ? bundleTile(item.bundle, item.list) : cardTile(item.r) }]));
    for (const [key, tile] of tiles) prepare(key, tile);
    $('collection').replaceChildren(...[...tiles.values()].map((t) => t.node));
    if (!items.length) $('collection').append(!all.length ? welcome() : filtering ? noMatch() : emptyPlace());
    drawSelection();
  }

  function noMatch() {
    const reset = el('button', { type: 'button', textContent: 'Clear filters' });
    reset.onclick = () => {
      for (const id of ['filter', ...PILLS]) $(id).value = '';
      draw();
    };
    return el('div', { className: 'empty' }, el('strong', { textContent: 'No card matches' }), `Try other filters${open ? ', or look in all cards' : ''}.`, el('div', { className: 'toolbar' }, reset));
  }

  const emptyPlace = () => el('div', { className: 'empty' }, fan(), el('strong', { textContent: 'Nothing in here yet' }),
    open === LOOSE ? 'Every card is in a folder, bundle or deck.' : 'Go to all cards, press “Select”, tick the cards that belong here and press “Move”.');

  // ---- selecting

  // Starts (true) or ends (false) selecting.
  function select(on) {
    if (on === Boolean(selected)) return;
    selected = on ? new Set() : null;
    lastKey = null;
    drawSelection();
  }

  function toggle(key, range) {
    select(true);
    const keys = [...tiles.keys()];
    if (range && tiles.has(lastKey)) {
      const [from, to] = [keys.indexOf(lastKey), keys.indexOf(key)].sort((a, b) => a - b);
      for (const k of keys.slice(from, to + 1)) selected.add(k);
    } else if (!selected.delete(key)) selected.add(key);
    lastKey = key;
    drawSelection();
  }

  // The selected entries and bundles, as they are now. Selected cards stay selected
  // while the filter hides them.
  function selection(keys = selected) {
    const ids = (kind) => [...keys].filter((k) => k.startsWith(kind)).map((k) => k.slice(2));
    return {
      entries: ids('c:').map((uid) => Store.data.entries.get(uid)).filter((e) => e && !e.deleted),
      bundles: ids('b:').filter((id) => Places.get(id)),
    };
  }

  function drawSelection() {
    const active = Boolean(selected);
    $('collection').classList.toggle('selecting', active);
    $('select').classList.toggle('on', active);
    $('select').setAttribute('aria-pressed', active);
    $('select-bar').hidden = !active;
    for (const [key, { node }] of tiles) {
      const on = active && selected.has(key);
      node.classList.toggle('selected', on);
      if (active) node.setAttribute('aria-pressed', on); else node.removeAttribute('aria-pressed');
    }
    if (!active) return;
    const { entries, bundles } = selection();
    const count = entries.reduce((s, e) => s + e.qty, 0);
    $('select-count').textContent = [count && plural(count, 'card'), bundles.length && plural(bundles.length, 'bundle')].filter(Boolean).join(', ') || 'Tick cards to move';
    $('select-move').disabled = !entries.length && !bundles.length;
    $('select-bundle').disabled = !entries.length || bundles.length > 0;
    const everything = tiles.size > 0 && [...tiles.keys()].every((k) => selected.has(k));
    $('select-all').textContent = everything ? 'None' : 'All';
    $('select-all').onclick = () => {
      for (const k of tiles.keys()) if (everything) selected.delete(k); else selected.add(k);
      drawSelection();
    };
  }

  // Clicking, selecting and dragging one tile.
  function prepare(key, { node, item }) {
    node.onclick = (event) => {
      if (selected || event.ctrlKey || event.metaKey) return toggle(key, event.shiftKey);
      if (item.bundle) App.show('collection', item.bundle.id);
      else CardDialog.edit(item.r);
    };
    for (const picture of node.querySelectorAll('img')) picture.draggable = false;
    const touch = matchMedia('(pointer: coarse)').matches;
    if (touch) {
      // A long press starts selecting.
      node.oncontextmenu = (event) => {
        event.preventDefault();
        if (!selected?.has(key)) toggle(key);
      };
      return;
    }
    node.draggable = true;
    node.ondragstart = (event) => {
      const { entries, bundles } = selection(selected?.has(key) ? selected : new Set([key]));
      dragged = { cards: entries.map((e) => ({ uid: e.uid, qty: e.qty })), bundles };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', item.name);
      document.body.classList.add('dragging');
    };
    node.ondragend = endDrag;
  }

  function endDrag() {
    dragged = null;
    document.body.classList.remove('dragging');
  }

  function initSelection() {
    const done = () => select(false);
    $('select').onclick = () => select(!selected);
    $('select-close').onclick = done;
    $('select-move').onclick = () => Move.choose({ ...selection(), done });
    $('select-bundle').onclick = () => {
      const { entries } = selection();
      // The bundle stays in the folder its cards come from, if that is one.
      const from = new Set(entries.map((e) => Places.of(e)));
      const [id] = from, place = from.size === 1 && Places.get(id);
      Move.bundle({ entries, parent: !place || place.kind === 'deck' ? '' : place.kind === 'bundle' ? place.parent : id, done });
    };
    // The mouse only moves again after dragging. "dragend" is missing if the card was redrawn meanwhile.
    document.addEventListener('pointermove', () => { if (dragged) endDrag(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && selected && !$('dialog').open) select(false); });
  }

  function welcome() {
    const go = (view, name, text, className = '') => el('button', { type: 'button', className, onclick: () => App.show(view) }, icon(name), text);
    return el('div', { className: 'empty' }, fan(),
      el('strong', { textContent: 'Your shelf is empty' }),
      'Scan your cards with the camera, look them up by name, or bring a list from ManaBox.',
      el('span', { className: 'pc-only', textContent: 'You can also drag cards from scryfall.com into this window.' }),
      el('div', { className: 'toolbar' }, go('scan', 'scan', 'Scan cards', 'primary'), go('add', 'search', 'Search'), go('data', 'table', 'Import CSV')));
  }

  // Pictures or a compact list, remembered on this device.
  function setLayout(layout) {
    const list = layout === 'list';
    prefs.set('collection-layout', layout);
    $('collection').classList.toggle('list', list);
    $('layout').replaceChildren(icon(list ? 'grid' : 'list'));
    $('layout').title = list ? 'Show pictures' : 'Show as list';
    $('layout').setAttribute('aria-label', $('layout').title);
    $('layout').onclick = () => setLayout(list ? 'grid' : 'list');
  }

  function init() {
    $('filter').oninput = () => draw();
    for (const id of ['sort', ...PILLS]) $(id).onchange = () => draw();
    $('load-missing').onclick = loadMissing;
    $('refresh').onclick = refreshPrices;
    initSelection();
    setLayout(prefs.get('collection-layout', 'grid'));
  }

  async function refreshPrices() {
    const button = $('refresh');
    button.disabled = true;
    try {
      // Prices fetched on another device arrive first, so they are not fetched twice.
      if (Sync.connected && !await Sync.now()
        && !confirm('Sync failed, so prices from your other device may be missing. Fetch anyway?')) return;
      await fetchStalePrices();
    } finally {
      button.disabled = false;
      $('refresh-label').textContent = 'Update prices';
      App.refresh();
    }
  }

  async function fetchStalePrices() {
    const owned = [...new Set(Store.entries().map((e) => e.cardId))];
    const stale = owned.filter((id) => !(Date.now() - Store.data.prices.get(id)?.fetchedAt < DAY));
    if (!owned.length) return toast('Add some cards first.');
    if (!stale.length) return toast('All prices are less than 24 h old. Nothing fetched.');
    try {
      const missing = await Scryfall.collection(stale.map((id) => ({ id })), async (list, done) => {
        await Store.saveFetched(list);
        $('refresh-label').textContent = `${done} / ${stale.length}`;
      });
      const updated = stale.length - missing.length;
      toast(`Updated ${updated} ${updated === 1 ? 'price' : 'prices'}.${missing.length ? ` ${missing.length} not found.` : ''}`);
    } catch (error) {
      toast(error.message);
    }
  }

  // The folder or bundle new cards should go to.
  const place = () => (open === LOOSE ? '' : open);
  const leave = () => select(false);

  return { init, rows, render, show, leave, place, matches };
})();
