// Finds card names in spoken text. Speech recognition writes what it hears ("Soul Ring",
// "Rox Faith Mender"), so names are compared by their sound, not by their letters.
// No screen code.
// Global: VoiceNames. Uses: Scryfall
'use strict';
const VoiceNames = (() => {
  const VOWELS = 'aeiou';
  // Sounds that are easily mistaken for each other, S is "sh".
  const ALIKE = ['td', 'bp', 'gk', 'sS', 'fv', 'mn'];
  const SOUNDS = 'aeioutdbpgksSfvmnlrh';
  const COUNTS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    ein: 1, eine: 1, einen: 1, eins: 1, einmal: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10,
    twice: 2, zweimal: 2, dreimal: 3, viermal: 4, fünfmal: 5, sechsmal: 6, siebenmal: 7, achtmal: 8, neunmal: 9, zehnmal: 10,
  };
  const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const TIMES = ['times', 'time', 'mal', 'x', 'copies', 'copy'];
  const FILLERS = ['und', 'and', 'then', 'dann', 'noch', 'next', 'also', 'äh', 'ähm', 'uh', 'um'];
  const GOOD = 0.7; // less alike than this: not a card name
  const LONGEST = 9; // words in a name

  // ---- sounds

  // The rough sound of a text, for English and German: "Rhox" and "Rocks" are both "roks".
  function sound(text) {
    return text.toLowerCase().replace(/\d/g, (d) => ` ${DIGITS[d]} `).replace(/ß/g, 'ss').replace(/ä/g, 'e').replace(/ö/g, 'o').replace(/ü/g, 'u')
      .normalize('NFD').replace(/[^a-z]/g, '')
      .replace(/tsch|sch|tch|sh|ch/g, 'S').replace(/ph/g, 'f').replace(/th/g, 't').replace(/gh/g, 'g').replace(/wh/g, 'v').replace(/rh/g, 'r')
      .replace(/c(?=[eiy])/g, 's').replace(/ck|c|q/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's').replace(/w/g, 'v').replace(/[yj]/g, 'i')
      .replace(/(.)\1+/g, '$1').replace(/(?<=.{3}[^aeiou])e$/, '');
  }

  // What it costs to take one sound for another, or to leave one out.
  const swap = SOUNDS.split('').map((a) => SOUNDS.split('').map((b) => {
    if (a === b) return 0;
    if (VOWELS.includes(a) && VOWELS.includes(b)) return 0.35;
    if (ALIKE.some((pair) => pair.includes(a) && pair.includes(b))) return 0.4;
    return a + b === 'lr' || a + b === 'rl' ? 0.6 : 1;
  }));
  const drop = SOUNDS.split('').map((a) => (VOWELS.includes(a) ? 0.5 : a === 'h' ? 0.4 : 1));
  const numbers = (key) => Uint8Array.from(key, (c) => SOUNDS.indexOf(c));

  let row = new Float32Array(64), above = new Float32Array(64);
  // How alike two sounds are, 0 to 1; 0 as soon as it is clear that "least" is not reached.
  function alike(a, b, least = 0) {
    const longest = Math.max(a.length, b.length);
    if (!longest) return 0;
    const limit = (1 - least) * longest;
    if (b.length + 2 > row.length) { row = new Float32Array(b.length + 64); above = new Float32Array(b.length + 64); }
    above[0] = 0;
    for (let j = 0; j < b.length; j++) above[j + 1] = above[j] + drop[b[j]];
    for (let i = 0; i < a.length; i++) {
      let lowest = row[0] = above[0] + drop[a[i]];
      const costs = swap[a[i]], gone = drop[a[i]];
      for (let j = 0; j < b.length; j++) {
        row[j + 1] = Math.min(above[j] + costs[b[j]], above[j + 1] + gone, row[j] + drop[b[j]]);
        if (row[j + 1] < lowest) lowest = row[j + 1];
      }
      if (lowest > limit) return 0;
      [row, above] = [above, row];
    }
    return Math.max(0, 1 - above[b.length] / longest);
  }

  // ---- names

  // All card names, ready for find(). English ones come from Scryfall, German ones from a
  // file, as Scryfall has no list of them (how it was made is written there).
  let loading = null;
  function load() {
    loading ||= Promise.all([Scryfall.cardNames(), new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'assets/german-names.js';
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('The German card names could not be loaded.')); };
      document.head.append(script);
    })]).then(([english]) => prepare(english, GermanNames.trim().split('\n').map((line) => line.split('|'))))
      .catch((error) => { loading = null; throw error; });
    return loading;
  }

  // "english": names; "german": [printed name, English name]. Of cards with two faces the
  // front counts, and the whole name of split cards ("Fire // Ice") as well.
  function prepare(english, german = []) {
    const list = [];
    const put = (text, name, isGerman) => {
      const key = numbers(sound(text));
      if (key.length > 1) list.push({ key, text, name, german: isGerman });
    };
    for (const name of english) {
      if (/^A-/.test(name)) continue; // changed cards of the online game
      const faces = name.split(' // ');
      put(faces[0], name, false);
      if (faces.length > 1) put(faces.join(' '), name, false);
    }
    const shared = new Set(); // "Terror" is the same in both languages
    for (const [printed, name] of german) if (printed === name.split(' // ')[0]) shared.add(name); else put(printed, name, true);
    for (const entry of list) entry.same = !entry.german && shared.has(entry.name);
    return list;
  }

  // Share of equal pairs of letters, 0 to 1.
  function sameLetters(a, b) {
    if (a === b) return 1;
    let hits = 0;
    const pool = new Map();
    for (let i = 0; i < b.length - 1; i++) pool.set(b.slice(i, i + 2), (pool.get(b.slice(i, i + 2)) || 0) + 1);
    for (let i = 0; i < a.length - 1; i++) {
      const left = pool.get(a.slice(i, i + 2));
      if (left) { hits++; pool.set(a.slice(i, i + 2), left - 1); }
    }
    return 2 * hits / Math.max(1, a.length + b.length - 2);
  }

  // The names most like the text, best first: [{ name, text, german, same, score }].
  // "same": the English name is the German one, too.
  function closest(list, text, withGerman) {
    const key = numbers(sound(text)), letters = text.toLowerCase().replace(/[^\p{L}]/gu, '');
    if (!key.length) return [];
    const best = [];
    let least = 0.5;
    for (const entry of list) {
      if (entry.german && !withGerman) continue;
      const { length } = entry.key;
      if (Math.min(length, key.length) / Math.max(length, key.length) < least - 0.05) continue;
      const score = alike(key, entry.key, least);
      if (score < least) continue;
      if (best.some((b) => b.name === entry.name && b.score >= score)) continue;
      best.push({ name: entry.name, text: entry.text, german: entry.german, same: entry.same, score });
      best.sort((a, b) => b.score - a.score);
      if (best.length > 15) { best.length = 15; least = best[14].score; }
    }
    // The letters tell apart what sounds much the same.
    for (const b of best) b.score = b.score * 0.75 + sameLetters(letters, b.text.toLowerCase().replace(/[^\p{L}]/gu, '')) * 0.25;
    return best.sort((a, b) => b.score - a.score).slice(0, 4);
  }

  const count = (word) => (/^\d{1,2}$/.test(word) ? Number(word) : COUNTS[word] || 0);

  // The ways to understand some words: all of them are the name, or they start or end
  // with a number of copies ("two", "3 mal", "x 4") or with "foil".
  function meanings(words) {
    const out = [{ words, qty: 1, foil: false }];
    const more = (rest, extra) => { if (rest.length) out.push({ qty: 1, foil: false, ...extra, words: rest }); };
    if (FILLERS.includes(words[0]) && words.length > 1) return meanings(words.slice(1));
    const compact = words[0].match(/^(\d{1,2})x$/);
    const first = compact ? Number(compact[1]) : count(words[0]);
    if (first) more(words.slice(TIMES.includes(words[1]) ? 2 : 1), { qty: first });
    const last = words.at(-1), before = words.at(-2);
    if (TIMES.includes(last) && count(before || '')) more(words.slice(0, -2), { qty: count(before) });
    else if (['x', 'mal', 'times'].includes(before) && count(last)) more(words.slice(0, -2), { qty: count(last) });
    else if (/mal$|^twice$/.test(last) && count(last)) more(words.slice(0, -1), { qty: count(last) });
    for (const o of [...out]) {
      if (o.words[0] === 'foil') more(o.words.slice(1), { qty: o.qty, foil: true });
      else if (o.words.at(-1) === 'foil') more(o.words.slice(0, -1), { qty: o.qty, foil: true });
    }
    return out;
  }

  // The best card for some words, or null.
  function match(list, words, withGerman) {
    let best = null;
    for (const meaning of meanings(words)) {
      if (!meaning.words.length) continue;
      const names = closest(list, meaning.words.join(' '), withGerman);
      if (names[0] && (!best || names[0].score > best.score + 0.01)) {
        best = { ...names[0], qty: Math.max(1, meaning.qty), foil: meaning.foil, others: names.slice(1).map((n) => n.name) };
      }
    }
    return best;
  }

  // Cards named in a spoken text: [{ heard, name, german, qty, foil, score, others }].
  // "name" is null if nothing fits; "others" are the next best names. Several names may follow each other without a pause.
  function find(list, text, withGerman = false) {
    const words = [], ends = [];
    for (const part of text.replace(/[([*][^)\]*]*[)\]*]/g, ' ').split(/\s+/)) { // "[Music]" is no speech
      const word = part.toLowerCase().replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
      if (!word) { if (ends.length) ends[ends.length - 1] = true; continue; }
      words.push(word);
      ends.push(/[,.;:!?]$/.test(part));
    }
    if (!words.length || NOTHING.test(words.join(' '))) return [];
    const heard = (from, to) => words.slice(from, to).join(' ');
    const whole = match(list, words, withGerman);
    const unknown = { heard: heard(0, words.length), name: null, qty: whole?.qty || 1, others: whole ? [whole.name, ...whole.others] : [] };
    if (words.length === 1 || whole?.score >= 0.86) return [whole?.score >= limit(words) ? { ...unknown, ...whole } : unknown];

    // The best way to cut the words into names. A cut costs a little, less where the
    // speaker seems to have paused.
    const best = [{ value: 0, parts: [] }];
    for (let to = 1; to <= words.length; to++) {
      for (let from = Math.max(0, to - LONGEST); from < to; from++) {
        const span = words.slice(from, to);
        const found = from === 0 && to === words.length ? whole : match(list, span, withGerman);
        const right = found && found.score >= limit(span);
        const size = span.join('').length;
        const value = best[from].value + (right ? (found.score - 0.5) * size : 0) - (from ? (ends[from - 1] ? 0.4 : 2.5) : 0);
        if (!best[to] || value > best[to].value) best[to] = { value, parts: [...best[from].parts, { heard: heard(from, to), name: null, qty: 1, ...(right ? found : {}) }] };
      }
    }
    // A few words that fit nothing are noise next to a card. If they are most of the
    // text, the card was found by chance ("Long our elves": Lounge).
    const cards = best[words.length].parts.filter((p) => p.name);
    const letters = (texts) => texts.join('').replace(/ /g, '').length;
    return letters(cards.map((c) => c.heard)) >= letters(words) * 0.6 ? cards : [unknown];
  }

  // The same for a phrase written down in several languages: the text that fits card names
  // best counts. The others may still know what was meant.
  function findBest(list, texts, withGerman = false) {
    const letters = (text) => text.replace(/[^\p{L}\d]/gu, '').length;
    const tries = texts.map((text) => {
      const cards = find(list, text, withGerman);
      return { cards, value: cards.reduce((s, c) => s + (c.name ? c.score * letters(c.heard) : 0), 0) / (letters(text) || 1) };
    }).sort((a, b) => b.value - a.value);
    const [{ cards }, ...rest] = tries;
    if (tries.some((t) => !t.cards.length) && !cards.some((c) => c.score > 0.9)) return []; // noise in one language
    if (cards.length !== 1) return cards;
    const more = rest.filter((t) => t.cards.length === 1).flatMap(({ cards: [c] }) => [c.name, ...c.others].filter(Boolean));
    const [first, second, ...others] = cards[0].others;
    return [{ ...cards[0], others: [...new Set([first, more[0], second, more[1], ...others].filter((n) => n && n !== cards[0].name))].slice(0, 4) }];
  }

  // Speech recognition makes these up when it hears only noise.
  // (Card names do start with "You": "You See a Guard Approach".)
  const NOTHING = /^((you|bye|okay|thanks|danke)$|(thank you|thanks for watching|vielen dank|tschüss|untertitel|copyright)\b)/;

  // Short texts are like some name by chance.
  function limit(words) {
    const { length } = words.join('');
    return length <= 3 ? 0.85 : length <= 7 ? 0.76 : GOOD;
  }

  return { load, sound, prepare, closest, find, findBest };
})();
