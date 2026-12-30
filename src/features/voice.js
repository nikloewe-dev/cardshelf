// Scan view, mode "Voice": say one card name after the other. The cards go to the list
// of scanned cards, where they are checked and added.
// Global: Voice. Uses: VoiceInput, VoiceNames, Scryfall, ScanTray, core helpers
'use strict';
const Voice = (() => {
  const HINT = 'Say one card after the other with a short pause between them: “Lightning Bolt … two Giant Growth … foil Sol Ring”. They collect in the list, where you confirm them at the end.';
  const SURE = 0.88; // names less like what was heard are marked in the list
  let write, finish; // from init(): shows a text; the finish chosen with the "Foil" box
  const status = (text) => { if (shown) write(text); }; // not into another mode
  let microphone = null;
  let run = 0; // raised by stop(), so a microphone that opens late is closed again
  let queue = []; // phrases not worked on yet: { samples, rate, language }
  let working = false;
  let said = 0; // cards since "Start listening"
  let shown = false; // the mode is chosen and in view
  const language = choice('voice-language', 'Language of the card names', { both: 'Both', en: 'English', de: 'German' }, prefs.get('voice-language', 'both'));
  const LISTEN = { both: ['en', 'de'], en: ['en'], de: ['de'] };

  // Nobody touches the phone while speaking: keep the screen on, or listening would stop.
  let awake = null;
  async function keepAwake(on) {
    awake?.release().catch(() => {});
    awake = null;
    if (!on) return;
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    if (microphone) awake = lock; else lock?.release().catch(() => {});
  }

  const level = (value) => $('voice-view').style.setProperty('--level', value.toFixed(2));

  function button() {
    const on = Boolean(microphone);
    $('voice-label').textContent = on ? 'Stop' : 'Start listening';
    $('voice').classList.toggle('primary', !on);
    $('voice-view').classList.toggle('on', on);
  }

  async function start() {
    if (microphone) return stop();
    const mine = ++run;
    $('voice').disabled = true;
    try {
      status('Allow the microphone…');
      const opened = await VoiceInput.open({
        onPhrase: (phrase) => { queue.push({ ...phrase, language: language.value }); work(); },
        onLevel: level,
        onEnd: () => { stop(); status('The microphone was switched off.'); },
      });
      if (mine !== run) return opened.stop(); // the view was left meanwhile
      microphone = opened;
      said = 0;
      keepAwake(true);
      button();
      $('voice').disabled = false;
      status('Getting the speech recognition ready…');
      await Promise.all([
        VoiceInput.prepare((part) => { if (mine === run) status(`Downloading the speech recognition, only this once: ${Math.round(part * 100)} %`); }),
        VoiceNames.load(),
      ]);
      if (mine !== run) return;
      microphone.start();
      status('Listening. Say the first card.');
    } catch (error) {
      if (mine !== run) return;
      stop();
      status(error.message);
    } finally {
      if (mine === run) $('voice').disabled = false;
    }
  }

  // What was said before is still worked on.
  function stop() {
    run++;
    const old = microphone;
    microphone = null;
    old?.stop(); // may hand over the last phrase
    keepAwake(false);
    $('voice').disabled = false;
    button();
    if (old && !working) status(summary());
    rest();
  }

  // The model needs much memory: it is kept only while it may be used again.
  const rest = () => { if (!shown && !microphone && !working) VoiceInput.close(); };

  const summary = () => (said ? `${plural(said, 'card')} heard. Check the list, then press “Add all”.` : HINT);

  // The usual printing for a name: the newest one that is no promo, no special version
  // and no Secret Lair card (SLD, SLC …), and that has a price.
  function usual(results, wanted) {
    const plain = ({ card, price }) => card.set.length === 3 && !card.set.startsWith('sl') && /^\d+$/.test(card.cn) && priceOf(price, wanted) > 0;
    const fits = ({ card }) => card.finishes.includes(wanted);
    return results.find((r) => plain(r) && fits(r)) || results.find(fits) || results.find(plain) || results[0];
  }

  // The language of the card that was named; "spoken" is the choice above.
  function languageOf(found, spoken) {
    const usualOne = spoken === 'both' ? prefs.get('language', 'en') : spoken;
    return found.german || ((found.same || !found.name) && usualOne === 'de') ? 'de' : 'en';
  }

  // "offline": Scryfall did not answer before, so it is not asked again.
  async function addCard(found, spoken, offline) {
    const wanted = found.foil ? 'foil' : finish(), lang = languageOf(found, spoken);
    const unknown = () => ScanTray.addHeard({ heard: found.heard, text: found.name || found.heard, guesses: [found.name, ...(found.others || [])].filter(Boolean), qty: found.qty, finish: wanted, lang });
    if (!found.name) { unknown(); return `“${found.heard}” is no card name I know.`; }
    if (offline) { unknown(); return `“${found.heard}”`; }
    let results;
    try {
      ({ results } = await Scryfall.printings(found.name));
    } catch (error) {
      unknown(); // nothing that was said gets lost
      throw error;
    }
    const match = usual(results, wanted);
    if (!match) { unknown(); return `${found.name} is not available on paper.`; }
    said += found.qty;
    ScanTray.add({
      match, finish: wanted, qty: found.qty, lang, sure: results.length === 1,
      heard: found.score < SURE ? found.heard : '', guesses: found.others,
    });
    return `${found.qty > 1 ? `${found.qty} × ` : ''}${match.card.name}`;
  }

  // One phrase after the other, also after "Stop".
  async function work() {
    if (working) return;
    working = true;
    if (microphone && !said) status('Understanding…');
    let problem = '';
    while (queue.length) {
      const phrase = queue.shift();
      try {
        const texts = await VoiceInput.recognise(phrase, LISTEN[phrase.language]);
        const results = [];
        for (const found of VoiceNames.findBest(await VoiceNames.load(), texts, phrase.language !== 'en')) {
          results.push(await addCard(found, phrase.language, Boolean(problem)).catch((error) => { problem = error.message; return `“${found.heard}”`; }));
        }
        const more = queue.length ? ` ${queue.length} more to look up…` : microphone ? ' Next card.' : '';
        status(results.length ? `${results.join(', ')}.${more}`.replace('..', '.') : microphone ? 'Listening.' : summary());
      } catch (error) {
        problem = error.message;
        queue = [];
      }
      if (problem && microphone) stop(); // not tried again by itself: Scryfall may have asked for a break
    }
    working = false;
    if (problem) status(`${problem} Listening has stopped.`);
    else if (!microphone) status(summary());
    rest();
  }

  // Called by Scan when this mode is chosen or left, also when the whole view is left.
  function show(on) {
    shown = on;
    if (!on) return stop();
    button();
    if (!microphone) status(HINT);
  }

  function init(options) {
    ({ status: write, finish } = options);
    language.onchange = () => prefs.set('voice-language', language.value);
    $('voice-view').append(language);
    $('voice').onclick = start;
    button();
  }

  return { init, show, stop, HINT };
})();
