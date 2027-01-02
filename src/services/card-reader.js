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
  const readable = (error, text) => (error instanceof Error ? error : new Error(text)); // Tesseract reports plain texts

  function worker() {
    workerPromise ||= new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve();
      const script = document.createElement('script');
      script.src = LIBRARY;
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('Text recognition could not be loaded. The first scan needs internet.')); };
      document.head.append(script);
    // German as well: without it ä, ö, ü and ß are misread.
    // Without "errorHandler" an interrupted download of the languages is never reported.
    }).then(() => new Promise((resolve, reject) => {
      window.Tesseract.createWorker(['deu', 'eng'], 1, { errorHandler: reject }).then(resolve, reject);
    })).catch((error) => {
      workerPromise = null;
      throw readable(error, 'Text recognition could not be loaded. The first scan needs internet.');
    });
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

  // ---- only the letters of the name

  // The frame around the name, the artwork and reflections disturb the text recognition.
  // So the letters are picked out first: parts of about the same height that stand on
  // one line. Works for dark and light letters, and if the crop is a little off.
  // "gray" holds one value per pixel. Returns { x, y, w, h, mask, letters } or null.
  function textLine(gray, w, h, light) {
    // Compared with the surroundings, not with one limit, because of shadows and glare.
    const sums = new Float64Array((w + 1) * (h + 1)), R = 24;
    for (let y = 0; y < h; y++) {
      for (let x = 0, row = 0; x < w; x++) { row += gray[y * w + x]; sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row; }
    }
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
        const mean = (sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        const over = gray[y * w + x] - mean;
        if (light ? over > 14 : over < -14) mask[y * w + x] = 1;
      }
    }

    const parts = [], label = new Uint16Array(w * h), stack = [];
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || label[start] || parts.length > 60000) continue;
      const part = { id: parts.length + 1, x0: w, x1: 0, y0: h, y1: 0, size: 0 };
      parts.push(part);
      label[start] = part.id;
      stack.push(start);
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i - x) / w;
        part.size++;
        part.x0 = Math.min(part.x0, x); part.x1 = Math.max(part.x1, x);
        part.y0 = Math.min(part.y0, y); part.y1 = Math.max(part.y1, y);
        for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
          for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
            const k = v * w + u;
            if (mask[k] && !label[k]) { label[k] = part.id; stack.push(k); }
          }
        }
      }
    }

    const letters = parts.filter((p) => {
      const wide = p.x1 - p.x0 + 1, high = p.y1 - p.y0 + 1;
      return high >= 13 && high <= 52 && wide >= 4 && wide <= 130 && p.y0 > 0 && p.y1 < h - 1 && p.size > wide * high * 0.15;
    }).sort((a, b) => a.x0 - b.x0);
    // Letters on one line without a large gap; the one with the most letters is the name.
    let best = [];
    letters.forEach((seed, at) => {
      const line = [seed];
      // To the right, then to the left; "base" follows a line that is a little crooked.
      for (const way of [1, -1]) {
        let base = seed.y1, edge = way > 0 ? seed.x1 : seed.x0;
        for (let i = at + way; letters[i]; i += way) {
          const p = letters[i], gap = way > 0 ? p.x0 - edge : edge - p.x1;
          if (gap > 42) break;
          const below = p.y1 - base;
          if (Math.abs(below) < 7) base = p.y1;
          else if (!(below > 0 && below < 20 && p.y0 < base - 12)) continue; // R, H, y hang below the line
          line.push(p);
          edge = way > 0 ? Math.max(edge, p.x1) : Math.min(edge, p.x0);
        }
      }
      if (line.length > best.length) best = line.sort((a, b) => a.x0 - b.x0);
    });
    if (best.length < 3) return null;
    const x0 = best[0].x0, x1 = Math.max(...best.map((p) => p.x1)), y0 = Math.min(...best.map((p) => p.y0)), y1 = Math.max(...best.map((p) => p.y1));
    // Points of umlauts, commas, hyphens and letters that hang below the line.
    const small = parts.filter((p) => p.size >= 6 && p.x0 >= x0 - 2 && p.x1 <= x1 + 14 && p.y0 >= y0 - 14 && p.y1 <= y1 + 14 && p.y1 - p.y0 < 60);
    const ids = new Set([...best, ...small].map((p) => p.id));
    return { x: x0, y: Math.max(0, y0 - 14), w: Math.min(w, x1 + 15) - x0, h: Math.min(h, y1 + 15) - Math.max(0, y0 - 14), mask: label.map((id) => (ids.has(id) ? 1 : 0)), letters: best.length };
  }

  // The name as clean black letters on white, or null. The part of the card that is
  // searched is generous: the outline of the card is not always exact.
  function cleanLine(card, light) {
    const w = 780, h = 180;
    const cut = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
    cut.drawImage(card, card.width * 0.02, 0, card.width * 0.78, card.height * 0.129, 0, 0, w, h);
    const image = cut.getImageData(0, 0, w, h), px = image.data;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const line = textLine(gray, w, h, light);
    if (!line) return null;
    for (let i = 0; i < gray.length; i++) px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = line.mask[i] ? 0 : 255;
    cut.putImageData(image, 0, 0);
    const out = Object.assign(document.createElement('canvas'), { width: line.w * 2 + 60, height: line.h * 2 + 60 });
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cut.canvas, line.x, line.y, line.w, line.h, 30, 30, line.w * 2, line.h * 2);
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
    // Card names never end in a lower-case word; short endings like that are misread symbols.
    while (words.length > 1 && /^\p{Ll}{1,4}$/u.test(words.at(-1))) words.pop();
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
    const result = queue.then(() => readNow(card)).catch((error) => { throw readable(error, 'The text recognition failed. Try again.'); });
    queue = result.catch(() => {});
    return result;
  }

  async function readNow(card) {
    const ocr = await worker();
    await ocr.setParameters({ tessedit_pageseg_mode: '7' });
    // Several ways to prepare the name, until one is read well.
    let top = null;
    for (const picture of [() => cleanLine(card, false), () => prepare(card, NAME, 2), () => cleanLine(card, true), () => soften(card, NAME, 2)]) {
      const canvas = picture();
      if (!canvas) continue;
      const { data } = await ocr.recognize(canvas);
      const name = cleanName(data.text), trust = name.length < 3 ? 0 : data.confidence ?? 50;
      if (!top || trust > top.trust) top = { name, trust };
      if (trust >= 80) break;
    }
    await ocr.setParameters({ tessedit_pageseg_mode: '6' });
    const bottom = await ocr.recognize(prepare(card, INFO, 3));
    // "trust": how sure the text recognition is about the name, 0 to 100.
    return { ...top, ...parseInfo(bottom.data.text), picture: card };
  }

  // Name, set and number were read: enough to look the card up.
  const complete = (info) => Boolean(info.set && info.cn && info.name.length >= 3);

  // "pictures" are functions that make a picture of the same card (another crop, or
  // turned around). They are tried until one is clearly readable. The name and the line
  // with set and number may be readable in different crops, so the best of each counts.
  // "second" (optional) reads the name in a picture another way: { name, trust, others } or
  // null. It is asked where the name is unclear, and a clear answer ends the search.
  async function readBest(pictures, second) {
    let name = null, line = null, good = 0, guess = null;
    const all = [];
    const worth = (info) => (info.set ? 2 : 0) + (info.cn ? 1 : 0);
    for (const picture of pictures) {
      const info = await read(picture());
      all.push(info);
      if (!name || info.trust > name.trust) name = info;
      if (!line || worth(info) > worth(line)) line = info;
      if (second && info.trust < 80) {
        const other = await second(info.picture);
        if (other?.trust >= 90) return { ...line, ...other, picture: info.picture, second: true };
        if (other?.name && !(guess?.trust >= other.trust)) guess = { ...other, picture: info.picture };
      }
      if (info.name.length >= 4 && info.trust >= 80) good++;
      // One more crop for the set and number, but not all of them.
      if (complete({ ...line, name: name.name }) || good >= 2) break;
    }
    // Other readings of the name: one of them may be right where the best has a mistake.
    const others = [...new Set(all.filter((i) => i.trust >= 60 && i.name !== name.name).sort((a, b) => b.trust - a.trust).map((i) => i.name))];
    return { ...name, set: line.set, cn: line.cn, lang: line.lang, others, guess };
  }

  // ---- comparing pictures

  // Parts of the card: left, top, right, bottom. Borders and text boxes make most cards
  // look alike (unrelated ones reach 0.6 on average), so the artwork tells whether it is
  // this card at all; the whole card also shows which frame it has.
  const ART = [0.1, 0.13, 0.9, 0.53], WHOLE = [0.08, 0.06, 0.92, 0.92];

  // Colours at a grid of points on that part, without its overall brightness and
  // contrast. "scale", "x" and "y" move the grid: the outline may be a little off.
  const COLUMNS = 18, ROWS = 18;
  function colours({ data, width, height }, [x0, y0, x1, y1], scale = 1, x = 0, y = 0) {
    const out = new Float32Array(COLUMNS * ROWS * 3);
    for (let r = 0, o = 0; r < ROWS; r++) {
      for (let c = 0; c < COLUMNS; c++) {
        const u = 0.5 + (x0 + (x1 - x0) * c / (COLUMNS - 1) - 0.5) * scale + x, v = 0.5 + (y0 + (y1 - y0) * r / (ROWS - 1) - 0.5) * scale + y;
        const i = (Math.min(height - 1, Math.max(0, Math.round(v * height))) * width + Math.min(width - 1, Math.max(0, Math.round(u * width)))) * 4;
        out[o++] = data[i]; out[o++] = data[i + 1]; out[o++] = data[i + 2];
      }
    }
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      for (let i = k; i < out.length; i += 3) sum += out[i];
      for (let i = k; i < out.length; i += 3) out[i] -= sum / (out.length / 3);
    }
    const length = Math.hypot(...out) || 1;
    return out.map((v) => v / length);
  }

  function reduced(source) {
    const ctx = Object.assign(document.createElement('canvas'), { width: 100, height: 140 }).getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, 100, 140);
    return ctx.getImageData(0, 0, 100, 140);
  }

  async function thumbnail(url) {
    const image = Object.assign(new Image(), { crossOrigin: 'anonymous', src: url });
    await Promise.race([image.decode(), new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), 8000); })]);
    return reduced(image);
  }

  // How much the photo looks like each of the cards: { art, whole }, both -1 to 1, or null
  // if unknown. The pictures come from Scryfall's file server, which has no limit on requests.
  async function likeness(picture, cards) {
    if (!picture) return cards.map(() => null);
    const photo = reduced(picture);
    const grids = (part) => {
      const out = [];
      for (const scale of [0.92, 1, 1.08]) {
        for (let y = -0.06; y < 0.07; y += 0.02) for (let x = -0.04; x < 0.05; x += 0.02) out.push(colours(photo, part, scale, x, y));
      }
      return out;
    };
    const art = grids(ART), whole = grids(WHOLE);
    const best = (list, wanted) => Math.max(...list.map((grid) => grid.reduce((s, v, i) => s + v * wanted[i], 0)));
    return Promise.all(cards.map(async (card) => {
      try {
        const wanted = await thumbnail(card.thumb);
        return { art: best(art, colours(wanted, ART)), whole: best(whole, colours(wanted, WHOLE)) };
      } catch {
        return null;
      }
    }));
  }

  // A card stored earlier needs no request.
  async function bySetNumber(set, cn) {
    const card = [...Store.data.cards.values()].find((c) => c.set === set && c.cn === cn);
    const price = card && Store.data.prices.get(card.id);
    if (price) return { card, price };
    return (await Scryfall.search(`${set} ${cn}`)).results[0] || null;
  }

  // { name (English), score } for a German reading, only if the German name really looks like it.
  // Without this, a few misread letters would turn up as some random card.
  // One wrong letter and Scryfall finds nothing, so parts of the reading are tried
  // too: without the first letter (often misread), single words, the start of the
  // longest word. A part matches many cards, so it has to look much more alike.
  async function fromGerman(text) {
    const words = text.split(/[ ,-]+/).sort((a, b) => b.length - a.length);
    const parts = [text.slice(1), ...words, words[0].slice(0, Math.ceil(words[0].length * 0.6))];
    const tries = [text, ...new Set(parts.filter((part) => part.length >= 5 && part !== text))].slice(0, 4);
    for (const part of tries) {
      const scored = (await Scryfall.germanNames(part)).map((c) => ({ name: c.name, score: similar(text, c.printed) }));
      const [best] = scored.sort((a, b) => b.score - a.score);
      if (best?.score > (part === text ? 0.6 : 0.8)) return best;
    }
    return null;
  }

  // English name for a reading with mistakes: cards with the start of one of its words
  // are compared with the whole reading ("Wahestone Gargovle").
  async function fromParts(text) {
    const starts = text.split(/[ ,-]+/).filter((word) => word.length >= 5).sort((a, b) => b.length - a.length).slice(0, 2)
      .map((word) => word.slice(0, Math.max(4, Math.ceil(word.length * 0.5))));
    for (const start of starts) {
      const [best] = (await Scryfall.englishNames(start)).map((name) => ({ name, score: similar(text, name) })).sort((a, b) => b.score - a.score);
      if (best?.score > 0.65) return best.name;
    }
    return null;
  }

  // Artwork: the right card reaches 0.65 to 0.95, others 0.2 on average and hardly ever 0.55.
  const ALIKE = 0.6, UNLIKE = 0.3;

  // Returns { matches, sure }: the best candidate comes first. Sets info.lang to
  // German if the name read is a German one.
  async function identify(info) {
    let direct = null, german = null, corrected = false;
    if (info.set && info.cn) direct = await bySetNumber(info.set, info.cn);
    if (direct && similar(direct.card.name, info.name) > 0.6) return { matches: [direct], sure: true };
    let name = null;
    if (info.name.length >= 3) {
      name = await Scryfall.fuzzyName(info.name);
      // The line that states the language is often unreadable, so a reading unlike
      // the English name is also looked up as a German one.
      if (!name || similar(info.name, name) < 0.6) {
        german = await fromGerman(info.name);
        if (german) {
          name = german.name;
          info.lang ||= 'de';
        } else if ((info.trust ?? 0) >= 60) {
          let better = null;
          for (const text of (info.others || []).slice(0, 2)) {
            const found = await Scryfall.fuzzyName(text);
            if (found && similar(text, found) >= 0.6) { better = found; break; }
          }
          better ||= await fromParts(info.name);
          if (better) { name = better; corrected = true; }
        }
      } else if (!info.lang && similar(info.name, name) < 1) {
        // Some German names are nearly the English one: "Finaler Showdown".
        const same = (await Scryfall.germanNames(info.name)).find((c) => c.name === name);
        if (same && similar(info.name, same.printed) > similar(info.name, name)) info.lang = 'de';
      }
    }
    if (direct && name === direct.card.name) return { matches: [direct], sure: true };
    // Scryfall finds a card for nearly any letters. If the name is not much like what
    // was read, the picture has to agree. (Some cards do have a second name.)
    const plausible = Boolean(name && (german || corrected || similar(info.name, name) >= 0.5));
    if (!name) {
      const [value] = direct ? await likeness(info.picture, [direct.card]) : [];
      return { matches: direct && (!value || value.art >= ALIKE) ? [direct] : [], sure: false };
    }
    let { results, next } = await Scryfall.printings(name);
    // A basic land has more printings than Scryfall lists at once.
    if (next && (info.cn || info.set)) {
      const fitting = (await Scryfall.printings(name, info.cn ? `cn:${info.cn}` : `set:${info.set}`)).results;
      results = [...fitting, ...results.filter((r) => !fitting.some((f) => f.card.id === r.card.id))];
    }
    // With the right name and number, one misread letter in the set code does not matter.
    const nearSet = (set) => info.set?.length === set.length && [...set].filter((c, i) => c !== info.set[i]).length <= 1;
    const rank = (r) => {
      if (r === direct) return 0; // another card has this number: it was misread, or the name was
      const number = r.card.cn === info.cn;
      if (r.card.set === info.set || (number && nearSet(r.card.set))) return number ? 3 : 2;
      return number || nearSet(r.card.set) ? 1 : 0;
    };
    // Within the set, low numbers are the usual version, high ones special versions.
    const place = (r) => (nearSet(r.card.set) ? parseInt(r.card.cn, 10) || 0 : 0);
    const candidates = [...results].sort((a, b) => rank(b) - rank(a) || place(a) - place(b)).slice(0, 60);
    const closeness = Math.max(german?.score ?? 0, similar(info.name, name));
    if (direct && closeness < 0.85) candidates.push(direct);

    // Set and number are often too small to read: then the picture decides.
    const values = await likeness(info.picture, candidates.map((m) => m.card));
    const alike = new Map(candidates.map((m, i) => [m, values[i]]));
    const top = Math.max(...values.map((v) => v?.art ?? 0));
    if (!plausible && top < ALIKE) return { matches: [], sure: false };
    // A name with mistakes and clearly another picture: some other card.
    if (closeness < 0.85 && top < UNLIKE && values.some(Boolean)) return { matches: [], sure: false };
    // Promos and special editions come after the usual card.
    const special = ({ card }) => (card.set.length > 3 || /\D/.test(card.cn) ? 0.06 : 0);
    const look = (m) => (alike.get(m) ? (alike.get(m).art + alike.get(m).whole) / 2 : 0);
    const score = new Map(candidates.map((m) => [m, look(m) + [0, 0.1, 0.25, 0.6][rank(m)] - special(m)]));
    const best = Math.max(...score.values());
    // Reprints with the same artwork differ too little for a photo: then the newest
    // comes first, as in "results".
    const group = (m) => (best - score.get(m) < 0.05 ? 0 : 1);
    const matches = candidates.sort((a, b) => group(a) - group(b)
      || (group(a) ? score.get(b) - score.get(a) : results.indexOf(a) - results.indexOf(b))).slice(0, 12);
    const [first] = matches;
    if (!first) return { matches, sure: false };
    const certain = closeness >= 0.85 || (plausible && (top >= ALIKE || !values.some(Boolean)));
    const looksRight = alike.get(first)?.art >= ALIKE && candidates.every((m) => m === first || (alike.get(m) && look(first) - look(m) > 0.15));
    return { matches, sure: looksRight || (certain && (matches.length === 1 || rank(first) === 3)) };
  }
  function cardCanvas(source, x, y, width, height) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1000, height: 1397 });
    canvas.getContext('2d').drawImage(source, x, y, width, height, 0, 0, 1000, 1397);
    return canvas;
  }

  return { worker, textLine, cleanLine, parseInfo, cleanName, similar, readBest, identify, cardCanvas };
})();
