// Statistics and value chart, computed only from stored data.
// Global: Stats. Uses: Collection.rows, CardDialog, App.show, core helpers
'use strict';
const Stats = (() => {
  const date = (d) => d.split('-').reverse().join('.');

  // Today's collection valued with the prices of each day on which some were fetched;
  // "limit" takes only the latest days.
  function series(rows, limit = Infinity) {
    const owned = rows.filter((r) => r.record);
    const days = [...new Set(owned.flatMap((r) => r.record.history.map((h) => h.d)))].sort().slice(-limit);
    return days.map((d) => ({
      d,
      value: owned.reduce((sum, r) => {
        const h = r.record.history.findLast((x) => x.d <= d) || r.record.history[0];
        return sum + (priceOf(h, r.e.finish) || 0) * r.e.qty;
      }, 0),
    }));
  }

  function chart(points) {
    const W = Math.max(260, Math.min(1200, ($('view-stats').clientWidth || 340) - 40)), H = 240, L = 8, R = 8, T = 18, B = 26;
    const values = points.map((p) => p.value);
    const pad = (Math.max(...values) - Math.min(...values)) * 0.25 || Math.max(...values) * 0.1 || 1;
    const min = Math.max(0, Math.min(...values) - pad), max = Math.max(...values) + pad;
    const time = (p) => Date.parse(p.d);
    const x = (p) => L + (time(p) - time(points[0])) / (time(points.at(-1)) - time(points[0])) * (W - L - R);
    const y = (v) => T + (1 - (v - min) / (max - min)) * (H - T - B);
    const label = (tx, ty, anchor, text) => { const t = svg('text', { x: tx, y: ty, 'text-anchor': anchor }); t.textContent = text; return t; };
    const cross = svg('line', { class: 'cross', y1: T, y2: H - B, x1: 0, x2: 0, visibility: 'hidden' });
    const dot = svg('circle', { class: 'dot', r: 5, cx: x(points.at(-1)), cy: y(points.at(-1).value) });
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Collection value over time' },
      ...[0, 0.5, 1].map((f) => svg('line', { class: 'gridline', x1: L, x2: W - R, y1: T + f * (H - T - B), y2: T + f * (H - T - B) })),
      label(L, T - 5, 'start', euro(max)), label(L, H - B - 5, 'start', euro(min)),
      label(L, H - 8, 'start', date(points[0].d)), label(W - R, H - 8, 'end', date(points.at(-1).d)),
      cross, svg('polyline', { class: 'line', points: points.map((p) => `${x(p)},${y(p.value)}`).join(' ') }), dot);
    const readout = el('div', { className: 'readout' });
    const pick = (p) => {
      readout.replaceChildren(el('strong', { textContent: euro(p.value) }), el('span', { className: 'meta', textContent: date(p.d) }));
      for (const [k, v] of Object.entries({ x1: x(p), x2: x(p) })) cross.setAttribute(k, v);
      dot.setAttribute('cx', x(p)); dot.setAttribute('cy', y(p.value));
    };
    root.onpointermove = root.onpointerdown = (event) => {
      const box = root.getBoundingClientRect();
      const at = (event.clientX - box.left) / box.width * W;
      cross.setAttribute('visibility', 'visible');
      pick(points.reduce((a, b) => (Math.abs(x(b) - at) < Math.abs(x(a) - at) ? b : a)));
    };
    root.onpointerleave = () => {
      cross.setAttribute('visibility', 'hidden');
      pick(points.at(-1));
    };
    pick(points.at(-1));
    return el('div', {}, readout, root,
      el('details', {}, el('summary', { textContent: 'Show as table' }),
        el('table', {}, el('tbody', {}, ...[...points].reverse().map((p) => el('tr', {}, el('td', { textContent: date(p.d) }), el('td', { textContent: euro(p.value) })))))));
  }

  // A list of cards; each opens its dialog.
  const ranking = (items, format) => items.map((r) => {
    const node = el('button', { className: 'rank', type: 'button' },
      art(r.card, r.e.finish),
      el('span', { className: 'name', textContent: r.card.name }),
      el('span', { className: 'meta', textContent: `${r.card.set.toUpperCase()} #${r.card.cn}${r.e.finish === 'nonfoil' ? '' : ` · ${FINISHES[r.e.finish]}`}` }),
      el('span', { className: 'amount' }, format(r)));
    node.onclick = () => CardDialog.edit(r);
    return node;
  });
  const panel = (title, className, ...children) => el('div', { className: `panel ${className}` }, el('h3', { textContent: title }), ...children);
  const change = (value) => el('span', { className: value > 0 ? 'up' : 'down', textContent: `${value > 0 ? '▲' : '▼'} ${euro(Math.abs(value))}` });

  function render() {
    const all = Collection.rows();
    const total = all.reduce((s, r) => s + r.total, 0);
    const bought = all.filter((r) => r.e.purchasePrice != null && r.e.currency === 'EUR' && r.price != null);
    const paid = bought.reduce((s, r) => s + r.e.purchasePrice * r.e.qty, 0);
    const now = bought.reduce((s, r) => s + r.total, 0);
    const gain = Math.round((now - paid) * 100) / 100 || 0; // never "-0,00 €"
    const tile = (label, value, className = '') => el('div', { className: 'panel' }, el('span', { className: 'label', textContent: label }), el('strong', { className, textContent: value }));

    const movers = all.map((r) => {
      const h = r.record?.history.slice(-2) || [];
      const [a, b] = h.map((x) => priceOf(x, r.e.finish));
      return { ...r, change: h.length === 2 && a != null && b != null ? (b - a) * r.e.qty : 0 };
    }).filter((r) => r.change).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 10);

    const points = series(all);
    const title = el('h2', { className: 'title', textContent: 'Stats' });
    if (!all.length) {
      const scan = el('button', { type: 'button', className: 'primary', onclick: () => App.show('scan') }, icon('scan'), 'Scan cards');
      $('view-stats').replaceChildren(title, el('div', { className: 'empty' }, fan(),
        el('strong', { textContent: 'Nothing to count yet' }), 'Value, gains and your most valuable cards appear here once you have added cards.',
        el('div', { className: 'toolbar' }, scan)));
      return;
    }
    $('view-stats').replaceChildren(title,
      el('div', { className: 'tiles' }, tile('Value', euro(total)),
        bought.length > 0 && tile(`Paid (${plural(bought.length, 'entry', 'entries')})`, euro(paid)),
        bought.length > 0 && tile('Gain / loss', `${gain >= 0 ? '+' : ''}${euro(gain)}`, gain >= 0 ? 'up' : 'down')),
      el('div', { className: 'stats' },
        panel('Value over time', 'wide',
          points.length > 1 ? chart(points) : el('p', { className: 'hint', textContent: 'The chart appears once prices were fetched on two different days.' }),
          points.length > 1 && el('p', { className: 'hint', textContent: 'Your current cards, valued with the prices of each date.' })),
        panel('Most valuable', '', ...ranking([...all].filter((r) => r.total > 0).sort((a, b) => b.price - a.price).slice(0, 10),
          (r) => `${r.e.qty > 1 ? `${r.e.qty} × ` : ''}${euro(r.price)}`)),
        movers.length > 0 && panel('Biggest changes since the fetch before', '', ...ranking(movers, (r) => change(r.change)))));
  }

  return { render, series };
})();
