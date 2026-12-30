// Cards dragged from scryfall.com into the window: pictures, links or a selection.
// Global: CardDrop. Uses: Scryfall, Store, Places, Collection.place, core helpers, App.refresh
'use strict';
const CardDrop = (() => {
  // What the browser hands over is text: the link of the card, its picture, or both.
  const LINK = /\/\/(?:www\.)?scryfall\.com\/card\/([a-z0-9]+)\/([^/\s"'<>?#]+)(?:\/([a-z]{2,3})(?=\/))?/gi;
  const PICTURE = /\/\/[a-z0-9.]*scryfall\.(?:io|com)\/[^\s"'<>?]*?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(?:jpg|png|webp)/gi;

  // Returns [{ set, cn, lang }], or [{ id }] if there are only pictures. Links are
  // better: they lead to the English card, which is the one with a price.
  function parse(text) {
    const cards = new Map();
    for (const [, set, number, lang] of text.matchAll(LINK)) {
      let cn = number;
      try { cn = decodeURIComponent(number); } catch { /* keep it as it is */ }
      cards.set(`${set}|${cn}`.toLowerCase(), { set: set.toLowerCase(), cn, lang: lang?.toLowerCase() || null });
    }
    if (!cards.size) for (const [, id] of text.matchAll(PICTURE)) cards.set(id.toLowerCase(), { id: id.toLowerCase() });
    return [...cards.values()];
  }

  const read = (transfer) => parse(['text/html', 'text/uri-list', 'text/plain'].map((type) => transfer.getData(type)).join('\n'));

  // The card and its price, from storage if the price is less than a day old.
  function stored(wanted) {
    const card = wanted.id ? Store.data.cards.get(wanted.id)
      : [...Store.data.cards.values()].find((c) => c.set === wanted.set && c.cn.toLowerCase() === wanted.cn.toLowerCase());
    const price = card && Store.data.prices.get(card.id);
    return price && !price.substitute && Date.now() - price.fetchedAt < DAY ? { card, price } : null;
  }

  async function fetchCards(list) {
    const found = [];
    if (list.length) {
      await Scryfall.collection(list.map((w) => (w.id ? { id: w.id } : { set: w.set, collector_number: w.cn })), (batch) => { found.push(...batch); });
    }
    return found;
  }

  async function find(wanted) {
    const matches = wanted.map(stored);
    const fetched = await fetchCards(wanted.filter((w, i) => !matches[i]));
    const result = wanted.map((w, i) => {
      const match = matches[i] || fetched.find(({ card }) => (w.id ? card.id === w.id : card.set === w.set && card.cn.toLowerCase() === w.cn.toLowerCase()));
      return match && { match, lang: w.lang || (match.card.lang === 'en' ? null : match.card.lang) };
    }).filter(Boolean);

    // The picture of a translated card: its English version has the price.
    const translated = result.filter(({ match }) => match.card.lang && match.card.lang !== 'en');
    const english = await fetchCards(translated.map(({ match }) => ({ set: match.card.set, cn: match.card.cn })));
    for (const r of translated) {
      r.match = english.find(({ card }) => card.set === r.match.card.set && card.cn === r.match.card.cn) || r.match;
    }
    return result;
  }

  async function undo(added) {
    try {
      for (const item of added) {
        const entry = Store.data.entries.get(Store.entryId(item));
        if (entry && !entry.deleted) await Store.replaceEntry(entry, { ...entry, qty: entry.qty - item.qty });
      }
      toast('Taken out again.');
    } catch (error) {
      toast(`Could not undo: ${error.message}`);
    }
    App.refresh();
  }

  async function add(wanted, binder) {
    toast(wanted.length === 1 ? 'Looking up the card…' : `Looking up ${wanted.length} cards…`);
    try {
      const found = await find(wanted);
      if (!found.length) return toast('Scryfall does not know this card.');
      const items = found.map(({ match: { card }, lang }) => ({
        cardId: card.id, qty: 1, finish: card.finishes[0], condition: prefs.get('condition', 'near_mint'),
        language: LANGUAGES[lang] ? lang : prefs.get('language', 'en'), purchasePrice: null, currency: null, binder,
      }));
      await Store.saveFetched(found.map((f) => f.match));
      await Store.addEntries(items);
      App.refresh();
      const { card } = found[0].match;
      const what = found.length === 1 ? `${card.name} (${card.set.toUpperCase()} #${card.cn})` : plural(found.length, 'card');
      const missing = wanted.length - found.length;
      toast(`Added ${what}${binder ? ` to ${Places.label(binder)}` : ''}.${missing ? ` ${missing} not found.` : ''}`, { text: 'Undo', run: () => undo(items) });
    } catch (error) {
      toast(error.message);
    }
  }

  // Cards go into the folder or bundle that is open, otherwise into none.
  const targetPlace = () => ($('view-collection').hidden ? '' : Collection.place());

  function init() {
    let own = false; // something from this page is being dragged, for example a card picture
    let timer;
    const hide = () => { $('drop-hint').hidden = true; };
    // Links and pictures of web pages. The content itself can only be read on dropping.
    const usable = (event) => !own && event.dataTransfer.types.includes('text/uri-list');

    document.addEventListener('dragstart', () => { own = true; });
    document.addEventListener('dragend', () => { own = false; });
    // There is no "dragend" if the card was redrawn meanwhile, for example after a sync.
    document.addEventListener('pointermove', () => { own = false; });
    document.addEventListener('dragover', (event) => {
      if (!usable(event)) return;
      event.preventDefault(); // otherwise the browser would open the link instead of the app
      event.dataTransfer.dropEffect = $('dialog').open ? 'none' : 'copy';
      if ($('dialog').open) return;
      $('drop-text').textContent = targetPlace() ? `Add to “${Places.get(targetPlace()).name}”` : 'Add to your collection';
      $('drop-hint').hidden = false;
      clearTimeout(timer);
      timer = setTimeout(hide, 600); // no more dragover: the pointer has left the window
    });
    document.addEventListener('drop', hide, true);
    document.addEventListener('drop', (event) => {
      if (!usable(event)) return;
      event.preventDefault();
      const wanted = read(event.dataTransfer);
      if (wanted.length) add(wanted, targetPlace());
      else toast('This is not a card from Scryfall. Drag a card picture or link from scryfall.com.');
    });
  }

  return { init, parse, read };
})();
