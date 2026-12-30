// The list of scanned and spoken cards ("Several cards" and "Voice"): check, correct, add all.
// Nothing is in the collection before "Add all". The list survives a reload.
// Global: ScanTray. Uses: Scryfall, Store, Places, Search.tile, core helpers, App.refresh
'use strict';
const ScanTray = (() => {
  const SAVED = 'scan-tray';
  let items = []; // newest first: { match: { card, price }, finish, lang, qty, sure, heard, guesses }
  let place;
  let unread = []; // cards nobody could identify: { picture or heard, text, guesses }; not kept after a reload

  const finishFor = (card, wanted) => (card.finishes.includes(wanted) ? wanted : card.finishes[0]);

  function changed() {
    prefs.set(SAVED, JSON.stringify(items));
    render();
  }

  // "heard": the spoken words, if the card is only much like them; "guesses": other names.
  function add({ match, lang, finish, sure, qty = 1, heard = '', guesses = [] }) {
    const next = { match, finish: finishFor(match.card, finish), lang: lang || prefs.get('language', 'en'), qty, sure: Boolean(sure), heard, guesses };
    const old = items.find((i) => i.match.card.id === match.card.id && i.finish === next.finish && i.lang === next.lang && i.sure === next.sure && (i.heard || '') === heard);
    if (old) {
      old.qty += qty;
      items = [old, ...items.filter((i) => i !== old)];
    } else items.unshift(next);
    changed();
  }

  function addUnread(canvas, info, finish) {
    const picture = Object.assign(document.createElement('canvas'), { width: 250, height: 349 });
    picture.getContext('2d').drawImage(canvas, 0, 0, 250, 349);
    unread.unshift({ picture, finish, lang: info.lang, text: info.set && info.cn ? `${info.set} ${info.cn}` : info.name });
    render();
  }

  // Spoken words that are no card name.
  function addHeard({ heard, text, guesses, qty, finish, lang }) {
    unread.unshift({ heard, text, guesses, qty, finish, lang });
    render();
  }

  // A dialog with the printings to choose from.
  function choose({ results, next }, onChoice) {
    const grid = el('div', { className: 'grid' });
    const problem = el('p', { className: 'down', role: 'alert' });
    const more = el('button', { type: 'button', textContent: 'Load more' });
    const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => $('dialog').close() });
    const show = (list) => grid.append(...list.map((match) => {
      const node = Search.tile(match);
      node.onclick = () => { $('dialog').close(); onChoice(match); };
      return node;
    }));
    more.hidden = !next;
    more.onclick = async () => {
      more.disabled = true;
      problem.textContent = '';
      try {
        const page = await Scryfall.more(next);
        next = page.next;
        more.hidden = !next;
        show(page.results);
      } catch (error) {
        problem.textContent = error.message;
      }
      more.disabled = false;
    };
    show(results);
    $('dialog').replaceChildren(el('div', { className: 'sheet' }, el('h3', { textContent: 'Choose the printing' }), grid, problem, el('div', { className: 'actions' }, more, cancel)));
    $('dialog').showModal();
    $('dialog').scrollTop = 0;
  }

  // Runs a search for a button and shows the answer; the button is locked meanwhile.
  async function lookUp(button, search, onChoice) {
    button.disabled = true;
    try {
      const page = await search();
      if (page.results.length) choose(page, onChoice); else toast('No card found. Check the spelling.');
    } catch (error) {
      toast(error.message);
    }
    button.disabled = false;
  }

  const button = (content, onclick, label) => {
    const node = el('button', { type: 'button', onclick }, content);
    if (label) node.setAttribute('aria-label', label);
    return node;
  };

  function itemRow(item) {
    const { card, price } = item.match;
    const amount = (step) => () => {
      item.qty += step;
      if (item.qty < 1) items = items.filter((i) => i !== item);
      changed();
    };
    const finish = select(Object.fromEntries(card.finishes.map((f) => [f, FINISHES[f] || f])), item.finish);
    finish.setAttribute('aria-label', 'Finish');
    finish.onchange = () => { item.finish = finish.value; changed(); };
    const printing = button('Printing', () => lookUp(printing, () => Scryfall.printings(card.name), (match) => {
      Object.assign(item, { match, finish: finishFor(match.card, item.finish), sure: true });
      changed();
    }), `Choose the printing of ${card.name}`);
    return el('div', { className: 'scanned' },
      art(card, item.finish),
      el('div', {},
        el('div', { className: 'name', textContent: card.name }),
        el('div', { className: 'meta', textContent: `${card.set.toUpperCase()} #${card.cn} · ${LANGUAGES[item.lang] || item.lang} · ${euro(priceOf(price, item.finish))}` }),
        item.heard && el('div', { className: 'check-printing', textContent: `Heard “${item.heard}”` }),
        !item.sure && el('div', { className: 'check-printing', textContent: 'Check the printing' }),
        el('div', { className: 'controls' },
          el('div', { className: 'stepper' },
            button(icon(item.qty > 1 ? 'minus' : 'trash'), amount(-1), item.qty > 1 ? `One ${card.name} less` : `Remove ${card.name}`),
            el('strong', { textContent: item.qty }),
            button(icon('plus'), amount(1), `One more ${card.name}`)),
          card.finishes.length > 1 && finish,
          printing,
          item.heard && button('Wrong card', () => {
            items = items.filter((i) => i !== item);
            changed();
            addHeard({ heard: item.heard, text: item.heard, guesses: item.guesses || [], qty: item.qty, finish: item.finish, lang: item.lang });
          }))));
  }

  function unreadRow(entry) {
    const input = el('input', { type: 'search', value: entry.text, placeholder: 'Name, or set + number' });
    entry.input = input;
    input.oninput = () => { entry.text = input.value; };
    const find = el('button', { textContent: 'Find' });
    const drop = () => { unread = unread.filter((u) => u !== entry); render(); };
    const form = el('form', { className: 'controls' }, input, find, button('Remove', drop));
    const take = (match) => { drop(); add({ match, lang: entry.lang, finish: entry.finish, qty: entry.qty, sure: true }); };
    form.onsubmit = (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (text) lookUp(find, () => Scryfall.search(text), take);
    };
    const guesses = (entry.guesses || []).slice(0, 3).map((name) => {
      const node = button(name, () => lookUp(node, () => Scryfall.printings(name), take));
      return node;
    });
    return el('div', { className: 'scanned' }, entry.picture || el('span', { className: 'spoken' }, icon('voice')),
      el('div', {}, el('div', { className: 'name', textContent: entry.heard ? `Heard “${entry.heard}”${entry.qty > 1 ? ` (${entry.qty} ×)` : ''}` : 'Not recognised' }),
        guesses.length > 0 && el('div', { className: 'controls' }, ...guesses), form));
  }

  function render() {
    const count = items.reduce((s, i) => s + i.qty, 0);
    const value = items.reduce((s, i) => s + (priceOf(i.match.price, i.finish) || 0) * i.qty, 0);
    $('tray').hidden = !items.length && !unread.length;
    $('scan-badge').hidden = !count;
    $('scan-badge').textContent = count;
    $('tray-title').replaceChildren(plural(count, 'card'), el('span', { className: 'meta', textContent: euro(value) }));
    $('tray-add').textContent = `Add all (${count})`;
    $('tray-add').disabled = !count;
    // Cards arrive while a name is being typed: keep the cursor where it is.
    const typing = unread.find((u) => u.input && u.input === document.activeElement);
    const [start, end] = [typing?.input.selectionStart, typing?.input.selectionEnd];
    $('tray-list').replaceChildren(...unread.map(unreadRow), ...items.map(itemRow));
    if (typing) {
      typing.input.focus();
      typing.input.setSelectionRange(start, end);
    }
  }

  async function addAll() {
    // Taken off the list first, so cards scanned while saving are not lost or added twice.
    const taken = items;
    let binder;
    items = [];
    render();
    try {
      binder = await place.save();
      await Store.saveFetched([...new Map(taken.map((i) => [i.match.card.id, i.match])).values()]);
      await Store.addEntries(taken.map((i) => ({
        cardId: i.match.card.id, qty: i.qty, finish: i.finish, condition: prefs.get('condition', 'near_mint'),
        language: i.lang, purchasePrice: null, currency: null, binder,
      })));
    } catch (error) {
      items = [...items, ...taken];
      changed();
      return toast(`Could not save: ${error.message}`);
    }
    changed();
    App.refresh();
    toast(`Added ${plural(taken.reduce((s, i) => s + i.qty, 0), 'card')}${binder ? ` to ${Places.label(binder)}` : ''}`);
  }

  // "placeField": where "Add all" puts the cards.
  function init(placeField) {
    place = placeField;
    try {
      const saved = JSON.parse(prefs.get(SAVED, '[]'));
      items = saved.filter((i) => Store.valid.cards(i?.match?.card) && Store.valid.prices(i.match.price) && Array.isArray(i.match.card.finishes) && i.qty > 0);
    } catch { /* unreadable: start with an empty list */ }
    $('tray-add').onclick = addAll;
    $('tray-clear').onclick = () => {
      if (!confirm('Remove all cards from this list? Your collection is not changed.')) return;
      items = [];
      unread = [];
      changed();
    };
    render();
  }

  return { init, add, addUnread, addHeard };
})();
