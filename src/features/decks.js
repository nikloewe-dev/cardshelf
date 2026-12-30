// Decks: a list of cards to play, and the copies that were put into the deck.
// Global: Decks. Uses: Store, Places, Move, Scryfall, App.refresh, core helpers
'use strict';
const Decks = (() => {
  let openId = null;

  // Split and double-faced cards are written "A // B" or "A/B": the first half identifies them.
  const front = (name) => name.split('/')[0].trim();
  // Lists from websites write names a little differently: ’ for ', û as u, Æ as Ae.
  const key = (name) => front(name).toLowerCase().replace(/[‘’`´]/g, "'").replace(/æ/g, 'ae').normalize('NFD').replace(/\p{M}/gu, '');

  function parse(text) {
    const lines = new Map();
    let previous = '';
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      // Arena exports start with "About" and "Name <deck name>".
      const heading = /^about$/i.test(line) || (/^about$/i.test(previous) && /^name\s/i.test(line));
      previous = line;
      // Some lists have a heading for each type: "Creatures (24)".
      const type = /^(creature|land|instant|sorcery|sorcerie|artifact|enchantment|planeswalker|battle|spell|token)s?\b:?(\s*\(\d+\))?$/i.test(line);
      if (heading || type || !line || /^(\/\/|#)/.test(line) || /^(deck|sideboard|commander|companion|maybeboard|mainboard)\b:?(\s*\(\d+\))?$/i.test(line)) continue;
      const m = line.match(/^(?:SB:\s*)?(?:(\d+)\s*x?\s+)?(.+)$/i);
      const name = m[2].replace(/\s*\*[FE]\*.*$/i, '').replace(/\s*[([][A-Za-z0-9]{2,6}[)\]].*$/, '').trim();
      if (!name) continue;
      const old = lines.get(key(name));
      lines.set(key(name), { name: old?.name || name, need: (old?.need || 0) + Number(m[1] || 1) });
    }
    return [...lines.values()];
  }

  // Cheapest known price per card name, preferring printings you own, and where the
  // copies are: in which decks, and how many are free (not in any deck).
  // "substitute" marks a price looked up from another printing (see lookUp).
  function index() {
    const owned = new Map(), known = new Map();
    const cheaper = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));
    for (const card of Store.data.cards.values()) {
      const record = Store.data.prices.get(card.id);
      const price = priceOf(record, 'nonfoil');
      const best = known.get(key(card.name));
      if (price != null && (!best || price < best.price || (price === best.price && !record.substitute))) {
        known.set(key(card.name), { price, substitute: Boolean(record.substitute) });
      }
    }
    for (const e of Store.entries()) {
      const card = Store.data.cards.get(e.cardId);
      if (!card) continue;
      const o = owned.get(key(card.name)) || { name: card.name, free: 0, price: null, decks: new Map(), places: new Map() };
      const id = Places.of(e), inDeck = Places.get(id)?.kind === 'deck';
      if (!inDeck) o.free += e.qty;
      const map = inDeck ? o.decks : o.places;
      map.set(id, (map.get(id) || 0) + e.qty);
      o.price = cheaper(o.price, priceOf(Store.data.prices.get(e.cardId), e.finish));
      owned.set(key(card.name), o);
    }
    return { owned, known };
  }

  function analyse(deck, { owned, known } = index()) {
    // Copies in the deck count even if the list does not name them.
    const id = Places.deckPlace(deck.id);
    const listed = parse(deck.text), names = new Set(listed.map((l) => key(l.name)));
    for (const [k, o] of owned) if (o.decks.has(id) && !names.has(k)) listed.push({ name: o.name, need: 0 });
    const lines = listed.map((line) => {
      const o = owned.get(key(line.name));
      const inDeck = o?.decks.get(id) || 0;
      const need = Math.max(line.need, inDeck);
      const have = Math.min(need, inDeck + (o?.free || 0)); // copies in other decks are in use
      const stored = known.get(key(line.name));
      const approx = o?.price == null && Boolean(stored?.substitute);
      return { ...line, need, inDeck, have, places: o?.places, decks: o?.decks, price: o?.price ?? stored?.price ?? null, approx };
    });
    const sum = (fn) => lines.reduce((s, l) => s + fn(l), 0);
    return {
      lines,
      need: sum((l) => l.need), have: sum((l) => l.have), inDeck: sum((l) => l.inDeck),
      value: sum((l) => (l.price || 0) * l.need),
      missing: sum((l) => (l.price || 0) * (l.need - l.have)),
      approxValue: lines.some((l) => l.approx),
      approxMissing: lines.some((l) => l.approx && l.have < l.need),
      unpriced: lines.filter((l) => l.price == null).map((l) => l.name),
    };
  }

  // The copies that would complete the deck: free ones, the unsorted and cheapest
  // first. Bundles are left alone.
  function toCollect(deck, a) {
    const id = Places.deckPlace(deck.id);
    const free = Store.entries().map((e) => ({ e, place: Places.get(Places.of(e)), card: Store.data.cards.get(e.cardId) }))
      .filter((x) => x.card && (!x.place || x.place.kind === 'folder'))
      .map((x) => ({ ...x, price: priceOf(Store.data.prices.get(x.e.cardId), x.e.finish) ?? Infinity }))
      .sort((x, y) => Boolean(x.place) - Boolean(y.place) || (x.price < y.price ? -1 : x.price > y.price ? 1 : 0));
    const moves = [];
    for (const line of a.lines) {
      let open = line.need - line.inDeck;
      for (const { e, card } of open > 0 ? free : []) {
        if (open < 1 || key(card.name) !== key(line.name)) continue;
        const qty = Math.min(open, e.qty);
        moves.push({ uid: e.uid, qty, binder: id });
        open -= qty;
      }
    }
    return moves;
  }

  // "2 in this deck · 1 in Trade"
  function whereabouts(line, deckId) {
    const parts = line.inDeck ? [`${line.inDeck} in this deck`] : [];
    if (line.need > line.inDeck) {
      for (const [id, qty] of line.places || []) parts.push(`${qty} ${id ? `in ${Places.label(id)}` : 'in no folder'}`);
      for (const [id, qty] of line.decks || []) if (id !== deckId) parts.push(`${qty} in use in ${Places.get(id).name}`);
    }
    return parts.join(' · ');
  }

  // A price, marked with ≈ if it may not be right for your card.
  const money = (value, approx) => `${approx ? '≈ ' : ''}${euro(value)}`;

  // What the missing cards cost, as far as their prices are known.
  function missingCost(a) {
    const open = a.lines.filter((l) => l.have < l.need && l.price == null).length;
    if (open && !a.missing) return 'price unknown';
    return `${money(a.missing, a.approxMissing)}${open ? ` + ${open} without price` : ''}`;
  }

  // Loads prices for the named cards. Returns the names Scryfall does not know.
  async function lookUp(deckId, names, progress) {
    const notFound = await Scryfall.collection(names.map((n) => ({ name: front(n) })), (list) => Store.saveFetched(list));
    const unknown = new Set(notFound.map((m) => key(m.name)));
    // The printing Scryfall picked may have no euro price: take the cheapest of
    // the others. One request per such card.
    const rest = analyse(Store.data.decks.get(deckId)).unpriced.filter((n) => !unknown.has(key(n)));
    for (const [i, name] of rest.entries()) {
      progress(`Other printings… ${i + 1} / ${rest.length}`);
      const { results } = await Scryfall.printings(front(name));
      const [cheapest] = results.filter((r) => r.price.eur != null).sort((a, b) => a.price.eur - b.price.eur);
      if (cheapest) await Store.saveFetched([{ card: cheapest.card, price: { ...cheapest.price, substitute: true } }]);
    }
    return notFound.map((m) => m.name);
  }

  // Always newer than the version before, which may come from a device whose clock is ahead.
  const save = (deck) => Store.put('decks', [{ ...deck, updatedAt: Math.max(Date.now(), (Store.data.decks.get(deck.id)?.updatedAt || 0) + 1) }]);

  function progress({ have, need }) {
    const bar = el('progress', { max: need || 1, value: have });
    bar.setAttribute('aria-label', 'Cards owned');
    return bar;
  }

  function list() {
    const lookup = index();
    const create = el('button', { className: 'primary', type: 'button' }, icon('plus'), 'New deck');
    create.onclick = async () => {
      openId = crypto.randomUUID?.() || `deck-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await save({ id: openId, name: 'New deck', text: '', deleted: false });
      render();
    };
    const items = Store.decks().sort((a, b) => a.name.localeCompare(b.name)).map((deck) => {
      const a = analyse(deck, lookup);
      const item = el('button', { className: 'deck', type: 'button' },
        el('strong', { textContent: deck.name }),
        progress(a),
        el('span', { className: 'split' },
          el('span', { textContent: a.need ? `${a.have} / ${a.need} owned${a.inDeck ? ` · ${a.inDeck} in the deck` : ''}` : 'No cards yet' }),
          el('span', { className: 'meta', textContent: `Value ${money(a.value, a.approxValue)}` })),
        a.have < a.need && el('span', { className: 'meta', textContent: `Missing cards: ${missingCost(a)}` }));
      item.onclick = () => { openId = deck.id; render(); };
      return item;
    });
    $('view-decks').replaceChildren(
      el('div', { className: 'head' }, el('h2', { className: 'title', textContent: 'Decks' }), create),
      items.length ? el('div', { className: 'decks' }, ...items)
        : el('div', { className: 'empty' }, fan(), el('strong', { textContent: 'No decks yet' }), 'Create one and paste a deck list. You see at once which cards you own and what the others cost.'));
  }

  function detail(deck) {
    const a = analyse(deck);
    const name = el('input', { type: 'text', value: deck.name, required: true, title: 'Deck name' });
    name.setAttribute('aria-label', 'Deck name');
    const text = el('textarea', { rows: 12, value: deck.text, placeholder: '1 Sol Ring\n4 Lightning Bolt\n…' });
    text.setAttribute('aria-label', 'Deck list');
    const back = el('button', { type: 'button', className: 'square', title: 'All decks' }, icon('back'));
    back.setAttribute('aria-label', 'All decks');
    const store = el('button', { className: 'primary', type: 'button', textContent: 'Save' });
    const remove = el('button', { className: 'danger', type: 'button' }, icon('trash'), 'Delete');
    const fetchPrices = el('button', { type: 'button', textContent: `Look up ${a.unpriced.length} missing ${a.unpriced.length === 1 ? 'price' : 'prices'}` });
    const copy = el('button', { type: 'button' }, icon('copy'), 'Copy missing cards');

    // Writes only what was changed here, so an untouched deck does not
    // overwrite a newer version that arrived by sync.
    let stored = { name: deck.name, text: deck.text };
    const commit = async () => {
      const next = { name: name.value.trim() || 'Deck', text: text.value };
      if (next.name === stored.name && next.text === stored.text) return;
      stored = next;
      await save({ ...deck, ...next });
    };
    // Keeps typed text when switching to another view and back.
    name.onchange = text.onchange = commit;
    back.onclick = async () => { await commit(); openId = null; render(); };
    store.onclick = async () => { await commit(); render(); toast('Deck saved.'); };
    remove.onclick = async () => {
      const inside = cardsInside();
      if (!confirm(`Delete the deck “${deck.name}”? ${inside.length ? 'The cards in it stay in your collection, in no folder.' : 'Your collection is not changed.'}`)) return;
      await Store.moveEntries(inside.map((e) => ({ uid: e.uid, qty: e.qty, binder: '' })));
      await save({ ...deck, deleted: true });
      openId = null;
      App.refresh();
      render();
    };
    const cardsInside = () => Store.entries().filter((e) => Places.of(e) === Places.deckPlace(deck.id));
    const moves = toCollect(deck, a);
    const collect = el('button', { type: 'button', className: 'primary' }, icon('decks'), `Put ${plural(moves.reduce((s, m) => s + m.qty, 0), 'owned card')} into the deck`);
    collect.onclick = async () => {
      await commit();
      const current = Store.data.decks.get(deck.id);
      Move.perform(Places.deckPlace(deck.id), { cards: toCollect(current, analyse(current)) });
    };
    const empty = el('button', { type: 'button', onclick: async () => { await commit(); Move.choose({ entries: cardsInside() }); } }, icon('move'), 'Take cards out');
    fetchPrices.onclick = async () => {
      fetchPrices.disabled = true;
      await commit();
      try {
        const names = analyse(Store.data.decks.get(deck.id)).unpriced;
        const notFound = await lookUp(deck.id, names, (text) => { fetchPrices.textContent = text; });
        const after = analyse(Store.data.decks.get(deck.id));
        const without = after.unpriced.filter((n) => !notFound.some((m) => key(m) === key(n)));
        toast([
          notFound.length ? `Not found: ${notFound.join(', ')}.` : '',
          without.length ? `No euro price: ${without.join(', ')}.` : '',
        ].filter(Boolean).join(' ') || 'Prices loaded.');
      } catch (error) {
        toast(error.message);
      }
      await commit(); // keeps what was typed while the prices loaded
      App.refresh();
      render();
    };
    copy.onclick = async () => {
      const out = a.lines.filter((l) => l.need > l.have).map((l) => `${l.need - l.have} ${l.name}`).join('\n');
      if (!out) return toast('Nothing is missing.');
      try { await navigator.clipboard.writeText(out); toast('Copied.'); } catch { prompt('Copy this list:', out); }
    };

    const table = el('table', {},
      el('thead', {}, el('tr', {}, ...['Card', 'Owned', 'Price'].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...a.lines.map((l) => el('tr', { className: l.have < l.need ? 'short' : '' },
        el('td', {}, l.name, el('div', { className: 'meta', textContent: whereabouts(l, Places.deckPlace(deck.id)) })), el('td', { textContent: `${l.have} / ${l.need}` }), el('td', { textContent: money(l.price, l.approx) })))));

    // The list is closed once it is filled: then the cards matter more.
    const editor = el('details', { open: !deck.text }, el('summary', { textContent: deck.text ? 'Edit list or delete deck' : 'Deck list' }), text,
      el('div', { className: 'toolbar' }, store, remove));
    $('view-decks').replaceChildren(
      el('div', { className: 'head' }, back, name),
      el('div', { className: 'deck-layout' },
        a.lines.length > 0 && el('div', { className: 'stack' },
          el('div', { className: 'panel' }, table),
          el('p', { className: 'hint', textContent: 'Prices: your cheapest owned printing, otherwise a stored or standard printing. Not necessarily the cheapest on the market.' }),
          a.approxValue && el('p', { className: 'hint', textContent: '≈ may not be correct: the price comes from another printing, because the usual one has no euro price.' })),
        el('div', { className: 'stack deck-summary' },
          a.need > 0 && el('div', { className: 'panel stack' },
            el('strong', { textContent: `${a.have} of ${plural(a.need, 'card')} owned` }),
            progress(a),
            el('div', { className: 'split' }, el('span', { className: 'meta', textContent: 'Deck value' }), el('b', { textContent: money(a.value, a.approxValue) })),
            el('div', { className: 'split' }, el('span', { className: 'meta', textContent: 'Missing cards' }), el('b', { textContent: missingCost(a) })),
            el('div', { className: 'split' }, el('span', { className: 'meta', textContent: 'Put into the deck' }), el('b', { textContent: `${a.inDeck} / ${a.need}` })),
            el('div', { className: 'toolbar' }, moves.length > 0 && collect, a.inDeck > 0 && empty, a.unpriced.length > 0 && fetchPrices, a.have < a.need && copy)),
          el('div', { className: 'panel' }, editor))));
  }

  function render() {
    const deck = openId && Store.data.decks.get(openId);
    if (deck && !deck.deleted) detail(deck);
    else list();
  }

  // After a sync: redraw the list, but never overwrite a deck being edited.
  const refresh = () => { if (!openId) list(); };

  return { render, refresh, parse, analyse, toCollect };
})();
