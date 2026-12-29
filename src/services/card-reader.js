// Reads a card picture on the device (Tesseract.js from jsDelivr) and finds
// the matching printing. No camera or screen code here.
// Global: CardReader. Uses: Store, Scryfall
'use strict';
const CardReader = (() => {
  const LIBRARY = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  // Parts of a card, as fractions of its width and height.
  const NAME = { x: 0.065, y: 0.042, w: 0.72, h: 0.064 };
  const INFO = { x: 0.035, y: 0.915, w: 0.43, h: 0.062 };
  const LANGS = { EN: 'en', DE: 'de', FR: 'fr', IT: 'it', ES: 'es', SP: 'es', PT: 'pt', JA: 'ja', JP: 'ja', KO: 'ko', KR: 'ko', RU: 'ru', CS: 'zhs', CT: 'zht' };
  let workerPromise;

  function worker() {
    workerPromise ||= new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve();
      const script = document.createElement('script');
      script.src = LIBRARY;
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('Text recognition could not be loaded. The first scan needs internet.')); };
      document.head.append(script);
    }).then(() => window.Tesseract.createWorker('eng')).catch((error) => { workerPromise = null; throw error; });
    return workerPromise;
  }

  // Crops one part, enlarges it and turns it into black text on white.
  function prepare(card, part, scale) {
    const w = Math.round(card.width * part.w), h = Math.round(card.height * part.h);
    const out = Object.assign(document.createElement('canvas'), { width: w * scale + 20, height: h * scale + 20 });
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(card, Math.round(card.width * part.x), Math.round(card.height * part.y), w, h, 10, 10, w * scale, h * scale);
    const image = ctx.getImageData(10, 10, w * scale, h * scale);
    const px = image.data;
    const gray = new Uint8Array(px.length / 4);
    const histogram = new Array(256).fill(0);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
      histogram[gray[i]]++;
    }
    // Otsu's method: the threshold that separates text and background best.
    const sum = histogram.reduce((s, n, v) => s + n * v, 0);
    let below = 0, belowSum = 0, best = 0, threshold = 127;
    for (let v = 0; v < 256; v++) {
      below += histogram[v]; belowSum += v * histogram[v];
      const above = gray.length - below;
      if (!below || !above) continue;
      const spread = below * above * (belowSum / below - (sum - belowSum) / above) ** 2;
      if (spread > best) { best = spread; threshold = v; }
    }
    let dark = 0;
    for (const g of gray) if (g <= threshold) dark++;
    const invert = dark > gray.length / 2;
    for (let i = 0; i < gray.length; i++) {
      const value = (gray[i] <= threshold) !== invert ? 0 : 255;
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = value;
    }
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.putImageData(image, 10, 10);
    return out;
  }

  function parseInfo(text) {
    // Zeros in the number are often read as the letter O.
    const upper = text.toUpperCase().replace(/\b[O\d]{2,}\b/g, (s) => s.replace(/O/g, '0'));
    const code = upper.match(new RegExp(`\\b([A-Z0-9]{3,4})\\b[^\\n]{0,5}?\\b(${Object.keys(LANGS).join('|')})\\b`));
    const number = upper.match(/(\d{1,4})\s*\/\s*\d{2,4}/) || upper.match(/\b[CURMSLTBP]\s+(\d{1,6})\b/)
      || upper.match(/(?:^|\s)(\d{3,4})(?=\s|$)/m);
    return {
      set: code ? code[1].toLowerCase() : null,
      lang: code ? LANGS[code[2]] : null,
      cn: number ? String(Number(number[1])) : null,
    };
  }

  const cleanName = (text) => text.replace(/’/g, "'").split('\n').map((line) => {
    const words = line.replace(/[^\p{L}' ,-]/gu, ' ').split(/\s+/).filter((word) => word.length > 1 || /^[aAI]$/.test(word));
    // Card names never end in a lower-case word; such endings are misread symbols.
    while (words.length > 1 && /^\p{Ll}/u.test(words.at(-1))) words.pop();
    return words.join(' ').replace(/^[ ,'-]+|[ ,'-]+$/g, '');
  }).sort((a, b) => b.length - a.length)[0] || '';

  // Share of common letter pairs, 0 to 1.
  function similar(a, b) {
    const pairs = (s) => {
      const t = s.toLowerCase().split(' // ')[0].replace(/[^\p{L}]/gu, '');
      return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
    };
    const x = pairs(a), y = pairs(b);
    if (!x.length || !y.length) return 0;
    const pool = [...y];
    let hits = 0;
    for (const p of x) { const i = pool.indexOf(p); if (i >= 0) { hits++; pool.splice(i, 1); } }
    return (2 * hits) / (x.length + y.length);
  }

  // Second attempt for old frames: grey with more contrast instead of black and white.
  function soften(card, part, scale) {
    const w = Math.round(card.width * part.w), h = Math.round(card.height * part.h);
    const out = Object.assign(document.createElement('canvas'), { width: w * scale, height: h * scale });
    const ctx = out.getContext('2d');
    ctx.filter = 'grayscale(1) contrast(1.6)';
    ctx.drawImage(card, Math.round(card.width * part.x), Math.round(card.height * part.y), w, h, 0, 0, w * scale, h * scale);
    return out;
  }

  // One card after the other: the settings of the text recognition are shared.
  let queue = Promise.resolve();
  function read(card) {
    const result = queue.then(() => readNow(card));
    queue = result.catch(() => {});
    return result;
  }

  async function readNow(card) {
    const ocr = await worker();
    await ocr.setParameters({ tessedit_pageseg_mode: '7' });
    let top = (await ocr.recognize(prepare(card, NAME, 2))).data;
    if (cleanName(top.text).length < 3) top = (await ocr.recognize(soften(card, NAME, 2))).data;
    await ocr.setParameters({ tessedit_pageseg_mode: '6' });
    const bottom = await ocr.recognize(prepare(card, INFO, 3));
    // "trust": how sure the text recognition is about the name, 0 to 100.
    return { name: cleanName(top.text), trust: top.confidence ?? 50, ...parseInfo(bottom.data.text) };
  }

  // Name, set and number were read: enough to look the card up.
  const complete = (info) => Boolean(info.set && info.cn && info.name.length >= 3);

  // Two readings that show the same card. Chance results differ from each other.
  const agree = (a, b) => Boolean((a.set && a.cn && a.set === b.set && a.cn === b.cn)
    || (a.name.length >= 4 && b.name.length >= 4 && similar(a.name, b.name) > 0.8));

  // "pictures" are functions that make a picture of the same card (another crop, or
  // turned around). They are tried until one is clearly readable; the best reading counts.
  async function readBest(pictures) {
    const worth = (info) => (info.set ? 2 : 0) + (info.cn ? 0.5 : 0) + (info.name.length >= 3 ? info.trust / 50 : 0);
    let best = null;
    for (const picture of pictures) {
      const info = await read(picture());
      if (!best || worth(info) > worth(best)) best = info;
      if (complete(info) || (info.name.length >= 4 && info.trust >= 85)) break;
    }
    return best;
  }

  // A card stored earlier needs no request.
  async function bySetNumber(set, cn) {
    const card = [...Store.data.cards.values()].find((c) => c.set === set && c.cn === cn);
    const price = card && Store.data.prices.get(card.id);
    if (price) return { card, price };
    return (await Scryfall.search(`${set} ${cn}`)).results[0] || null;
  }

  // English name for a German reading, only if the German name really looks like it.
  // Without this, a few misread letters would turn up as some random card.
  async function fromGerman(text) {
    let found = await Scryfall.germanNames(text);
    // A misread first letter finds nothing; the rest of the name still does.
    if (!found.length && text.length > 5) found = await Scryfall.germanNames(text.slice(1));
    const scored = found.map((c) => ({ name: c.name, score: similar(text, c.printed) }));
    const [best] = scored.sort((a, b) => b.score - a.score);
    return best?.score > 0.6 ? best.name : null;
  }

  // Returns { matches, sure }: the best candidate comes first.
  async function identify(info) {
    let direct = null;
    if (info.set && info.cn) direct = await bySetNumber(info.set, info.cn);
    if (direct && similar(direct.card.name, info.name) > 0.6) return { matches: [direct], sure: true };
    let name = null;
    if (info.name.length >= 3) {
      name = await Scryfall.fuzzyName(info.name) || await fromGerman(info.name);
    }
    if (direct && name === direct.card.name) return { matches: [direct], sure: true };
    if (!name) return { matches: direct ? [direct] : [], sure: false };
    const { results } = await Scryfall.printings(name);
    // With the right name and number, one misread letter in the set code does not matter.
    const nearSet = (set) => info.set?.length === set.length && [...set].filter((c, i) => c !== info.set[i]).length <= 1;
    const rank = (r) => {
      const number = r.card.cn === info.cn;
      if (r.card.set === info.set || (number && nearSet(r.card.set))) return number ? 3 : 2;
      return number || nearSet(r.card.set) ? 1 : 0;
    };
    // Within the set, low numbers are the usual version, high ones special versions.
    const place = (r) => (nearSet(r.card.set) ? parseInt(r.card.cn, 10) || 0 : 0);
    const matches = [...results].sort((a, b) => rank(b) - rank(a) || place(a) - place(b)).slice(0, 12);
    if (direct && !matches.some((m) => m.card.id === direct.card.id)) matches.push(direct);
    return { matches, sure: matches.length === 1 || (matches[0] && rank(matches[0]) === 3) };
  }

  function cardCanvas(source, x, y, width, height) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1000, height: 1397 });
    canvas.getContext('2d').drawImage(source, x, y, width, height, 0, 0, 1000, 1397);
    return canvas;
  }

  return { worker, parseInfo, cleanName, similar, complete, agree, readBest, identify, cardCanvas };
})();
