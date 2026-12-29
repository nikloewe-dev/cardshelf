// Moving cards between places, and the dialogs to create and change folders and bundles.
// Global: Move. Uses: Places, Store, Decks, core helpers, App.refresh
'use strict';
const Move = (() => {
  const ICONS = { folder: 'folder', bundle: 'bundle', deck: 'decks' };

  // Folders and bundles in the order of a tree, each with its depth.
  function tree(places = Places.all()) {
    const below = (parent, depth) => places.filter((p) => p.parent === parent)
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'folder' ? -1 : 1))
      .flatMap((p) => [{ ...p, depth }, ...below(p.id, depth + 1)]);
    return below('', 0);
  }

  // Afterwards the open deck shows where its cards are now.
  function changed() {
    App.refresh();
    if (!$('view-decks').hidden) Decks.render();
  }

  // cards: [{ uid, qty }], bundles: ids. Everything goes to "target"; can be undone.
  // fresh: "target" was made for this and is removed again by "Undo".
  async function perform(target, { cards = [], bundles = [], fresh = false }) {
    const before = bundles.map((id) => ({ id, parent: Places.get(id).parent })).filter((b) => b.parent !== target);
    try {
      const back = await Store.moveEntries(cards.map((c) => ({ ...c, binder: target })));
      for (const { id } of before) await Places.change(id, { parent: target });
      const count = back.reduce((s, m) => s + m.qty, 0);
      const what = [count && plural(count, 'card'), before.length && plural(before.length, 'bundle')].filter(Boolean).join(' and ');
      changed();
      if (!what) return toast('They are already there.');
      toast(`Moved ${what} to ${target ? `“${Places.get(target).name}”` : 'no folder'}.`, {
        text: 'Undo',
        run: async () => {
          try {
            await Store.moveEntries(back);
            for (const { id, parent } of before) if (Places.get(id)) await Places.change(id, { parent: Places.get(parent) ? parent : '' });
            if (fresh && Places.get(target)) await Places.remove(target);
            toast('Moved back.');
          } catch (error) {
            toast(`Could not undo: ${error.message}`);
          }
          changed();
        },
      });
    } catch (error) {
      changed();
      toast(`Could not move: ${error.message}`);
    }
  }

  // ---- parts of dialogs

  // "actions" are the buttons at the bottom; "Cancel" is always there.
  function sheet(title, content, ...actions) {
    const close = el('button', { type: 'button', textContent: 'Cancel', onclick: () => $('dialog').close() });
    const first = actions.filter((a) => a && a.classList.contains('danger')), last = actions.filter((a) => a && !a.classList.contains('danger'));
    const form = el('form', { className: 'sheet small' }, el('h3', { textContent: title }), ...content, el('div', { className: 'actions' }, ...first, close, ...last));
    form.onsubmit = (event) => event.preventDefault();
    $('dialog').replaceChildren(form);
    if (!$('dialog').open) $('dialog').showModal();
    $('dialog').scrollTop = 0;
    return form;
  }

  const alertLine = () => el('p', { className: 'down', role: 'alert' });

  // How many copies of each: only asked for entries with more than one.
  // Returns { node, picks }; picks() gives [{ uid, qty }].
  function copies(entries) {
    const inputs = new Map();
    const several = entries.filter((e) => e.qty > 1);
    const lines = several.map((e) => {
      const card = Store.data.cards.get(e.cardId);
      const name = card?.name || 'Unknown card';
      const input = el('input', { type: 'number', min: 1, max: e.qty, step: 1, value: e.qty, required: true, inputMode: 'numeric' });
      input.setAttribute('aria-label', `Copies of ${name}`);
      inputs.set(e.uid, input);
      return el('div', { className: 'copies' },
        el('span', {}, el('b', { textContent: name }), el('span', { className: 'meta', textContent: ` ${(card?.set || '').toUpperCase()} · you have ${e.qty} here` })), stepper(input));
    });
    const set = (value) => () => { for (const e of several) inputs.get(e.uid).value = value(e); };
    const node = several.length ? el('details', { className: 'copies-box', open: several.length < 4 },
      el('summary', { textContent: `How many copies? (${plural(several.length, 'card')} with more than one)` }),
      several.length > 1 && el('div', { className: 'toolbar' },
        el('button', { type: 'button', textContent: 'All copies', onclick: set((e) => e.qty) }),
        el('button', { type: 'button', textContent: 'One of each', onclick: set(() => 1) })),
      ...lines) : null;
    return {
      node,
      picks: () => entries.map((e) => ({ uid: e.uid, qty: inputs.has(e.uid) ? Math.max(1, Math.min(e.qty, Math.floor(Number(inputs.get(e.uid).value)) || 1)) : e.qty })),
    };
  }

  // ---- dialogs

  // Where to? "done" is called when something was moved.
  function choose({ entries = [], bundles = [], done = () => {} }) {
    const amount = copies(entries);
    const problem = alertLine();
    const here = new Set([...entries.map(Places.of), ...bundles.map((id) => Places.get(id).parent)]);
    const go = async (target) => {
      const cards = amount.picks();
      $('dialog').close();
      done();
      await perform(target, { cards, bundles });
    };
    const target = (id, name, symbol, depth = 0) => {
      const node = el('button', { type: 'button', className: 'target', onclick: () => go(id) }, icon(symbol), el('span', { textContent: name }));
      node.style.paddingLeft = `${14 + depth * 26}px`;
      if (here.size === 1 && here.has(id)) {
        node.disabled = true;
        node.append(el('span', { className: 'meta', textContent: 'is here' }));
      }
      return node;
    };
    // Bundles go into folders only.
    const places = tree().filter((p) => p.kind === 'folder' || !bundles.length);
    const decks = bundles.length ? [] : Places.decks();

    const name = el('input', { type: 'text', placeholder: 'New folder' });
    name.setAttribute('aria-label', 'Name of the new folder');
    const add = el('button', { textContent: 'Create and move' });
    const total = entries.reduce((s, e) => s + e.qty, 0);
    const title = `Move ${[total && plural(total, 'card'), bundles.length && plural(bundles.length, 'bundle')].filter(Boolean).join(' and ')} to…`;
    const form = sheet(title, [
      amount.node,
      el('div', { className: 'targets' },
        target('', 'No folder', 'collection'),
        ...places.map((p) => target(p.id, p.name, ICONS[p.kind], p.depth)),
        decks.length > 0 && el('p', { className: 'meta', textContent: 'Decks' }),
        ...decks.map((d) => target(d.id, d.name, 'decks'))),
      el('div', { className: 'new-place' }, name, add), problem]);
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        await go(await Places.create(name.value));
      } catch (error) {
        problem.textContent = error.message;
      }
    };
  }

  // Puts the entries into a new bundle, which is kept in the folder "parent".
  function bundle({ entries, parent = '', done = () => {} }) {
    const amount = copies(entries);
    const problem = alertLine();
    const name = el('input', { type: 'text', placeholder: 'For example: Playset, Trade lot', required: true });
    const submit = el('button', { className: 'primary', textContent: 'Create bundle' });
    const form = sheet('New bundle', [
      el('p', { className: 'hint', textContent: 'The cards are shown as one item with their total value and can be moved together. You can open a bundle or break it up at any time.' }),
      field('Name', name), amount.node, problem], submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const id = await Places.create(name.value, { kind: 'bundle', parent });
        const cards = amount.picks();
        $('dialog').close();
        done();
        await perform(id, { cards, fresh: true });
      } catch (error) {
        submit.disabled = false;
        problem.textContent = error.message;
      }
    };
    name.focus();
  }

  function newFolder(parent = '') {
    const problem = alertLine();
    const name = el('input', { type: 'text', required: true, placeholder: parent ? 'For example: Rares' : 'For example: Trade' });
    const form = sheet(parent ? `New folder in “${Places.get(parent).name}”` : 'New folder', [field('Name', name), problem],
      el('button', { className: 'primary', textContent: 'Create' }));
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        await Places.create(name.value, { parent });
        $('dialog').close();
        App.refresh();
      } catch (error) {
        problem.textContent = error.message;
      }
    };
    name.focus();
  }

  // Name and folder of a folder or bundle; "removed" is called with the folder above.
  function edit(id, removed = () => {}) {
    const place = Places.get(id);
    const isBundle = place.kind === 'bundle';
    const problem = alertLine();
    const places = Places.all();
    const parents = tree(places).filter((p) => p.kind === 'folder' && Places.fits(place, p.id, places));
    const name = el('input', { type: 'text', value: place.name, required: true });
    const parent = el('select', {}, el('option', { value: '', textContent: isBundle ? 'No folder' : 'None (top level)' }),
      ...parents.map((p) => el('option', { value: p.id, textContent: Places.label(p.id) })));
    parent.value = place.parent;
    const remove = el('button', { type: 'button', className: 'danger', textContent: isBundle ? 'Break up' : 'Delete folder' });
    remove.onclick = async () => {
      const goal = place.parent ? `“${Places.label(place.parent)}”` : 'no folder';
      if (!confirm(`${isBundle ? 'Break up the bundle' : 'Delete the folder'} “${place.name}”? No card is lost: everything in it goes to ${goal}.`)) return;
      try {
        await Places.remove(id);
        $('dialog').close();
        removed(place.parent);
        App.refresh();
      } catch (error) {
        problem.textContent = `Could not remove: ${error.message}`;
      }
    };
    const form = sheet(isBundle ? 'Bundle' : 'Folder', [
      el('div', { className: 'fields' }, field('Name', name, 'full'),
        (parents.length > 0 || place.parent) && field('Inside', parent, 'full')),
      !parents.length && !isBundle && places.some((p) => p.kind === 'folder' && p.parent === id)
        && el('p', { className: 'hint', textContent: 'It has subfolders, so it stays at the top level.' }),
      problem], remove, el('button', { className: 'primary', textContent: 'Save' }));
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        await Places.change(id, { name: name.value, parent: parent.value });
        $('dialog').close();
        App.refresh();
      } catch (error) {
        problem.textContent = error.message;
      }
    };
  }

  // ---- a field to choose the place for a card that is added or changed

  const NEW = '+new';

  // node.value: the id chosen; await node.save(): the same, creating a new folder if one was typed.
  function placeField(value = '') {
    const list = el('select');
    list.setAttribute('aria-label', 'Folder');
    const name = el('input', { type: 'text', placeholder: 'Name of the new folder', hidden: true });
    name.setAttribute('aria-label', 'Name of the new folder');
    const node = el('div', { className: 'place-field' }, list, name);

    const fill = (chosen) => {
      const group = (title, places) => places.length > 0 && el('optgroup', { label: title }, ...places.map((p) => el('option', { value: p.id, textContent: p.kind === 'deck' ? p.name : Places.label(p.id) })));
      const places = tree();
      const parts = [group('Folders', places.filter((p) => p.kind === 'folder')), group('Bundles', places.filter((p) => p.kind === 'bundle')), group('Decks', Places.decks())];
      list.replaceChildren(el('option', { value: '', textContent: 'No folder' }), ...parts.filter(Boolean), el('option', { value: NEW, textContent: '+ New folder…' }));
      list.value = chosen;
      if (list.selectedIndex < 0) list.value = ''; // deleted meanwhile
      name.hidden = list.value !== NEW;
    };
    list.onchange = () => {
      name.hidden = list.value !== NEW;
      if (!name.hidden) name.focus();
    };
    fill(value);
    node.refresh = () => { if (document.activeElement !== list) fill(list.value); };
    node.save = async () => {
      if (list.value !== NEW) return list.value;
      const text = name.value.trim();
      const id = text ? await Places.ensure(text) : '';
      name.value = '';
      fill(id);
      return id;
    };
    Object.defineProperty(node, 'value', { get: () => (list.value === NEW ? '' : list.value) });
    return node;
  }

  return { choose, bundle, newFolder, edit, perform, placeField, ICONS };
})();
