// A second text recognition for card names that card-reader.js cannot read: PaddleOCR
// (PP-OCRv5 mobile, Apache licence) on the device. About 16 MB, downloaded once.
// Better with old frames and with light letters on a light frame. Reads the name only.
// Global: SecondReader. Uses: CardReader. No screen code here.
'use strict';
const SecondReader = (() => {
  const RUNTIME = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
  // Fixed versions. sw.js keeps files from this address.
  const MODELS = 'https://huggingface.co/PaddlePaddle/';
  const FIND = `${MODELS}PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/`;
  const READ = `${MODELS}latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/`;
  const TOP = 0.2; // the name stands in this part of the card
  const HEIGHT = 48; // of a line of text, as the model wants it
  let ready = null;

  async function get(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }

  function library() {
    return window.ort || new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `${RUNTIME}ort.wasm.min.js`;
      script.onload = () => resolve(window.ort);
      script.onerror = () => { script.remove(); reject(new Error('not loaded')); };
      document.head.append(script);
    });
  }

  // The letters the model knows, from its description (a list in YAML). The first
  // place means "no letter", the last one is the space.
  function letters(text) {
    const lines = text.split(/\r?\n/), list = [''];
    for (let i = lines.findIndex((line) => line.includes('character_dict:')) + 1; i > 0 && /^\s*- /.test(lines[i] || ''); i++) {
      const value = lines[i].replace(/^\s*- /, '');
      list.push(value.startsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : value.startsWith('"') ? JSON.parse(value) : value);
    }
    return [...list, ' '];
  }

  // Downloads and starts the models, once.
  function prepare() {
    ready ||= (async () => {
      const ort = await library();
      ort.env.wasm.wasmPaths = RUNTIME;
      ort.env.wasm.numThreads = 1; // more need special headers, which GitHub Pages does not send
      ort.env.wasm.proxy = true; // works in the background, so the page stays usable
      const [alphabet, find, read] = await Promise.all([
        get(`${READ}inference.yml`).then((r) => r.text()).then(letters),
        ...[FIND, READ].map((model) => get(`${model}inference.onnx`).then((r) => r.arrayBuffer())),
      ]);
      const start = (model) => ort.InferenceSession.create(new Uint8Array(model));
      return { ort, alphabet, finder: await start(find), reader: await start(read) };
    })().catch(() => {
      ready = null;
      throw new Error('The second reader could not be loaded. The first time needs internet and about 16 MB.');
    });
    return ready;
  }

  // Part of a picture in the size and number format of a model.
  function tensor(ort, source, { x, y, w, h }, width, height, mean, spread) {
    const ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, x, y, w, h, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height), size = width * height, out = new Float32Array(size * 3);
    for (let i = 0; i < size; i++) for (let k = 0; k < 3; k++) out[k * size + i] = (data[i * 4 + 2 - k] / 255 - mean[k]) / spread[k]; // blue first
    return new ort.Tensor('float32', out, [1, 3, height, width]);
  }

  async function run(session, input) {
    const output = await session.run({ [session.inputNames[0]]: input });
    return output[session.outputNames[0]];
  }

  // Best letter at each place; the same letter twice in a row counts once.
  function decode(data, places, choices, alphabet) {
    let text = '', sum = 0, count = 0, last = 0;
    for (let i = 0; i < places; i++) {
      let best = 0;
      for (let c = 1; c < choices; c++) if (data[i * choices + c] > data[i * choices + best]) best = c;
      if (best && best !== last) {
        text += alphabet[best] ?? '';
        sum += data[i * choices + best];
        count++;
      }
      last = best;
    }
    return { text: text.trim(), trust: count ? sum / count * 100 : 0 };
  }

  async function readLine({ ort, alphabet, reader }, card, box) {
    const width = Math.max(HEIGHT, Math.min(1600, Math.round(HEIGHT * box.w / box.h)));
    const half = [0.5, 0.5, 0.5];
    const { data, dims } = await run(reader, tensor(ort, card, box, width, HEIGHT, half, half));
    return decode(data, dims[1], dims[2], alphabet);
  }

  // Boxes around the areas of a map (0 to 1 per pixel) that look like text.
  function areas(map, width, height) {
    const seen = new Uint8Array(map.length), boxes = [];
    for (let i = 0; i < map.length; i++) {
      if (seen[i] || map[i] < 0.3) continue;
      const open = [i];
      seen[i] = 1;
      let left = width, right = 0, top = height, bottom = 0, count = 0, sum = 0;
      while (open.length) {
        const at = open.pop(), x = at % width, y = Math.floor(at / width);
        count++;
        sum += map[at];
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
        for (const next of [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, at - width, at + width]) {
          if (next >= 0 && next < map.length && !seen[next] && map[next] >= 0.3) { seen[next] = 1; open.push(next); }
        }
      }
      if (count < 12 || sum / count < 0.5) continue;
      // The model marks only the core of the letters.
      const w = right - left + 1, h = bottom - top + 1, more = w * h * 0.75 / (w + h);
      boxes.push({ x: Math.max(0, left - more), y: Math.max(0, top - more), w: w + 2 * more, h: h + 2 * more });
    }
    return boxes;
  }

  // Words on the same line belong together.
  function rows(boxes) {
    const out = [];
    for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
      const row = out.find((r) => Math.min(r.y + r.h, box.y + box.h) - Math.max(r.y, box.y) > 0.5 * Math.min(r.h, box.h));
      if (!row) { out.push({ ...box }); continue; }
      const x = Math.min(row.x, box.x), y = Math.min(row.y, box.y);
      Object.assign(row, { x, y, w: Math.max(row.x + row.w, box.x + box.w) - x, h: Math.max(row.y + row.h, box.y + box.h) - y });
    }
    return out;
  }

  // Lines of text in the upper part of the card.
  async function findLines({ ort, finder }, card) {
    const part = { x: 0, y: 0, w: card.width, h: card.height * TOP };
    const width = 960, height = Math.max(32, Math.round(width * part.h / part.w / 32) * 32);
    const { data } = await run(finder, tensor(ort, card, part, width, height, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]));
    const sx = part.w / width, sy = part.h / height;
    return rows(areas(data, width, height).map((b) => ({ x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy })).filter((b) => b.h > card.height * 0.012))
      .map((b) => ({ ...b, w: Math.min(b.w, card.width * 0.86 - b.x) })) // without the mana cost
      .filter((b) => b.w > card.width * 0.06).slice(0, 4);
  }

  // Reads the name on a straightened card: { name, trust (0 to 100), others }.
  async function read(card) {
    const models = await prepare(), readings = [];
    const add = async (box) => {
      const { text, trust } = await readLine(models, card, box), name = CardReader.cleanName(text);
      if (name.length >= 3) readings.push({ name, trust: trust * Math.min(1, name.length / 5) });
      return trust > 97 && name.length > 3;
    };
    for (const box of await findLines(models, card)) await add(box);
    // Also where the name usually stands: letters far apart are not always found as one line.
    for (const [y, h] of [[0.042, 0.064], [0.034, 0.064], [0.05, 0.064], [0.03, 0.09]]) {
      if (await add({ x: card.width * 0.05, y: card.height * y, w: card.width * 0.74, h: card.height * h })) break;
    }
    const [best, ...rest] = readings.sort((a, b) => b.trust - a.trust);
    if (!best) return { name: '', trust: 0, others: [] };
    return { ...best, others: [...new Set(rest.map((r) => r.name))].filter((name) => name !== best.name) };
  }

  return { prepare, read, letters, decode, rows };
})();
