// Settings view: sync sign-in, second reader of the scanner, backup file, CSV import
// and export (ManaBox, Excel).
// Global: Settings. Uses: Store, Places, Sync, Scryfall, Csv, Collection.rows, Scan, SecondReader, App.refresh
'use strict';
const Settings = (() => {
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

  // "1,50", "1.234,50" and "1,234.50": with both signs, the last one is the decimal sign.
  function amount(text) {
    let s = text.trim();
    if (s.includes(',') && s.includes('.')) s = s.replace(s.lastIndexOf(',') > s.lastIndexOf('.') ? /\./g : /,/g, '');
    return Number(s.replace(',', '.'));
  }

  async function importCsv(text) {
    const parsed = [];
    let skipped = 0;
    for (const r of Csv.parse(text)) {
      // A damaged id would make Scryfall reject the whole request; set and number still work.
      const given = (r['scryfall id'] || '').toLowerCase();
      const id = UUID.test(given) ? given : '';
      const set = (r['set code'] || '').toLowerCase();
      const cn = r['collector number'] || r['card number'] || '';
      const qty = Math.floor(Number(r.quantity || 1));
      if (!(qty > 0) || !(id || (set && cn))) { skipped++; continue; }
      const foil = (r.foil || '').toLowerCase();
      const paid = amount(r['purchase price'] || '');
      const condition = (r.condition || '').toLowerCase().replace(/ /g, '_');
      const language = (r.language || '').toLowerCase().replace('_', '').replace('zhcn', 'zhs').replace('zhtw', 'zht');
      parsed.push({
        id, set, cn, qty,
        finish: foil === 'etched' ? 'etched' : ['foil', 'true', 'yes'].includes(foil) ? 'foil' : 'nonfoil',
        condition: CONDITIONS[condition] ? condition : 'near_mint',
        language: LANGUAGES[language] ? language : 'en',
        purchasePrice: paid > 0 ? paid : null,
        currency: paid > 0 ? r['purchase price currency'] || r['purchase currency'] || 'EUR' : null,
        place: r['binder name'] || r.binder || '',
      });
    }
    if (!parsed.length) throw new Error('No usable rows. The file needs a Scryfall ID, or Set code and Collector number.');
    const count = parsed.reduce((s, p) => s + p.qty, 0);
    if (!confirm(`Add ${plural(count, 'card')} to your collection? Importing the same file twice doubles them.`)) return 'Import cancelled.';

    const bySetNumber = () => new Map([...Store.data.cards.values()].map((c) => [`${c.set}|${c.cn}`, c.id]));
    let known = bySetNumber();
    const find = (p) => (p.id ? Store.data.cards.has(p.id) && p.id : known.get(`${p.set}|${p.cn}`));
    const wanted = new Map();
    for (const p of parsed) {
      if (!find(p)) wanted.set(p.id || `${p.set}|${p.cn}`, p.id ? { id: p.id } : { set: p.set, collector_number: p.cn });
    }
    await Scryfall.collection([...wanted.values()], async (list, done) => {
      await Store.saveFetched(list);
      $('data-status').textContent = `Downloading card data… ${done} / ${wanted.size}`;
    });
    known = bySetNumber();

    const items = [], places = new Map();
    for (const { id, set, cn, place, ...rest } of parsed) {
      const cardId = find({ id, set, cn });
      if (!cardId) { skipped++; continue; }
      if (!places.has(place)) places.set(place, await Places.ensure(place));
      items.push({ cardId, ...rest, binder: places.get(place) });
    }
    await Store.addEntries(items);
    return `Imported ${plural(items.reduce((s, i) => s + i.qty, 0), 'card')}.${skipped ? ` Rows not read or found: ${skipped}.` : ''}`;
  }

  // excel: German Excel wants semicolons, decimal commas and a byte order mark
  // (for umlauts). Otherwise the file is the one ManaBox reads.
  function exportCsv(excel) {
    const number = (v) => (excel && v != null ? String(v).replace('.', ',') : v);
    // Excel would take "+2 Mace" or "=…" for a formula; a leading space keeps it text.
    const text = (v) => (excel && /^[=+\-@]/.test(v || '') ? ` ${v}` : v);
    const header = ['Name', 'Set code', 'Set name', 'Collector number', 'Foil', 'Rarity', 'Quantity', 'Scryfall ID', 'Purchase price', 'Condition', 'Language', 'Purchase price currency', 'Binder Name'];
    const body = Collection.rows().map(({ e, card }) => [text(card.name), card.set.toUpperCase(), text(card.setName), card.cn,
      e.finish === 'nonfoil' ? 'normal' : e.finish, card.rarity, e.qty, e.cardId, number(e.purchasePrice), e.condition, e.language, e.currency, text(Places.label(Places.of(e)))]);
    const csv = Csv.write([header, ...body], excel ? ';' : ',');
    download(`cardshelf-${excel ? 'excel-' : ''}${today()}.csv`, (excel ? '\uFEFF' : '') + csv, 'text/csv');
  }

  function fileInput(id, handle) {
    $(id).onchange = async () => {
      const file = $(id).files[0];
      $(id).value = '';
      if (!file) return;
      $('data-status').textContent = 'Working…';
      try {
        $('data-status').textContent = await handle(await file.text());
      } catch (error) {
        $('data-status').textContent = error instanceof SyntaxError ? 'This file is damaged or not a backup.' : error.message;
      }
      App.refresh();
    };
  }

  // state of Sync -> [what is the matter, what it means]
  const STATES = {
    off: ['Not connected', ''],
    busy: ['Syncing…', ''],
    ok: ['Synced', 'This device is up to date.'],
    offline: ['Offline', 'Your changes are kept here and sent when you are online again.'],
    paused: ['Sync is asleep', 'Supabase pauses free projects after about a week without use. Your cards are safe on this device. Press “Wake up”, sign in on supabase.com and press “Resume” there.'],
    waking: ['Waiting for the project…', 'Press “Resume” on supabase.com. It can take a few minutes. Keep Cardshelf open: it checks every 20 seconds and then syncs by itself.'],
    signin: ['Please sign in again', 'The sign-in has expired. Press “Disconnect” and connect again. No cards are lost.'],
    error: ['Sync failed', ''],
  };

  function drawSync() {
    const { state, message } = Sync.status, connected = Sync.connected;
    const [title, text] = STATES[state];
    $('sync-form').hidden = connected;
    $('sync-actions').hidden = $('sync-facts').hidden = !connected;
    $('sync-state').className = `sync-state ${state}`;
    $('sync-status').textContent = title;
    $('sync-help').textContent = state === 'error' ? message : text;
    $('sync-wake').hidden = !['paused', 'waking'].includes(state);
    $('sync-wake').href = Sync.dashboard;
    $('sync-now').disabled = state === 'busy';
    $('sync-now-label').textContent = ['paused', 'waking'].includes(state) ? 'Check now' : 'Sync now';
    const waiting = Store.data.dirty.size;
    $('sync-last').textContent = Sync.last ? new Date(Sync.last).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : 'Never';
    $('sync-waiting').textContent = waiting ? plural(waiting, 'change') : 'Nothing';
    $('sync-account').textContent = Sync.config?.email || '';
    // A dot in the menu when sync needs the user.
    for (const button of document.querySelectorAll('nav button[data-view=data]')) {
      const attention = ['paused', 'signin', 'error'].includes(state);
      button.classList.toggle('attention', attention);
      button.title = attention ? `Settings: ${title}` : '';
    }
  }

  function setupSync() {
    $('sync-form').onsubmit = async (event) => {
      event.preventDefault();
      $('sync-status').textContent = 'Connecting…';
      try {
        await Sync.connect($('sync-url').value, $('sync-key').value, $('sync-email').value, $('sync-password').value);
        $('sync-password').value = '';
      } catch (error) {
        $('sync-status').textContent = error.state === 'paused'
          ? 'The project does not answer. Check the URL. If it is right, the project is probably paused: resume it on supabase.com.' : error.message;
      }
    };
    $('sync-now').onclick = Sync.now;
    $('sync-wake').onclick = () => Sync.wake(); // the link itself opens supabase.com
    $('sync-off').onclick = () => {
      if (!confirm('Stop syncing on this device? Your cards stay here.')) return;
      const { url, key, email } = Sync.config; // so only the password is needed to connect again
      Object.assign($('sync-url'), { value: url });
      Object.assign($('sync-key'), { value: key });
      Object.assign($('sync-email'), { value: email });
      Sync.disconnect();
    };
    Store.onChange(drawSync);
    Sync.init({
      onStatus: drawSync,
      onData: async () => { await Places.adopt(); App.refresh(); },
    });
  }

  // ---- second reader of the scanner

  function drawTimes() {
    const times = Scan.times(), rows = [['off', 'Without it'], ['on', 'With it']].filter(([kind]) => times[kind]);
    $('second-times').replaceChildren(...rows.map(([kind, label]) => {
      const { cards, found, ms } = times[kind];
      return el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: `${found} of ${plural(cards, 'card')} · ${Scan.seconds(ms / cards)} each` }));
    }));
    $('second-times').hidden = $('second-clear').hidden = !rows.length;
  }

  function setupSecond() {
    const button = $('second-reader'), state = (text) => { $('second-state').textContent = text; };
    button.checked = Scan.secondWanted();
    button.onchange = async () => {
      prefs.set('second-reader', button.checked ? 'on' : '');
      if (!button.checked) return state('');
      state('Getting the second reader ready…');
      const text = await SecondReader.prepare().then(() => 'Ready.', (error) => `${error.message} Until then, scanning works without it.`);
      if (button.checked) state(text);
    };
    $('second-clear').onclick = () => { prefs.set('scan-times', ''); drawTimes(); };
  }

  function init() {
    $('backup').onclick = () => download(`cardshelf-backup-${today()}.json`, JSON.stringify(Store.backup()), 'application/json');
    $('csv-out').onclick = () => exportCsv(false);
    $('excel-out').onclick = () => exportCsv(true);
    const theme = choice('theme', 'Appearance', { '': 'Auto', light: 'Light', dark: 'Dark' }, prefs.get('theme', ''));
    theme.onchange = () => setTheme(theme.value);
    $('theme').replaceChildren(theme);
    fileInput('restore', async (text) => { await Store.restore(JSON.parse(text)); await Places.adopt(); return 'Backup restored and merged.'; });
    fileInput('csv-in', importCsv);
    setupSync();
    setupSecond();
  }

  return { init, enter: drawTimes };
})();
