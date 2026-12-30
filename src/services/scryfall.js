// Scryfall client. It only runs when the user presses a button.
// Scryfall allows 2 requests per second on the endpoints used here.
// Global: Scryfall. Uses: Store.priceRecord
'use strict';
const Scryfall = (() => {
  const API = 'https://api.scryfall.com';
  const GAP = 550;
  let queue = Promise.resolve();
  let nextAt = 0;
  let blockedUntil = 0;

  function request(url, options = {}) {
    const run = async () => {
      if (Date.now() < blockedUntil) throw new Error('Scryfall asked us to slow down. Try again in a minute.');
      await new Promise((r) => setTimeout(r, Math.max(0, nextAt - Date.now())));
      nextAt = Date.now() + GAP;
      let res;
      try {
        res = await fetch(url, { ...options, headers: { Accept: 'application/json', ...options.headers } });
      } catch {
        throw new Error('No connection to Scryfall. Check your internet.');
      }
      if (res.status === 429) {
        blockedUntil = Date.now() + 60000;
        throw new Error('Scryfall asked us to slow down. Try again in a minute.');
      }
      if (res.status === 404) return { data: [], not_found: [] };
      if (!res.ok) throw new Error(`Scryfall error ${res.status}.`);
      return res.json().catch(() => { throw new Error('Scryfall sent an unreadable answer. Try again.'); });
    };
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }

  const number = (v) => (v == null ? null : Number(v));

  function convert(c) {
    const images = c.image_uris || c.card_faces?.[0]?.image_uris || {};
    return {
      card: {
        id: c.id, name: c.name, set: c.set, setName: c.set_name, cn: c.collector_number,
        rarity: c.rarity, lang: c.lang, finishes: c.finishes || ['nonfoil'],
        type: c.type_line || '', colors: c.colors || c.card_faces?.[0]?.colors || [],
        // Double-faced cards have the cost on the front, a few layouts the mana value too.
        manaCost: c.mana_cost ?? c.card_faces?.[0]?.mana_cost ?? '', cmc: c.cmc ?? c.card_faces?.[0]?.cmc ?? 0,
        image: images.normal || '', thumb: images.small || images.normal || '',
        cardmarket: c.purchase_uris?.cardmarket || '', url: c.scryfall_uri || '',
      },
      price: Store.priceRecord(c.id, number(c.prices?.eur), number(c.prices?.eur_foil), Date.now()),
    };
  }

  const searches = new Map(); // same search within 24 h is answered from memory

  async function page(url) {
    const hit = searches.get(url);
    if (hit && Date.now() - hit.at < 86400000) return hit.value;
    const json = await request(url);
    const value = { results: json.data.map(convert), next: json.has_more ? json.next_page : null };
    searches.set(url, { at: Date.now(), value });
    return value;
  }

  function search(text) {
    const m = text.match(/^([a-z0-9]{2,6})\s+#?(\d+[a-z★]?)$/i);
    const q = m ? `set:${m[1]} cn:${m[2]}` : text;
    return page(`${API}/cards/search?${new URLSearchParams({ q: `${q} game:paper`, unique: 'prints', order: 'released' })}`);
  }

  // Closest English card name for a slightly misread one, or null.
  const names = new Map(); // a name is only asked for once

  async function fuzzyName(text) {
    if (!names.has(text)) {
      const json = await request(`${API}/cards/named?${new URLSearchParams({ fuzzy: text })}`);
      names.set(text, json.object === 'card' ? json.name : null);
    }
    return names.get(text);
  }

  // Cards whose German name contains the text: { name (English), printed (German) }.
  // Even a few letters match something, so the caller has to compare.
  async function germanNames(text) {
    const key = `de:${text}`;
    if (!names.has(key)) {
      const json = await request(`${API}/cards/search?${new URLSearchParams({ q: `lang:de ${text}` })}`);
      names.set(key, json.data.map((c) => ({
        name: c.name,
        printed: c.printed_name || c.card_faces?.[0]?.printed_name || c.name,
      })));
    }
    return names.get(key);
  }

  // Names of cards that contain the text (at most one page of them).
  async function englishNames(text) {
    const key = `en:${text}`;
    if (!names.has(key)) {
      const json = await request(`${API}/cards/search?${new URLSearchParams({ q: `name:"${text}" game:paper` })}`);
      names.set(key, json.data.map((c) => c.name));
    }
    return names.get(key);
  }

  // All English card names; asked for once while the app is open.
  async function cardNames() {
    if (!names.has('all')) names.set('all', (await request(`${API}/catalog/card-names`)).data);
    return names.get('all');
  }

  // "more" narrows it down, for example "cn:268": basic lands have hundreds of printings.
  // Quotation marks in a name (Henzie "Toolbox" Torre) would end it too early; Scryfall finds it without.
  const printings = (name, more = '') => page(`${API}/cards/search?${new URLSearchParams({ q: `!"${name.replace(/"/g, '')}" game:paper ${more}`.trim(), unique: 'prints', order: 'released' })}`);

  // Up to 75 identifiers per request.
  async function collection(identifiers, onBatch) {
    const missing = [];
    for (let i = 0; i < identifiers.length; i += 75) {
      const json = await request(`${API}/cards/collection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifiers: identifiers.slice(i, i + 75) }),
      });
      missing.push(...(json.not_found || []));
      await onBatch(json.data.map(convert), Math.min(i + 75, identifiers.length));
    }
    return missing;
  }

  return { search, more: page, collection, fuzzyName, germanNames, englishNames, cardNames, printings };
})();
