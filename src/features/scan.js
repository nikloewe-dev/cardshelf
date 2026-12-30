// Scan view with three modes: "live" (camera reads by itself), "single" (one card,
// camera or photo) and "several" (one photo of many cards).
// Global: Scan. Uses: CardFinder, CardReader, CardDrop, ScanTray, Store, Move.placeField, Search.tile, App.refresh
'use strict';
const Scan = (() => {
  const HINTS = {
    live: 'Start the camera and lay one card after the other in the frame. Each card goes to the list below by itself.',
    single: 'Scanning works best with good light, no glare and cards with a collector number at the bottom.',
    several: 'Lay the cards side by side on a plain surface, with a finger’s width between them, or photograph a binder page. Up to about 9 cards per photo: the names must be sharp.',
  };
  const TRIES = 6; // live: readings per card before giving up
  const place = Move.placeField(); // where scanned cards go
  let mode = 'single';
  let stream = null;
  let busy = false;
  let added = 0;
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
  const guide = (w, h) => frame(w, h, 0.9, 0.94); // the frame the card has to fill

  function layout() {
    const { videoWidth: w, videoHeight: h } = video();
    if (!w) return;
    $('camera-box').style.aspectRatio = `${w} / ${h}`;
    // Live and on the phone: smaller, so the list or the buttons below stay in sight.
    const part = (mode === 'live' ? 48 : 62) - (narrow() ? 10 : 0);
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
    if (!navigator.mediaDevices?.getUserMedia) return status(`This page cannot use the camera. It needs https.${mode === 'live' ? '' : ' Use a photo instead.'}`);
    if (mode === 'live') allowSound();
    const run = ++cameraRun;
    let opened;
    try {
      opened = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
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
    if (mode === 'live') return watch(run);
    status('Fill the frame with one card, then press “Scan card”.');
    CardReader.worker().catch((error) => status(error.message));
  }

  // The camera picture of this moment, as it goes on moving while a card is read.
  function snapshot() {
    const canvas = Object.assign(document.createElement('canvas'), { width: video().videoWidth, height: video().videoHeight });
    canvas.getContext('2d').drawImage(video(), 0, 0);
    return canvas;
  }

  const setBusy = (on) => {
    busy = on;
    for (const button of $('scan-mode').children) button.disabled = on;
  };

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
    // A small shape is part of the table or of the artwork, not the card in the frame.
    if (!found || CardFinder.area(found) < area.width * area.height * 0.2) return [middle];
    // Nearly as large as the expected area: probably just the frame inside the card.
    if (CardFinder.area(found) > area.width * area.height * 0.8) return [middle, ...views(source, w, h, found)];
    return [...views(source, w, h, found), middle];
  }

  async function process(makePictures) {
    if (busy) return status('Still busy with the last card. Try again in a moment.');
    setBusy(true);
    $('matches').replaceChildren();
    status('Reading the card…');
    try {
      const info = await CardReader.readBest(makePictures());
      status('Looking up the card…');
      const { matches, sure } = await CardReader.identify(info);
      const seen = describe(info);
      if (!matches.length) return status(`Not recognised${seen ? ` (read: ${seen})` : ''}. Try more light and no glare, or search by hand.`);
      status(sure ? 'Found. Check the set symbol and add it.' : `Pick the right printing${seen ? ` (read: ${seen})` : ''}.`);
      show(matches, info.lang);
      $('matches').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (error) {
      status(error.message);
    } finally {
      setBusy(false);
    }
  }

  // The finish chosen with the "Foil" box, if the printing exists that way.
  function finishFor(card) {
    const wanted = wantedFinish();
    return card.finishes.includes(wanted) ? wanted : card.finishes[0];
  }

  function show(matches, lang) {
    $('matches').replaceChildren(...matches.map((match) => {
      const add = el('button', { className: 'primary', type: 'button' }, icon('plus'), 'Add');
      add.onclick = async () => {
        add.disabled = true;
        const finish = finishFor(match.card);
        try {
          const binder = await place.save();
          await Store.saveFetched([match]);
          await Store.addEntries([{
            cardId: match.card.id, qty: 1, finish, condition: prefs.get('condition', 'near_mint'),
            language: lang || prefs.get('language', 'en'), purchasePrice: null, currency: null, binder,
          }]);
        } catch (error) {
          add.disabled = false;
          return status(`Could not save: ${error.message}`);
        }
        added++;
        $('matches').replaceChildren();
        status(`Added ${match.card.name} (${FINISHES[finish]}). ${added} added since start. Next card.`);
        App.refresh();
        scrollTo({ top: 0, behavior: 'smooth' }); // back to the camera
      };
      // Tapping the card opens the full dialog, with the same folder and finish.
      const preset = () => ({ finish: finishFor(match.card), binder: place.value });
      return el('div', { className: 'match' }, Search.tile(match, lang, preset), add);
    }));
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

  async function processSeveral(photo) {
    if (busy) return status('Still busy with the last photo. Try again in a moment.');
    setBusy(true);
    const { width: w, height: h } = photo;
    const results = [];
    let problem = null; // Scryfall not reachable: the other cards are still read, but not looked up
    try {
      status('Looking for cards…');
      await pause(30); // lets the browser show the text first
      const quads = CardFinder.find(photo, w, h);
      drawPhoto(photo, quads, results);
      if (!quads.length) return status('No cards found. Lay them apart on a plain surface that differs from the card borders, and photograph from straight above.');
      await CardReader.worker();
      for (const [i, quad] of quads.entries()) {
        status(`Reading card ${i + 1} of ${quads.length}…`);
        const info = await CardReader.readBest(views(photo, w, h, quad));
        let match = null, sure = false;
        if (!problem) {
          try {
            const answer = await CardReader.identify(info);
            [match, sure] = [answer.matches[0], answer.sure];
          } catch (error) {
            problem = error.message;
          }
        }
        if (match) ScanTray.add({ match, lang: info.lang, finish: wantedFinish(), sure });
        else ScanTray.addUnread(CardFinder.straighten(photo, w, h, quad), info, wantedFinish());
        results[i] = match ? (sure ? 'sure' : 'check') : 'unread';
        drawPhoto(photo, quads, results);
      }
      const count = (kind) => results.filter((r) => r === kind).length;
      status([
        `${plural(quads.length, 'card')} found, ${quads.length - count('unread')} recognised.`,
        count('check') && `${count('check')} with “Check the printing”.`,
        count('unread') && 'Search the others by hand in the list below.',
        problem,
      ].filter(Boolean).join(' '));
    } catch (error) {
      status(error.message);
    } finally {
      setBusy(false);
    }
  }

  // ---- live

  // Browsers allow sound only after a tap, so this is called by "Start camera".
  let audio = null;
  function allowSound() {
    try {
      audio ||= new AudioContext();
      audio.resume().catch(() => {});
    } catch { /* no sound on this device: scanning works without */ }
  }

  // Two short rising notes, made here so no sound file is needed.
  function chime() {
    if (!audio) return;
    if (audio.state !== 'running') audio.resume().catch(() => {}); // iPhones pause it when the camera opens
    [[880, 0], [1318.5, 0.09]].forEach(([frequency, delay]) => {
      const at = audio.currentTime + delay;
      const note = new OscillatorNode(audio, { frequency });
      const volume = new GainNode(audio, { gain: 0 });
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.25, at + 0.01); // a soft start and end: no clicking
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      note.connect(volume).connect(audio.destination);
      note.start(at);
      note.stop(at + 0.23);
    });
  }

  // Tells that a card was recognised: green frame, sound, vibration.
  function success() {
    $('guide').classList.add('done');
    setTimeout(() => $('guide').classList.remove('done'), 700);
    chime();
    navigator.vibrate?.(60);
  }

  // Looks at the camera picture until stopped. A card is read when it lies still, and
  // looked up only if the reading is complete or was the same twice, so an empty
  // table or a blurred picture never costs a request to Scryfall.
  async function watch(run) {
    const watcher = CardFinder.watcher();
    let readings = [], way = 0, beside = 0, lastCard = null;
    const next = (picture, text) => { watcher.handled(picture); readings = []; way = beside = 0; status(text); };
    try {
      status('Getting the text recognition ready…');
      await CardReader.worker();
      if (run === cameraRun) status('Lay a card in the frame and hold still.');
      while (run === cameraRun) {
        await pause(120);
        if (run !== cameraRun) return;
        const { videoWidth: w, videoHeight: h } = video(); // changes when the phone is turned
        if (!w) continue;
        const area = guide(w, h);
        const picture = CardFinder.glance(video(), area);
        if (watcher.next(picture) !== 'new') continue;

        status('Reading…');
        const shot = snapshot();
        const ways = crops(shot, w, h, area);
        const info = await CardReader.readBest([ways[(way + beside) % ways.length]]);
        if (run !== cameraRun) return;
        // A doubtful name: the next reading looks at the card in another way. A good name
        // without set and number: the next way is tried in between, it may show them.
        if (beside) beside = 0;
        else if (info.name.length < 4 || info.trust < 80) way++;
        else beside = 1;
        const again = readings.some((r) => CardReader.agree(r, info));
        readings.push(info);
        const last = readings.length >= TRIES;
        if (!again && !CardReader.complete(info)) {
          if (last) next(picture, 'This card could not be read. Move it a little, avoid glare, or use Search. Waiting for a change…');
          continue;
        }
        status(`Looking up ${info.name}…`);
        const { matches, sure } = await CardReader.identify(info);
        // Stopped during the lookup: a restarted camera reads the card again, so
        // adding it here would count it twice.
        if (run !== cameraRun) return;
        // Without a sure answer, further readings may still show the set and number.
        if (!matches.length || (!sure && !(again && readings.length >= 3))) {
          if (last) next(picture, `Not recognised (read: ${describe(info)}). Use Search for this card. Next card.`);
          continue;
        }
        const { card } = matches[0];
        if (card.id === lastCard && ScanTray.has(card.id)) {
          next(picture, `${card.name} is already on the list. Press + there if this is another copy.`);
          continue;
        }
        lastCard = card.id;
        ScanTray.add({ match: matches[0], lang: info.lang, finish: wantedFinish(), sure });
        success();
        next(picture, `${card.name} (${card.set.toUpperCase()} #${card.cn})${sure ? '' : ' – check the printing'}. Next card.`);
      }
    } catch (error) {
      // Not tried again by itself: Scryfall may have asked for a break.
      if (run !== cameraRun) return; // already stopped: leave the screen as it is
      stop();
      status(`${error.message} Live scanning has stopped.`);
    }
  }

  // ---- view

  function setMode(next) {
    stop();
    mode = HINTS[next] ? next : 'single';
    prefs.set('scan-mode', mode);
    $('stage').dataset.mode = mode;
    for (const button of $('scan-mode').children) button.setAttribute('aria-pressed', button.dataset.mode === mode);
    $('camera').hidden = mode === 'several';
    $('capture').hidden = mode !== 'single';
    $('photo-button').hidden = mode === 'live';
    $('shoot-button').hidden = mode !== 'several' || !matchMedia('(pointer: coarse)').matches;
    $('photo-button').classList.toggle('primary', mode === 'several' && $('shoot-button').hidden);
    $('shoot-button').classList.add('primary');
    $('photo-view').hidden = true;
    $('matches').replaceChildren();
    status(HINTS[mode]);
  }

  async function openPhoto(file) {
    if (!file) return;
    let photo;
    try {
      photo = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      return status('This image format cannot be read. Use JPG or PNG.');
    }
    const { width: w, height: h } = photo;
    await (mode === 'several' ? processSeveral(photo) : process(() => crops(photo, w, h, frame(w, h))));
    photo.close(); // large photos need a lot of memory
  }

  // On the PC a photo can be dragged onto the panel.
  function dropPhotos(stage) {
    const mark = (on) => stage.classList.toggle('drop', on);
    stage.ondragover = (event) => {
      if (mode === 'live' || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      mark(true);
    };
    stage.ondragleave = (event) => { if (!stage.contains(event.relatedTarget)) mark(false); };
    stage.ondrop = (event) => {
      event.preventDefault();
      mark(false);
      if (!event.dataTransfer.files.length || CardDrop.read(event.dataTransfer).length) return; // a card from Scryfall: see CardDrop
      event.stopPropagation();
      if (mode !== 'live') openPhoto(event.dataTransfer.files[0]);
    };
  }

  function init() {
    $('scan-place').append(place);
    ScanTray.init(place);
    for (const button of $('scan-mode').children) button.onclick = () => setMode(button.dataset.mode);
    setMode(prefs.get('scan-mode', 'single'));
    $('camera').onclick = start;
    $('capture').onclick = () => {
      const shot = snapshot();
      process(() => crops(shot, shot.width, shot.height, guide(shot.width, shot.height)));
    };
    $('torch').onclick = () => {
      const track = stream.getVideoTracks()[0];
      const on = !track.getSettings().torch;
      track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {});
    };
    for (const id of ['photo', 'shoot']) {
      $(id).onchange = () => {
        const [file] = $(id).files;
        $(id).value = '';
        openPhoto(file);
      };
    }
    dropPhotos($('stage'));
    window.addEventListener('resize', layout);
    video().addEventListener('resize', layout); // the phone was turned
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); }); // also while still starting
  }

  return { init, stop, refresh: () => place.refresh() };
})();
