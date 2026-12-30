// Finds cards in a photo and straightens them, and notices when the picture of
// the live camera has changed. Plain pixel work: no network, no screen code.
// A card found is a "quad": its corners [x, y] in the order top left, top right,
// bottom right, bottom left. Top and bottom may be swapped: see turn().
// Global: CardFinder. Uses no other module
'use strict';
const CardFinder = (() => {
  const LOOK = 800; // long side of the reduced picture that is searched
  const WIDTH = 1000, HEIGHT = 1397; // size of a straightened card

  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const area = (points) => Math.abs(points.reduce((s, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    return s + x * ny - nx * y;
  }, 0)) / 2;
  const centre = (quad) => [0, 1].map((k) => quad.reduce((s, p) => s + p[k], 0) / 4);
  const turn = (quad) => [quad[2], quad[3], quad[0], quad[1]]; // by 180 degrees

  function contains(quad, [x, y]) {
    return quad.every(([ax, ay], i) => {
      const [bx, by] = quad[(i + 1) % 4];
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0;
    });
  }

  // On a black table the black border cannot be seen and the quad is only the frame
  // inside it. This returns the whole card, worked out from the top edge: the lower
  // edge is unreliable, as the small text there belongs to the shape or not.
  function aroundFrame([a, b, c, d]) {
    const unit = ([x, y]) => { const l = Math.hypot(x, y); return [x / l, y / l]; };
    const width = distance(a, b) / 0.926, height = width * 88 / 63;
    const right = unit([b[0] - a[0], b[1] - a[1]]), down = unit([d[0] - a[0] + c[0] - b[0], d[1] - a[1] + c[1] - b[1]]);
    const at = (u, v) => [0, 1].map((k) => a[k] + right[k] * width * (u - 0.037) + down[k] * height * (v - 0.027));
    return [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
  }

  // With more room above, in case the outline starts only below the name.
  function withTop([a, b, c, d]) {
    const up = (p, q) => [0, 1].map((k) => p[k] + (p[k] - q[k]) * 0.07);
    return [up(a, d), up(b, c), c, d];
  }

  // ---- black and white masks (1 = may belong to a card)

  // Red, green and blue as separate planes, slightly blurred against noise.
  function planes(data, w, h) {
    return [0, 1, 2].map((channel) => {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sum = 0, n = 0;
          for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
            for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) { sum += data[(v * w + u) * 4 + channel]; n++; }
          }
          out[y * w + x] = sum / n;
        }
      }
      return out;
    });
  }

  // Everything with this value spreads by r pixels in each direction.
  function spread(mask, w, h, r, value) {
    // One line of pixels: "left" counts how far the value still reaches, in both directions.
    const line = (from, to, start, step, count) => {
      for (const way of [1, -1]) {
        let left = 0;
        for (let k = 0, i = way > 0 ? start : start + step * (count - 1); k < count; k++, i += step * way) {
          if (from[i] === value) left = r + 1;
          if (left > 0) { to[i] = value; left--; }
        }
      }
    };
    const across = mask.slice();
    for (let y = 0; y < h; y++) line(mask, across, y * w, 1, w);
    const out = across.slice();
    for (let x = 0; x < w; x++) line(across, out, x, w, h);
    return out;
  }

  function edgeStrength(rgb, w, h) {
    const out = new Uint16Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        for (const p of rgb) out[i] = Math.max(out[i], Math.abs(p[i + 1] - p[i - 1]) + Math.abs(p[i + w] - p[i - w]));
      }
    }
    return out;
  }

  // What cannot be reached from the border of the photo without crossing an edge.
  function enclosed(edges, limit, w, h) {
    const wall = spread(edges.map((v) => (v > limit ? 1 : 0)), w, h, 1, 1);
    return spread(filled(wall, w, h), w, h, 2, 0); // the wall was that much too thick; also cuts thin bridges
  }

  // The mask without holes: dark artwork inside a bright frame belongs to the card.
  function filled(wall, w, h) {
    const inside = new Uint8Array(w * h).fill(1);
    const stack = new Int32Array(w * h);
    let size = 0;
    const visit = (i) => { if (inside[i] && !wall[i]) { inside[i] = 0; stack[size++] = i; } };
    for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (size) {
      const i = stack[--size], x = i % w;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < (h - 1) * w) visit(i + w);
    }
    return inside;
  }

  // Without tails and bridges up to 2 r wide: reflections, edges of sleeves and pages.
  const trimmed = (mask, w, h, r) => spread(spread(mask, w, h, r, 0), w, h, r, 1);

  // What differs from the usual colour along the border of the photo.
  function unlikeBorder(rgb, w, h) {
    const far = new Uint8Array(w * h);
    for (const p of rgb) {
      const rim = [];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x += (y < 6 || y >= h - 6 || x < 5 || x >= w - 6 ? 1 : Math.max(1, w - 11))) rim.push(p[y * w + x]);
      }
      const usual = rim.sort((a, b) => a - b)[rim.length >> 1];
      for (let i = 0; i < far.length; i++) far[i] = Math.max(far[i], Math.abs(p[i] - usual));
    }
    return (limit) => trimmed(far.map((v) => (v > limit ? 1 : 0)), w, h, 2);
  }

  // ---- from a mask to quads

  // Outline points of every connected area that is large enough.
  function shapes(mask, w, h) {
    const left = mask.slice(), queue = new Int32Array(w * h), found = [];
    for (let start = 0; start < left.length; start++) {
      if (!left[start]) continue;
      let size = 0;
      const visit = (i) => { if (left[i]) { left[i] = 0; queue[size++] = i; } };
      visit(start);
      for (let k = 0; k < size; k++) {
        const i = queue[k], x = i % w;
        if (x > 0) visit(i - 1);
        if (x < w - 1) visit(i + 1);
        if (i >= w) visit(i - w);
        if (i < (h - 1) * w) visit(i + w);
      }
      if (size < w * h * 0.005) continue;
      const rows = Array.from({ length: h }, () => [w, -1]), columns = Array.from({ length: w }, () => [h, -1]);
      for (let k = 0; k < size; k++) {
        const x = queue[k] % w, y = (queue[k] - x) / w;
        if (x < rows[y][0]) rows[y][0] = x;
        if (x > rows[y][1]) rows[y][1] = x;
        if (y < columns[x][0]) columns[x][0] = y;
        if (y > columns[x][1]) columns[x][1] = y;
      }
      const outline = [];
      rows.forEach(([a, b], y) => { if (b >= 0) outline.push([a, y + 0.5], [b + 1, y + 0.5]); });
      columns.forEach(([a, b], x) => { if (b >= 0) outline.push([x + 0.5, a], [x + 0.5, b + 1]); });
      found.push({ size, outline });
    }
    return found;
  }

  function hull(points) {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length > 1) {
          const [a, b] = out.slice(-2);
          if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
          out.pop();
        }
        out.push(p);
      }
      return out.slice(0, -1);
    };
    return [...half(sorted), ...half(sorted.reverse())]; // clockwise on the screen
  }

  // Corners are round, so the straight middle of each side decides where it runs.
  function sharpen(quad, outline, tolerance) {
    const sides = quad.map((a, i) => {
      const b = quad[(i + 1) % 4], length = distance(a, b);
      const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
      const near = outline.filter(([x, y]) => {
        const along = (x - a[0]) * dx + (y - a[1]) * dy, off = (x - a[0]) * dy - (y - a[1]) * dx;
        return along > length * 0.15 && along < length * 0.85 && Math.abs(off) < length * tolerance;
      });
      if (near.length < 8) return [a, dx, dy];
      const mx = near.reduce((s, p) => s + p[0], 0) / near.length, my = near.reduce((s, p) => s + p[1], 0) / near.length;
      let xx = 0, yy = 0, xy = 0;
      for (const [x, y] of near) { xx += (x - mx) ** 2; yy += (y - my) ** 2; xy += (x - mx) * (y - my); }
      const angle = Math.atan2(2 * xy, xx - yy) / 2;
      return [[mx, my], Math.cos(angle), Math.sin(angle)];
    });
    return sides.map(([b, bx, by], i) => {
      const [a, ax, ay] = sides[(i + 3) % 4];
      const cross = ax * by - ay * bx;
      if (Math.abs(cross) < 0.3) return quad[i];
      const t = ((b[0] - a[0]) * by - (b[1] - a[1]) * bx) / cross;
      return [a[0] + ax * t, a[1] + ay * t];
    });
  }

  // The shape as a quad, or null if it does not look like a card.
  function asCard({ size, outline }, w, h) {
    const around = hull(outline);
    const touches = [around.some((p) => p[0] < 6), around.some((p) => p[1] < 6), around.some((p) => p[0] > w - 6), around.some((p) => p[1] > h - 6)];
    if (touches.filter(Boolean).length > 1) return null; // cut off, or simply the whole photo
    const covered = area(around);
    if (size < covered * 0.5) return null;

    // The longest line is one diagonal; the points farthest from it are the other corners.
    let longest = 0, a, c;
    for (const p of around) for (const q of around) { const d = distance(p, q); if (d > longest) { longest = d; a = p; c = q; } }
    const side = (p) => (c[0] - a[0]) * (p[1] - a[1]) - (c[1] - a[1]) * (p[0] - a[0]);
    const b = around.reduce((m, p) => (side(p) < side(m) ? p : m)), d = around.reduce((m, p) => (side(p) > side(m) ? p : m));
    if (side(b) >= 0 || side(d) <= 0) return null;
    let quad = sharpen(sharpen([a, b, c, d], outline, 0.05), outline, 0.015);

    const [s0, s1, s2, s3] = quad.map((p, i) => distance(p, quad[(i + 1) % 4]));
    if (Math.min(s0, s2) < Math.max(s0, s2) * 0.75 || Math.min(s1, s3) < Math.max(s1, s3) * 0.75) return null;
    const ratio = Math.min(s0 + s2, s1 + s3) / Math.max(s0 + s2, s1 + s3); // a card has 0.716
    if (!(ratio > 0.6 && ratio < 0.84)) return null;
    const fill = covered / area(quad);
    if (!(fill > 0.94 && fill < 1.04)) return null;

    if (s0 + s2 > s1 + s3) quad = [quad[1], quad[2], quad[3], quad[0]]; // short side on top
    return quad[0][1] + quad[1][1] > quad[2][1] + quad[3][1] ? turn(quad) : quad;
  }

  // The same card is found several times, and so are pictures inside of cards.
  function distinct(quads) {
    const sorted = quads.map((quad) => ({ quad, size: area(quad), at: centre(quad) })).sort((a, b) => b.size - a.size);
    const kept = [];
    for (const q of sorted) {
      if (kept.some((k) => contains(k.quad, q.at))) continue;
      // Filled by two cards or more: this is a group of cards that touch. (Artwork and
      // text box of a single card leave more room.)
      const inner = [];
      for (const o of sorted) {
        if (o.size < q.size * 0.6 && contains(q.quad, o.at) && !inner.some((i) => contains(i.quad, o.at))) inner.push(o);
      }
      if (inner.length < 2 || inner.reduce((s, o) => s + o.size, 0) < q.size * 0.85) kept.push(q);
    }
    // Cards in one photo have about the same size.
    const usual = kept[kept.length >> 1]?.size;
    return kept.filter((k) => k.size > usual * 0.45 && k.size < usual * 2.2).map((k) => clearest(k, sorted));
  }

  // How far the quad is from a rectangle, compared with its size.
  const skew = ([a, b, c, d], size) => Math.hypot(a[0] + c[0] - b[0] - d[0], a[1] + c[1] - b[1] - d[1]) / Math.sqrt(size);

  // Is "inner" the coloured frame of the card "outer"? It has its fixed place inside the
  // black border; only the lower edge differs, as the small text there belongs to it or not.
  function framed(outer, inner) {
    const at = projection(outer), height = distance(outer[0], outer[3]);
    const fits = (corner, u, ...heights) => heights.some((v) => distance(at(u, v), inner[corner]) < height * (corner < 2 ? 0.02 : 0.03));
    return fits(0, 0.037, 0.027) && fits(1, 0.963, 0.027) && fits(2, 0.963, 0.9, 0.93, 0.96) && fits(3, 0.037, 0.9, 0.93, 0.96);
  }

  // The largest shape around a card may include its sleeve, a reflection or the edges of
  // cards below it. Better is an outline with the frame of a card inside, one that most
  // limits agree on, and one that is most like a rectangle.
  function clearest(largest, all) {
    const same = all.filter((o) => o.size > largest.size * 0.6 && contains(largest.quad, o.at));
    const worth = ({ quad, size }) => {
      const near = Math.sqrt(size) * 0.03;
      const votes = same.filter((o) => o.quad.every((p, i) => distance(p, quad[i]) < near)).length;
      const whole = same.some((o) => o.size > size * 0.75 && o.size < size * 0.9 && framed(quad, o.quad));
      return Math.min(votes, 4) + (whole ? 5 : 0) - skew(quad, size) * 25;
    };
    return same.reduce((best, o) => (worth(o) > worth(best) ? o : best), largest);
  }

  // ---- cards in rows, as in a binder: the others tell where one must be

  const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  const card = (quad) => ({ quad, size: area(quad), at: centre(quad) });
  const moved = ({ quad, at }, [x, y], scale = 1) => quad.map((p) => [x + (p[0] - at[0]) * scale, y + (p[1] - at[1]) * scale]);

  // Share of the outline that runs along edges in the picture, up to 1. The worst
  // side counts as much as all together. Edges just outside count against it: there
  // is the plain border of the card, while lines inside of the card have others near.
  function support(quad, edges, w, h) {
    const at = (x, y) => {
      const u = Math.round(x), v = Math.round(y);
      return u >= 0 && v >= 0 && u < w && v < h ? Math.min(50, edges[v * w + u]) : 0;
    };
    const sides = quad.map((a, i) => {
      const b = quad[(i + 1) % 4], length = distance(a, b), high = distance(quad[1], quad[2]);
      const ox = (b[1] - a[1]) / length * high, oy = (a[0] - b[0]) / length * high; // outwards
      let sum = 0;
      for (let k = 0; k < 40; k++) {
        const t = 0.1 + k * 0.02, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
        sum += at(x, y) - (at(x + ox * 0.018, y + oy * 0.018) + at(x + ox * 0.027, y + oy * 0.027) + at(x + ox * 0.036, y + oy * 0.036)) / 3;
      }
      return sum / 2000;
    });
    return (sides.reduce((s, v) => s + v) / 4 + Math.min(...sides)) / 2;
  }

  // Lays the outline of a well found card near "at" and fits it to the edges there.
  function fitted(model, at, edges, w, h) {
    let best = null;
    const attempt = (quad) => {
      const score = support(quad, edges, w, h);
      if (!best || score > best.score) best = { quad, score };
    };
    const reach = Math.round(Math.sqrt(model.size) * 0.1);
    for (let scale = 0.9; scale < 1.11; scale += 0.02) {
      for (let y = -reach; y <= reach; y += 2) for (let x = -reach; x <= reach; x += 2) attempt(moved(model, [at[0] + x, at[1] + y], scale));
    }
    // Every corner on its own: the view is not exactly from above.
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) {
        const { quad } = best;
        for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) attempt(quad.map((p, k) => (k === i ? [p[0] + x, p[1] + y] : p)));
      }
    }
    return { ...card(best.quad), score: best.score };
  }

  function completed(cards, edges, w, h) {
    const usual = median(cards.map((c) => c.size));
    const good = cards.filter((c) => skew(c.quad, c.size) < 0.06 && c.size > usual * 0.75 && c.size < usual * 1.35);
    if (good.length < 2) return cards;
    // Empty places reach about 0.05. Of two cards the less clear one counts.
    const clear = good.map((c) => support(c.quad, edges, w, h)).sort((p, q) => p - q);
    const needed = Math.max(0.12, clear[(clear.length - 1) >> 1] * 0.6);
    const [a, b, , d] = good[0].quad, wide = distance(a, b), high = distance(a, d);
    const all = [...good];
    // The two cards nearby: one may be a frame only, the other a whole card.
    const nearby = (at) => [...all].sort((p, q) => distance(p.at, at) - distance(q.at, at)).slice(0, 2);
    const free = (at) => all.every((c) => distance(c.at, at) > wide * 0.75);
    const place = (at, least = needed) => {
      if (!free(at)) return false;
      const found = nearby(at).map((c) => fitted(c, at, edges, w, h)).reduce((p, q) => (q.score > p.score ? q : p));
      if (found.score < least || !free(found.at) || found.quad.some(([x, y]) => x < 0 || y < 0 || x > w || y > h)) return false;
      return all.push(found);
    };
    // Steps from card to card along a row and along a column.
    const step = (corner, length) => {
      const [ux, uy] = [(corner[0] - a[0]) / length, (corner[1] - a[1]) / length];
      const steps = all.flatMap((p) => all.map((q) => [q.at[0] - p.at[0], q.at[1] - p.at[1]])).filter(([x, y]) => {
        const along = x * ux + y * uy;
        return along > length * 0.95 && along < length * 1.6 && Math.abs(x * uy - y * ux) < length * 0.2;
      });
      return steps.length ? [0, 1].map((k) => median(steps.map((s) => s[k]))) : null;
    };
    // Badly shaped ones first: they are kept only where nothing better fits.
    const doubtful = [];
    for (const c of cards) {
      if (good.includes(c)) continue;
      if (c.size > usual * 0.75 && c.size < usual * 1.35 && skew(c.quad, c.size) < 0.12) {
        if (!place(c.at, support(c.quad, edges, w, h) * 1.1)) all.push(c);
      } else doubtful.push(c);
    }
    let changed = true;
    while (changed) {
      changed = false;
      let across = step(b, wide), down = step(d, high);
      // Only one row or one column is known: the gaps are about the same both ways.
      const other = (known, length, corner, own) => {
        const share = (Math.hypot(...known) - length + own) / own;
        return [0, 1].map((k) => (corner[k] - a[k]) * share);
      };
      if (across && !down) down = other(across, wide, d, high);
      else if (down && !across) across = other(down, high, b, wide);
      const steps = [across, down].filter(Boolean).flatMap(([x, y]) => [[x, y], [-x, -y]]);
      for (const c of [...all]) for (const [x, y] of steps) if (place([c.at[0] + x, c.at[1] + y])) changed = true;
      if (!changed && doubtful.length) {
        const c = doubtful.shift();
        if (!place(c.at) && free(c.at)) all.push(c);
        changed = true;
      }
    }
    return all;
  }

  // Row by row, from left to right.
  function inReadingOrder(cards) {
    const rows = [];
    for (const card of [...cards].sort((a, b) => a.at[1] - b.at[1])) {
      const row = rows.at(-1);
      if (row && card.at[1] - row[0].at[1] < Math.sqrt(card.size) * 0.6) row.push(card); else rows.push([card]);
    }
    return rows.flatMap((row) => row.sort((a, b) => a.at[0] - b.at[0])).map((card) => card.quad);
  }

  // "data" holds red, green, blue, alpha per pixel, as in ImageData.
  function search(data, w, h) {
    const rgb = planes(data, w, h);
    const edges = edgeStrength(rgb, w, h), differing = unlikeBorder(rgb, w, h);
    // No single limit suits every table and light, so several are tried.
    const plain = [...[12, 24, 48].map((limit) => enclosed(edges, limit, w, h)), ...[25, 50, 75, 100, 130].map(differing)];
    const masks = [...plain, ...plain.map((mask) => trimmed(filled(mask, w, h), w, h, 8))];
    const quads = masks.flatMap((mask) => shapes(mask, w, h)).map((shape) => asCard(shape, w, h)).filter(Boolean);
    const cards = distinct(quads);
    return inReadingOrder(cards.length > 1 ? completed(cards, edges, w, h) : cards);
  }

  // ---- pictures

  // All cards in a photo or camera picture, as quads in its own pixels.
  function find(source, width, height) {
    const scale = Math.min(1, LOOK / Math.max(width, height));
    const w = Math.round(width * scale), h = Math.round(height * scale);
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return search(ctx.getImageData(0, 0, w, h).data, w, h).map((quad) => quad.map(([x, y]) => [x * width / w, y * height / h]));
  }

  // Maps positions on the card (0 to 1) to positions in the picture.
  function projection([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
    const ax = x1 - x2, bx = x3 - x2, sx = x0 - x1 + x2 - x3;
    const ay = y1 - y2, by = y3 - y2, sy = y0 - y1 + y2 - y3;
    const den = ax * by - bx * ay;
    const g = (sx * by - bx * sy) / den, k = (ax * sy - sx * ay) / den;
    return (u, v) => {
      const z = g * u + k * v + 1;
      return [((x1 - x0 + g * x1) * u + (x3 - x0 + k * x3) * v + x0) / z, ((y1 - y0 + g * y1) * u + (y3 - y0 + k * y3) * v + y0) / z];
    };
  }

  // The card as if photographed from straight above.
  function straighten(source, width, height, quad) {
    const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 2), y0 = Math.max(0, Math.floor(Math.min(...ys)) - 2);
    const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + 2), y1 = Math.min(height, Math.ceil(Math.max(...ys)) + 2);
    // Only this part of the photo is unpacked: large photos would need too much memory.
    const scale = Math.min(1, HEIGHT / distance(quad[0], quad[3]));
    const w = Math.max(2, Math.round((x1 - x0) * scale)), h = Math.max(2, Math.round((y1 - y0) * scale));
    const part = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const partCtx = part.getContext('2d', { willReadFrequently: true });
    partCtx.imageSmoothingQuality = 'high';
    partCtx.drawImage(source, x0, y0, x1 - x0, y1 - y0, 0, 0, w, h);
    const from = partCtx.getImageData(0, 0, w, h).data;

    const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const image = ctx.createImageData(WIDTH, HEIGHT), to = image.data;
    const place = projection(quad.map(([x, y]) => [(x - x0) * w / (x1 - x0), (y - y0) * h / (y1 - y0)]));
    for (let y = 0, o = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++, o += 4) {
        const [px, py] = place((x + 0.5) / WIDTH, (y + 0.5) / HEIGHT);
        const sx = Math.min(w - 1.001, Math.max(0, px - 0.5)), sy = Math.min(h - 1.001, Math.max(0, py - 0.5));
        const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
        const i = (iy * w + ix) * 4, below = i + w * 4;
        for (let c = 0; c < 3; c++) {
          to[o + c] = (from[i + c] * (1 - fx) + from[i + 4 + c] * fx) * (1 - fy) + (from[below + c] * (1 - fx) + from[below + 4 + c] * fx) * fy;
        }
        to[o + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // ---- live camera

  // A tiny grey copy of one part of the picture, for comparing.
  let small;
  function glance(source, { x, y, width, height }) {
    small ||= Object.assign(document.createElement('canvas'), { width: 24, height: 33 }).getContext('2d', { willReadFrequently: true });
    small.imageSmoothingQuality = 'high';
    small.drawImage(source, x, y, width, height, 0, 0, 24, 33);
    const px = small.getImageData(0, 0, 24, 33).data;
    return Array.from({ length: px.length / 4 }, (_, i) => 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
  }

  const mean = (list) => list.reduce((s, v) => s + v, 0) / list.length;
  // Average difference; a change of the whole brightness does not count.
  function difference(a, b) {
    const shift = mean(a) - mean(b);
    return mean(a.map((v, i) => Math.abs(v - b[i] - shift)));
  }

  // Says for each picture of the camera whether there is something new to read:
  // 'moving', 'empty' (a plain surface), 'same' (already dealt with) or 'new'.
  function watcher() {
    let previous = null, handled = null, still = 0;
    return {
      next(picture) {
        still = previous && difference(picture, previous) < 8 ? still + 1 : 0;
        previous = picture;
        // A hand or another card was there: from now on nothing counts as known.
        if (handled && difference(picture, handled) > 20) handled = null;
        if (still < 2) return 'moving';
        if (difference(picture, picture.map(() => 0)) < 6) return 'empty';
        return handled && difference(picture, handled) < 14 ? 'same' : 'new';
      },
      handled(picture) { handled = picture; },
    };
  }

  return { search, find, straighten, turn, aroundFrame, withTop, area, centre, contains, glance, watcher };
})();
