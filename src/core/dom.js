// Small DOM helpers. Text is always set as text, never as HTML.
// Globals: $, el, svg, icon, toast, image, art, fan, select, stepper, field, choice, setTheme, prefs
'use strict';
const $ = (id) => document.getElementById(id);
const prefs = {
  get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not essential */ } },
};

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

function svg(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

// An icon from the list at the top of index.html.
const icon = (name) => svg('svg', { class: 'icon', 'aria-hidden': 'true' }, svg('use', { href: `#i-${name}` }));

// 'light', 'dark' or '' for the setting of the device.
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  // The status bar of the phone; the values are --bg in styles.css.
  for (const meta of document.querySelectorAll('meta[name=theme-color]')) {
    meta.content = (theme || (meta.media.includes('dark') ? 'dark' : 'light')) === 'dark' ? '#0b0d17' : '#f4f3fc';
  }
  prefs.set('theme', theme);
}
setTheme(prefs.get('theme', '')); // here, so the page does not flash in the other colours

let toastTimer;
// "action" adds a button, for example { text: 'Undo', run }.
function toast(message, action) {
  const hide = () => { $('toast').hidden = true; };
  $('toast').replaceChildren(message);
  if (action) $('toast').append(el('button', { type: 'button', textContent: action.text, onclick: () => { hide(); action.run(); } }));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 8000 : 4000);
}

function image(src, name) {
  return src ? el('img', { src, alt: name, loading: 'lazy' }) : el('span', { className: 'noimg' });
}

// The picture of a card, with a coloured edge for foils. "extra" is laid over it.
// The browser takes the small or the sharp picture, depending on the size on screen.
function art(card, finish, ...extra) {
  const picture = image(card.thumb || card.image, card.name);
  if (card.thumb && card.image && card.image !== card.thumb) {
    picture.sizes = 'auto, 200px';
    picture.srcset = `${card.thumb} 146w, ${card.image} 488w`;
    picture.onerror = () => { picture.onerror = null; picture.srcset = ''; }; // offline: the small one may be stored
  }
  return el('span', { className: `art${finish === 'foil' || finish === 'etched' ? ' foil' : ''}` }, picture, ...extra);
}

// The three cards of the app icon, for empty screens.
const fan = () => el('div', { className: 'fan' }, el('i'), el('i'), el('i'));

function select(options, value) {
  const node = el('select', {}, ...Object.entries(options).map(([v, t]) => el('option', { value: v, textContent: t })));
  node.value = value;
  return node;
}

// A number field with − and + beside it.
function stepper(input) {
  const button = (name, label, step) => {
    const change = () => {
      const next = (Math.floor(Number(input.value)) || 0) + step;
      input.value = Math.min(input.max === '' ? Infinity : Number(input.max), Math.max(Number(input.min), next));
    };
    const node = el('button', { type: 'button', onclick: change }, icon(name));
    node.setAttribute('aria-label', label);
    return node;
  };
  return el('div', { className: 'stepper' }, button('minus', 'One less', -1), input, button('plus', 'One more', 1));
}

// A form field with its label above it.
function field(label, input, className = '') {
  const control = input.matches('input, select') ? input : input.querySelector('input[type=number]');
  control?.setAttribute('aria-label', label);
  return el('div', { className: `field ${className}` }, el('span', { textContent: label }), input);
}

// Like select(), but all options are visible side by side.
function choice(name, label, options, value) {
  const node = el('div', { className: 'segments' }, ...Object.entries(options).map(([v, t]) =>
    el('label', {}, el('input', { type: 'radio', name, value: v, checked: v === value }), el('span', { textContent: t }))));
  node.setAttribute('role', 'radiogroup');
  node.setAttribute('aria-label', label);
  Object.defineProperty(node, 'value', { get: () => node.querySelector('input:checked').value });
  return node;
}
