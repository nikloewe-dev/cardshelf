// Card search by name or set and number.
// Global: Search. Uses: Scryfall, Store, CardDialog, App.refresh
'use strict';
const Search = (() => {
  let nextPage = null;
  let searchRun = 0;

  const ownedCount = (cardId) => Store.entries().reduce((s, e) => s + (e.cardId === cardId ? e.qty : 0), 0);

  async function addToCollection({ card, price }, entry) {
    // The price came with the search, so nothing extra is fetched.
    await Store.saveFetched([{ card, price }]);
    await Store.addEntries([entry]);
    App.refresh();
    toast(`Added ${entry.qty} × ${card.name}`);
  }

  // A new entry as the user last chose it.
  const defaults = (card, lang) => ({
    qty: 1, finish: card.finishes[0], condition: prefs.get('condition', 'near_mint'),
    language: lang || prefs.get('language', 'en'), purchasePrice: null,
  });

  // "preset" lets the caller fill in more of the dialog, read at the moment of the click.
  function tile(match, lang, preset = () => ({})) {
    const { card, price } = match;
    const owned = el('span', { className: 'tag owned' });
    const showOwned = () => {
      const count = ownedCount(card.id);
      owned.hidden = !count;
      owned.textContent = `${count} owned`;
    };
    showOwned();
    const node = el('button', { className: 'card', type: 'button' },
      art(card, null, owned),
      el('span', { className: 'name', textContent: card.name }),
      el('span', { className: 'meta', textContent: `${card.set.toUpperCase()} #${card.cn} · ${card.setName}` }),
      el('span', { className: 'price' },
        el('b', { textContent: euro(price.eur) }),
        price.eurFoil != null && el('span', { className: 'meta', textContent: `Foil ${euro(price.eurFoil)}` })));
    node.onclick = () => CardDialog.open({
      card, record: price, values: { ...defaults(card, lang), ...preset() }, submitLabel: 'Add',
      onSubmit: async (entry) => {
        await addToCollection(match, entry);
        prefs.set('condition', entry.condition);
        prefs.set('language', entry.language);
        showOwned();
      },
    });
    node.showOwned = showOwned;
    return node;
  }

  // A search result with a button that adds one copy without the dialog.
  function result(match) {
    const node = tile(match);
    const { card } = match;
    const add = el('button', { type: 'button' }, icon('plus'), 'Add');
    add.setAttribute('aria-label', `Add one ${card.name}, ${card.set.toUpperCase()} #${card.cn}`);
    add.onclick = async () => {
      add.disabled = true;
      try {
        await addToCollection(match, { cardId: card.id, ...defaults(card), currency: null, binder: '' });
        node.showOwned();
      } catch (error) {
        toast(`Could not save: ${error.message}`);
      }
      add.disabled = false;
    };
    return el('div', { className: 'match' }, node, add);
  }

  async function showResults(load, append) {
    const run = ++searchRun;
    $('search-status').textContent = 'Searching…';
    $('more').hidden = true;
    if (!append) $('results').replaceChildren();
    try {
      const { results, next } = await load();
      if (run !== searchRun) return;
      nextPage = next;
      // Owned cards get the fresh price too, so no later update has to fetch it again.
      const owned = new Set(Store.entries().map((e) => e.cardId));
      await Store.saveFetched(results.filter((r) => owned.has(r.card.id)));
      App.refresh();
      if (run !== searchRun) return; // a newer search started while saving
      $('results').append(...results.map(result));
      $('search-status').textContent = $('results').childElementCount ? '' : 'No card found. Check the spelling.';
      $('more').hidden = !next;
    } catch (error) {
      if (run !== searchRun) return;
      $('search-status').textContent = error.message;
      $('more').hidden = !append; // "Load more" can be tried again
    }
  }

  // The view was opened. On a phone the keyboard would cover half of it.
  function enter() {
    if (matchMedia('(pointer: fine)').matches) $('query').focus();
  }

  function init() {
    $('search-form').onsubmit = (event) => {
      event.preventDefault();
      const text = $('query').value.trim();
      if (!text) return;
      if (!matchMedia('(pointer: fine)').matches) $('query').blur(); // closes the keyboard
      showResults(() => Scryfall.search(text), false);
    };
    $('more').onclick = () => showResults(() => Scryfall.more(nextPage), true);
  }

  return { init, enter, tile };
})();
