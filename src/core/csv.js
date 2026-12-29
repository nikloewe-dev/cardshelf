// CSV reading and writing (comma or semicolon, quoted fields).
// Global: Csv
'use strict';
const Csv = (() => {
  function parse(text) {
    text = text.replace(/^\uFEFF/, '');
    const firstLine = text.split('\n', 1)[0];
    const sep = firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
    const rows = [];
    let row = [], value = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch !== '"') value += ch;
        else if (text[i + 1] === '"') { value += '"'; i++; }
        else quoted = false;
      } else if (ch === '"' && value === '') quoted = true;
      else if (ch === sep) { row.push(value); value = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(value); rows.push(row); row = []; value = '';
      } else value += ch;
    }
    if (value !== '' || row.length) { row.push(value); rows.push(row); }
    const [header = [], ...body] = rows.filter((r) => r.some((v) => v.trim() !== ''));
    const names = header.map((h) => h.trim().toLowerCase());
    return body.map((r) => Object.fromEntries(names.map((n, i) => [n, (r[i] ?? '').trim()])));
  }

  const cell = (v) => {
    const s = String(v ?? '');
    return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const write = (rows, sep = ',') => rows.map((r) => r.map(cell).join(sep)).join('\r\n');

  return { parse, write };
})();
