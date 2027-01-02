// Scan view with three modes: "single" (one card, camera or photo), "several" (one
// photo of many cards) and "voice" (see voice.js). All cards go to the list (scan-tray.js).
// Photos are read one after the other; more can be taken meanwhile.
// Global: Scan. Uses: Voice, CardFinder, CardReader, SecondReader, CardDrop, ScanTray, Move.placeField
'use strict';
const Scan = (() => {
  const HINTS = {
    single: 'Scanning works best with good light, no glare and cards with a collector number at the bottom.',
    several: 'Lay the cards side by side on a plain surface, with a finger’s width between them, or photograph a binder page. Up to about 9 cards per photo: the names must be sharp.',
    voice: Voice.HINT,
  };
  const NO_CARDS = 'No cards found. Lay them apart on a plain surface that differs from the card borders, and photograph from straight above.';
  const place = Move.placeField(); // where scanned cards go
  let mode = 'single';
  let stream = null;
  let photos = []; // not read yet: { file, mode, guided, finish }, compressed because many may wait
  let working = false;
  let problem = ''; // Scryfall did not answer: the photos waiting are read, but not looked up
  let second = null; // the second reader, if it is switched on and ready
  let cameraRun = 0; // raised by stop(), so a camera that opens late is closed again

  const video = () => $('video');
  const narrow = () => matchMedia('(max-width: 899px)').matches; // one column, as in styles.css
  const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const status = (text) => { $('scan-status').textContent = text; };
  const wantedFinish = () => ($('scan-foil').checked ? 'foil' : 'nonfoil');

  // The largest card shape in the middle; "part" is the share of the picture it may fill.
  function frame(w, h, partW = 1, partH = 1) {
    const height = Math.min(h * partH, w * partW * 88 / 63);
    const width = height * 63 / 88;
    return { x: (w - width) / 2, y: (h - height) / 2, width, height };
  }
  // The frame shown over the camera picture. It leaves room around it: a tilted card must
  // not reach beyond the picture, or its outline is not found.
  const guide = (w, h) => frame(w, h, 0.72, 0.78);

  function layout() {
    const { videoWidth: w, videoHeight: h } = video();
    if (!w) return;
    $('camera-box').style.aspectRatio = `${w} / ${h}`;
    // On the phone smaller, so the buttons below stay in sight.
    const part = narrow() ? 52 : 62;
    $('camera-box').style.maxWidth = `calc(${part}vh * ${w / h})`;
    const f = guide(w, h);
    Object.assign($('guide').style, { left: `${f.x / w * 100}%`, top: `${f.y / h * 100}%`, width: `${f.width / w * 100}%`, height: `${f.height / h * 100}%` });
  }

  function stop() {
    cameraRun++;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    $('camera-box').hidden = true;
    $('capture').disabled = true;
    $('torch').hidden = true;
    $('camera-label').textContent = 'Start camera';
    $('camera').classList.add('primary');
  }

  async function start() {
    if (stream) return stop();
    if (!navigator.mediaDevices?.getUserMedia) return status('This page cannot use the camera. It needs https. Use a photo instead.');
    const run = ++cameraRun;
    let opened;
    try {
      // As sharp as the camera allows: the line with set and number is tiny.
      opened = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } } });
    } catch {
      return status('No camera access. Allow the camera for this page, or use a photo.');
    }
    // Meanwhile the view was left, or the button was pressed again.
    if (run !== cameraRun) return opened.getTracks().forEach((track) => track.stop());
    stream = opened;
    $('camera-box').hidden = false;
    video().srcObject = stream;
    try {
      await video().play();
    } catch {
      if (run !== cameraRun) return; // stopped while starting
      stop();
      return status('The camera picture could not be started. Try again, or use a photo.');
    }
    if (run !== cameraRun) return;
    layout();
    if (narrow()) scrollTo({ top: 0, behavior: 'smooth' });
    $('camera-label').textContent = 'Stop camera';
    $('camera').classList.remove('primary');
    $('capture').disabled = false;
    $('torch').hidden = !stream.getVideoTracks()[0].getCapabilities?.().torch;
    status('Put one card into the frame, all of it in view. It need not be straight. Then press “Scan card”.');
    CardReader.worker().catch((error) => status(error.message));
  }

  // Takes the camera picture of this moment.
  let shooting = false;
  async function shoot() {
    if (shooting) return; // a double tap would count the card twice
    shooting = true;
    setTimeout(() => { shooting = false; }, 500); // no longer: packing the picture may take a while
    const how = { guided: true, mode, finish: wantedFinish() }; // as it is at the tap
    let file = null;
    try {
      const canvas = Object.assign(document.createElement('canvas'), { width: video().videoWidth, height: video().videoHeight });
      canvas.getContext('2d').drawImage(video(), 0, 0);
      status('Photo taken.');
      file = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.95); });
      canvas.width = 0; // frees the memory at once
    } catch { /* too little memory: said below */ }
    if (file) addPhoto(file, how); else status('The picture could not be taken. Try again.');
  }

  const setWorking = (on) => {
    working = on;
    for (const button of $('scan-mode').children) button.disabled = on;
  };

  // ---- photos, one after the other

  const waiting = () => (photos.length ? ` ${plural(photos.length, 'more photo')} waiting.` : '');

  function addPhoto(file, how = { mode, finish: wantedFinish() }) {
    photos.push({ file, ...how });
    if (working) status(`Photo taken.${waiting()}`); else work();
  }

  async function work() {
    setWorking(true);
    problem = '';
    let before = ''; // the last result stays in sight while the next photo is read
    let read = 0, failed = 0, empty = 0;
    try {
      status('Getting the text recognition ready…');
      await CardReader.worker();
    } catch (error) { // no photo could be read
      const lost = photos.length;
      photos = [];
      setWorking(false);
      return status(`${error.message} ${plural(lost, 'photo')} not read.`);
    }
    second = await secondReader();
    while (photos.length) {
      const next = photos.shift();
      let photo = null;
      read++;
      try {
        photo = await createImageBitmap(next.file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('This image format cannot be read. Use JPG or PNG.'); });
        before = await (next.mode === 'several' ? readSeveral : readSingle)(photo, next, before);
        if (!before) { empty++; before = NO_CARDS; }
      } catch (error) { // the other photos may still work
        failed++;
        before = error.message;
      }
      photo?.close(); // large photos need a lot of memory
      status(before + waiting());
    }
    // With many photos the messages in between are easily missed.
    if (read > 1 && failed + empty) status([before, failed && `${failed} of ${read} photos could not be read.`, empty && `No cards found in ${empty} of ${read} photos.`].filter(Boolean).join(' '));
    setWorking(false);
  }

  // ---- the second reader (a switch in the settings)

  const secondWanted = () => prefs.get('second-reader', '') === 'on';

  // Without internet, or while it is still being downloaded, scanning works without it.
  async function secondReader() {
    if (!secondWanted()) return null;
    const loaded = SecondReader.prepare().then(() => true, () => false);
    if (!await Promise.race([loaded, pause(10000)])) return null;
    return (picture) => SecondReader.read(picture).catch(() => null);
  }

  // To compare scanning with and without it: cards, recognised ones and milliseconds.
  const times = () => { try { return JSON.parse(prefs.get('scan-times', '{}')); } catch { return {}; } };
  function countTime(found, ms) {
    const all = times(), kind = second ? 'on' : 'off', old = all[kind] || { cards: 0, found: 0, ms: 0 };
    prefs.set('scan-times', JSON.stringify({ ...all, [kind]: { cards: old.cards + 1, found: old.found + (found ? 1 : 0), ms: old.ms + Math.round(ms) } }));
  }
  const seconds = (ms) => `${(ms / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

  async function lookUp(info) {
    if (problem) return { matches: [] };
    try {
      return await CardReader.identify(info);
    } catch (error) {
      problem = error.message;
      return { matches: [] };
    }
  }

  // Reads one card and puts it on the list. "picture" makes the picture shown there if
  // the card is not recognised. Returns { result: 'sure', 'check' or 'unread', info, match, ms }.
  async function readCard(pictures, picture, finish) {
    const begin = performance.now();
    let info = await CardReader.readBest(pictures, second);
    let { matches: [match], sure } = await lookUp(info);
    if (second && !match && !problem) {
      // The other of the two readers may be right.
      const other = info.second ? await CardReader.readBest(pictures) : { ...info, ...(info.guess || await second(info.picture)), second: true };
      if (other.name && other.name !== info.name) {
        ({ matches: [match], sure } = await lookUp(other));
        if (match) info = other;
      }
    }
    const ms = performance.now() - begin;
    if (!problem) countTime(match, ms);
    if (match) ScanTray.add({ match, lang: info.lang, finish, sure });
    else ScanTray.addUnread(picture(), info, finish);
    return { result: match ? (sure ? 'sure' : 'check') : 'unread', info, match, ms };
  }

  const describe = (info) => [info.name, info.set && info.set.toUpperCase(), info.cn && `#${info.cn}`].filter(Boolean).join(' · ');

  // ---- one card

  // Ways to look at a card found in a picture: as it is, a little larger in case only
  // the frame inside a black border was found, both again turned around, and with room above.
  function views(source, w, h, quad) {
    const turned = CardFinder.turn(quad);
    return [quad, CardFinder.aroundFrame(quad), turned, CardFinder.aroundFrame(turned), CardFinder.withTop(quad)]
      .map((q) => () => CardFinder.straighten(source, w, h, q));
  }

  // The same for a picture of one card, which should fill "area".
  function crops(source, w, h, area) {
    const middle = () => CardReader.cardCanvas(source, area.x, area.y, area.width, area.height);
    const found = CardFinder.find(source, w, h).sort((a, b) => CardFinder.area(b) - CardFinder.area(a))[0];
    if (!found) return [middle];
    const [first, ...others] = views(source, w, h, found);
    const share = CardFinder.area(found) / (area.width * area.height);
    // A small shape is a card far away, or only a part of the card or of the table. One
    // nearly as large as the area may be just the frame inside the card.
    return share < 0.2 || share > 0.8 ? [first, middle, ...others] : [first, ...others, middle];
  }

  // Both ways to read a photo return what to tell the user.
  async function readSingle(photo, { guided, finish }, before) {
    const { width: w, height: h } = photo;
    status(`${before} Reading the ${before ? 'next ' : ''}card…${waiting()}`.trim());
    await pause(30); // lets the browser show the text first
    const area = guided ? guide(w, h) : frame(w, h);
    const { result, info, match, ms } = await readCard(crops(photo, w, h, area), () => CardReader.cardCanvas(photo, area.x, area.y, area.width, area.height), finish);
    const seen = describe(info) && ` (read: ${describe(info)})`;
    const took = ` (${seconds(ms)}${info.second ? ', second reader' : ''})`;
    if (match) return `${match.card.name} is on the list${result === 'check' ? ': check the printing' : ''}.${took}`;
    if (problem) return `Not looked up${seen}. ${problem} Then press “Find” in the list.`;
    return `Not recognised${seen}. Try again with the whole card in view, more light and no glare, or search it by hand in the list.`;
  }

  // ---- several cards in one photo

  // The photo with a frame around every card found, coloured by result.
  function drawPhoto(photo, quads, results) {
    const scale = Math.min(1, 1000 / Math.max(photo.width, photo.height));
    const view = $('photo-view');
    view.width = Math.round(photo.width * scale);
    view.height = Math.round(photo.height * scale);
    view.hidden = false;
    const ctx = view.getContext('2d');
    ctx.drawImage(photo, 0, 0, view.width, view.height);
    ctx.lineWidth = 6;
    ctx.lineJoin = 'round';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const colours = { waiting: '#ffffff', sure: '#35c46a', check: '#f5b83d', unread: '#ef5a4f' };
    const signs = { waiting: '', sure: '✓', check: '?', unread: '✗' };
    quads.forEach((quad, i) => {
      const result = results[i] || 'waiting';
      ctx.strokeStyle = colours[result];
      ctx.beginPath();
      for (const [x, y] of quad) ctx.lineTo(x * scale, y * scale);
      ctx.closePath();
      ctx.stroke();
      if (!signs[result]) return;
      const [x, y] = CardFinder.centre(quad).map((v) => v * scale);
      ctx.fillStyle = colours[result];
      ctx.beginPath();
      ctx.arc(x, y, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.fillText(signs[result], x, y + 2);
    });
  }

  async function readSeveral(photo, { finish }, before) {
    const { width: w, height: h } = photo;
    const results = [];
    let total = 0;
    status(`${before} Looking for cards…${waiting()}`.trim());
    await pause(30);
    const quads = CardFinder.find(photo, w, h);
    drawPhoto(photo, quads, results);
    if (!quads.length) return '';
    for (const [i, quad] of quads.entries()) {
      status(`Reading card ${i + 1} of ${quads.length}…${waiting()}`);
      const { result, ms } = await readCard(views(photo, w, h, quad), () => CardFinder.straighten(photo, w, h, quad), finish);
      results[i] = result;
      total += ms;
      drawPhoto(photo, quads, results);
    }
    const count = (kind) => results.filter((r) => r === kind).length;
    return [
      `${plural(quads.length, 'card')} found, ${quads.length - count('unread')} recognised (${seconds(total)}).`,
      count('check') && `${count('check')} with “Check the printing”.`,
      count('unread') && 'Search the others by hand in the list below.',
      problem,
    ].filter(Boolean).join(' ');
  }

  // ---- view

  function setMode(next) {
    stop();
    mode = HINTS[next] ? next : 'single';
    prefs.set('scan-mode', mode);
    $('stage').dataset.mode = mode;
    for (const button of $('scan-mode').children) button.setAttribute('aria-pressed', button.dataset.mode === mode);
    Voice.show(mode === 'voice');
    $('voice').hidden = $('voice-view').hidden = mode !== 'voice';
    $('camera').hidden = mode !== 'single';
    $('capture').hidden = mode !== 'single';
    $('photo-button').hidden = mode === 'voice';
    $('shoot-button').hidden = mode === 'voice' || !matchMedia('(pointer: coarse)').matches;
    $('photo-button').classList.toggle('primary', mode === 'several' && $('shoot-button').hidden);
    $('shoot-button').classList.toggle('primary', mode === 'several');
    $('photo-view').hidden = true;
    status(HINTS[mode]);
  }

  // On the PC photos can be dragged onto the panel.
  function dropPhotos(stage) {
    const mark = (on) => stage.classList.toggle('drop', on);
    stage.ondragover = (event) => {
      if (mode === 'voice' || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      mark(true);
    };
    stage.ondragleave = (event) => { if (!stage.contains(event.relatedTarget)) mark(false); };
    stage.ondrop = (event) => {
      event.preventDefault();
      mark(false);
      if (!event.dataTransfer.files.length || CardDrop.read(event.dataTransfer).length) return; // a card from Scryfall: see CardDrop
      event.stopPropagation();
      if (mode !== 'voice') for (const file of event.dataTransfer.files) addPhoto(file);
    };
  }

  function init() {
    $('scan-place').append(place);
    ScanTray.init(place);
    Voice.init({ status, finish: wantedFinish });
    for (const button of $('scan-mode').children) button.onclick = () => setMode(button.dataset.mode);
    setMode(prefs.get('scan-mode', 'single'));
    $('camera').onclick = start;
    $('capture').onclick = shoot;
    $('torch').onclick = () => {
      const track = stream.getVideoTracks()[0];
      const on = !track.getSettings().torch;
      track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {});
    };
    for (const id of ['photo', 'shoot']) {
      $(id).onchange = () => {
        const files = [...$(id).files];
        $(id).value = '';
        for (const file of files) addPhoto(file);
      };
    }
    dropPhotos($('stage'));
    window.addEventListener('resize', layout);
    video().addEventListener('resize', layout); // the phone was turned
    document.addEventListener('visibilitychange', () => { if (document.hidden) { stop(); Voice.stop(); } }); // also while still starting
  }

  // The view is left or opened again.
  function leave() {
    stop();
    Voice.show(false);
  }
  const enter = () => Voice.show(mode === 'voice');

  return { init, enter, leave, refresh: () => place.refresh(), times, seconds, secondWanted };
})();
