// The dialog to add or change one collection entry.
// Global: CardDialog. Uses: Store, Places, Move.placeField, core helpers, App.refresh
'use strict';
const CardDialog = (() => {
  function open({ card, record, values, submitLabel, onSubmit, onDelete }) {
    // The entry's own finish stays selectable, even if the card data does not list it
    // (possible after a CSV import). Otherwise saving would change it unnoticed.
    const offered = new Set([...(card.finishes || []), values.finish]);
    const finishes = Object.fromEntries([...offered].map((f) => [f, FINISHES[f] || f]));
    const f = {
      qty: el('input', { type: 'number', min: onDelete ? 0 : 1, step: 1, required: true, value: values.qty, inputMode: 'numeric' }),
      finish: choice('finish', 'Finish', finishes, values.finish),
      condition: select(CONDITIONS, values.condition),
      language: select(LANGUAGES, values.language),
      // step 'any': imported prices can have more than two decimals.
      purchasePrice: el('input', { type: 'number', min: 0, step: 'any', value: values.purchasePrice ?? '', inputMode: 'decimal', placeholder: 'Optional' }),
      place: Move.placeField(values.binder),
    };
    const history = (record?.history || []).slice(-8).reverse();
    const close = el('button', { type: 'button', className: 'close square', onclick: () => $('dialog').close() }, icon('close'));
    close.setAttribute('aria-label', 'Close');
    const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => $('dialog').close() });
    const remove = onDelete && el('button', { type: 'button', className: 'danger' }, icon('trash'), 'Remove');
    // Shown inside the dialog: a toast would be hidden behind it.
    const problem = el('p', { className: 'down', role: 'alert' });
    if (remove) remove.onclick = async () => {
      if (!confirm(`Remove ${card.name} from your collection?`)) return;
      try {
        await onDelete();
        $('dialog').close();
      } catch (error) {
        problem.textContent = `Could not remove: ${error.message}`;
      }
    };
    const submit = el('button', { className: 'primary', textContent: submitLabel });
    const links = [['Cardmarket', card.cardmarket], ['Scryfall', card.url]]
      .filter(([, url]) => /^https:\/\//.test(url || ''))
      .map(([text, href]) => el('a', { textContent: text, href, target: '_blank', rel: 'noopener' }));

    // Picture, price and history follow the chosen finish.
    const picture = el('button', { type: 'button', className: 'enlarge' });
    picture.setAttribute('aria-label', 'Enlarge the picture');
    const now = el('div', { className: 'now' });
    const past = el('ul', { className: 'history' });
    const facts = el('div', { className: 'facts' }, picture,
      el('div', {},
        el('h3', { textContent: card.name }),
        el('div', { className: 'meta', textContent: [card.setName, `${card.set.toUpperCase()} #${card.cn}`].filter(Boolean).join(' · ') }),
        now, links.length > 0 && el('div', { className: 'links' }, ...links)));
    picture.onclick = () => facts.classList.toggle('large');
    const showFinish = () => {
      picture.replaceChildren(art({ name: card.name, image: card.image }, f.finish.value));
      now.textContent = euro(priceOf(record, f.finish.value));
      past.replaceChildren(...history.map((h) =>
        el('li', {}, el('span', { textContent: h.d.split('-').reverse().join('.') }), el('span', { textContent: euro(priceOf(h, f.finish.value)) }))));
    };
    f.finish.onchange = showFinish;
    showFinish();

    const form = el('form', { className: 'sheet' }, close, facts,
      el('div', { className: 'fields' },
        field('Finish', f.finish, 'full'),
        field('Quantity', stepper(f.qty)),
        field('Folder', f.place),
        field('Condition', f.condition),
        field('Language', f.language),
        field(`Paid per card (${values.currency || 'EUR'})`, f.purchasePrice, 'full')),
      onDelete && history.length > 0 && el('details', {}, el('summary', { textContent: 'Price history' }), past),
      problem,
      el('div', { className: 'actions' }, remove, cancel, submit));

    form.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      const price = f.purchasePrice.value === '' ? null : Number(f.purchasePrice.value);
      try {
        await onSubmit({
          cardId: card.id, qty: Math.floor(Number(f.qty.value)), finish: f.finish.value,
          condition: f.condition.value, language: f.language.value,
          purchasePrice: price, currency: price == null ? null : values.currency || 'EUR', binder: await f.place.save(),
        });
        $('dialog').close();
      } catch (error) {
        submit.disabled = false;
        problem.textContent = `Could not save: ${error.message}`;
      }
    };
    $('dialog').replaceChildren(form);
    $('dialog').showModal();
    $('dialog').scrollTop = 0;
  }

  function edit({ e, card, record }) {
    open({
      card, record, values: { ...e, binder: Places.of(e) }, submitLabel: 'Save',
      onSubmit: async (next) => { await Store.replaceEntry(e, next); App.refresh(); },
      onDelete: async () => { await Store.removeEntry(e); App.refresh(); },
    });
  }

  return { open, edit };
})();
