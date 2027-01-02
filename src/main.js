// Start-up, navigation and redrawing. Loaded last.
// Global: App
'use strict';
const App = (() => {
  // Call after anything changed stored data.
  function refresh() {
    Collection.render();
    Decks.refresh();
    Scan.refresh();
    if (!$('view-stats').hidden) Stats.render();
  }

  function draw(view, detail) {
    for (const button of document.querySelectorAll('nav button')) {
      const active = button.dataset.view === view;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    }
    for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== `view-${view}`;
    if (view === 'collection') Collection.show(detail); else Collection.leave();
    if (view === 'scan') Scan.enter(); else Scan.leave();
    if (view === 'decks') Decks.render();
    if (view === 'stats') Stats.render();
    if (view === 'data') Settings.enter();
    if (view === 'add') Search.enter();
    scrollTo(0, 0);
  }

  // The view is part of the address, so "back" and reloading work as expected.
  // "detail" is the open folder of the collection: #collection/<id>.
  const address = (view, detail) => `#${view}${detail ? `/${encodeURIComponent(detail)}` : ''}`;
  function current() {
    const [, view, detail] = location.hash.match(/^#(\w+)(?:\/(.+))?$/) || [];
    if (!view || !$(`view-${view}`)) return ['collection', ''];
    try { return [view, decodeURIComponent(detail || '')]; } catch { return [view, '']; }
  }
  function show(view, detail = '') {
    if (address(view, detail) !== address(...current())) history.pushState(null, '', address(view, detail));
    draw(view, detail);
  }

  // A click beside the dialog closes it, but not a drag that only ends there.
  function closeBeside(dialog) {
    let pressed = false;
    dialog.onpointerdown = (event) => { pressed = event.target === dialog; };
    dialog.onclick = (event) => { if (pressed && event.target === dialog) dialog.close(); };
  }

  async function start() {
    try {
      await Store.open();
      await Places.adopt();
    } catch {
      document.querySelector('main').textContent = 'This browser does not allow saving data. Leave private mode and reload.';
      return;
    }
    navigator.storage?.persist?.();

    for (const button of document.querySelectorAll('nav button')) button.onclick = () => show(button.dataset.view);
    window.addEventListener('popstate', () => { $('dialog').close(); draw(...current()); });
    closeBeside($('dialog'));
    Collection.init();
    Search.init();
    CardDrop.init();
    Scan.init();
    Settings.init();
    Scan.refresh();
    draw(...current());

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {}); // offline use is optional
  }

  start();
  return { refresh, show };
})();
