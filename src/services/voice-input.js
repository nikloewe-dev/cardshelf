// Listens to the microphone, cuts what is said into phrases and turns them into text.
// The speech model (Whisper base, about 80 MB, from huggingface.co) runs on the device;
// no recording is sent anywhere. No screen code here.
// Global: VoiceInput. Uses: nothing
'use strict';
const VoiceInput = (() => {
  const LIBRARY = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0';
  const MODEL = 'onnx-community/whisper-base', REVISION = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';
  const RATE = 16000; // samples per second the model expects

  // ---- speech model, in a worker so the page stays usable

  // Runs inside the worker, so it can use nothing from outside.
  function work(library, model, revision) {
    let pipe;
    async function load() {
      const { pipeline, env } = await import(library);
      env.allowLocalModels = false;
      const files = new Map();
      pipe = await pipeline('automatic-speech-recognition', model, {
        revision, dtype: 'q8', device: 'wasm',
        progress_callback: ({ status, file, loaded, total }) => {
          if (status !== 'progress' || !file || !total) return;
          files.set(file, [loaded, total]);
          const sum = (i) => [...files.values()].reduce((s, f) => s + f[i], 0);
          if (sum(1) > 5e6) self.postMessage({ progress: sum(0) / Math.max(sum(1), 75e6) }); // not all files are known at first
        },
      });
      // Lets write() hand over a phrase that was listened to before. This and hear() use
      // inner parts of the library: check them when its version is changed.
      pipe.model.forward_params = [...pipe.model.forward_params, 'encoder_outputs'];
    }
    // Listening takes most of the time and is the same for every language, writing it
    // down is quick.
    async function hear(audio) {
      const { input_features } = await pipe.processor(audio);
      const { model } = pipe;
      const { encoder_outputs } = await model._prepare_encoder_decoder_kwargs_for_generation({ model_inputs: { input_features }, generation_config: model.generation_config });
      return { input_features, encoder_outputs };
    }
    async function write(heard, language) {
      const words = await pipe.model.generate({ ...heard, language, task: 'transcribe', max_new_tokens: 60 });
      return pipe.tokenizer.batch_decode(words, { skip_special_tokens: true })[0].trim();
    }
    self.onmessage = async ({ data: { id, audio, languages } }) => {
      try {
        const texts = [];
        if (audio) {
          const heard = await hear(audio);
          for (const language of languages) texts.push(await write(heard, language));
          heard.encoder_outputs.dispose?.();
        } else await load();
        self.postMessage({ id, texts });
      } catch (error) {
        self.postMessage({ id, error: String(error?.message || error) });
      }
    };
  }

  let worker = null, ready = null, count = 0, progress = () => {};
  let waiting = new Map(); // questions to the worker: id -> { resolve, reject }

  function ask(message, transfer = []) {
    return new Promise((resolve, reject) => {
      waiting.set(++count, { resolve, reject });
      worker.postMessage({ id: count, ...message }, transfer);
    });
  }

  // Loads the model once. "onProgress" gets 0 to 1 while it is downloaded.
  function prepare(onProgress) {
    if (onProgress) progress = onProgress; // also if a download is already running
    if (ready) return ready;
    // A worker made from text also works when index.html is opened as a file.
    const url = URL.createObjectURL(new Blob([`(${work})(${[LIBRARY, MODEL, REVISION].map((t) => JSON.stringify(t)).join()})`], { type: 'text/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) return progress(Math.min(1, data.progress));
      const question = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) question?.reject(new Error(data.error)); else question?.resolve(data.texts);
    };
    worker.onerror = () => close('The speech recognition has stopped.');
    ready = ask({}).catch(() => {
      close();
      throw new Error('Speech recognition could not be loaded. The first time needs internet and about 80 MB of space.');
    });
    return ready;
  }

  // Frees the memory. Open questions get an error.
  function close(reason = 'Speech recognition was closed.') {
    worker?.terminate();
    worker = ready = null;
    for (const { reject } of waiting.values()) reject(new Error(reason));
    waiting = new Map();
  }

  // A phrase as text, once for each of the "languages" ('en', 'de').
  async function recognise({ samples, rate }, languages) {
    await prepare();
    const audio = await resample(samples, rate);
    return ask({ audio, languages }, [audio.buffer]);
  }

  async function resample(samples, rate) {
    if (rate === RATE) return samples.slice();
    const context = new OfflineAudioContext(1, Math.ceil(samples.length * RATE / rate), RATE);
    const buffer = context.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(context.destination);
    source.start();
    return (await context.startRendering()).getChannelData(0);
  }

  // ---- phrases

  // Collects sound and calls "onPhrase" with each stretch of speech between two pauses.
  // "push" takes samples and returns how loud they were, 0 to 1.
  function splitter(rate, onPhrase, { pause = 0.7, longest = 12 } = {}) {
    const size = Math.round(rate * 0.03); // one frame: 30 ms
    const frames = (seconds) => Math.round(seconds / 0.03);
    let rest = new Float32Array(0), kept = [], loud = 0, quiet = 0, speaking = false, noise = 0.003;

    function finish() {
      const phrase = kept.slice(0, Math.max(0, kept.length - Math.max(0, quiet - frames(0.25))));
      const enough = loud >= frames(0.15);
      [kept, loud, quiet, speaking] = [[], 0, 0, false];
      if (!enough) return; // a click or a knock
      const samples = new Float32Array(phrase.length * size);
      phrase.forEach((frame, i) => samples.set(frame, i * size));
      onPhrase({ samples, rate });
    }

    function frame(samples) {
      const level = Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / size);
      const voice = level > Math.max(0.006, noise * 3);
      // The noise of the room: followed down quickly, up slowly.
      noise = level < noise ? noise * 0.8 + level * 0.2 : Math.min(0.05, noise * (speaking ? 1.001 : 1.01) + 0.000001);
      kept.push(samples);
      if (voice) { loud++; quiet = 0; speaking ||= loud >= 2; } else quiet++;
      if (!speaking) {
        if (!voice) loud = 0;
        if (kept.length > frames(0.3)) kept.shift(); // the start of a word is often soft
      } else if (quiet >= frames(pause) || kept.length >= frames(longest)) finish();
      return Math.min(1, level * 8);
    }

    return {
      push(samples) {
        const all = new Float32Array(rest.length + samples.length);
        all.set(rest);
        all.set(samples, rest.length);
        let level = 0, at = 0;
        for (; at + size <= all.length; at += size) level = Math.max(level, frame(all.slice(at, at + size)));
        rest = all.slice(at);
        return level;
      },
      end() { if (speaking) finish(); }, // the last word before "Stop"
    };
  }

  // ---- microphone

  // Runs in the sound thread and hands over blocks of samples.
  const CAPTURE = `registerProcessor('capture', class extends AudioWorkletProcessor {
    constructor() { super(); this.block = new Float32Array(2048); this.at = 0; }
    process([[samples]]) {
      for (const v of samples || []) {
        this.block[this.at++] = v;
        if (this.at === 2048) { this.port.postMessage(this.block); this.block = new Float32Array(2048); this.at = 0; }
      }
      return true;
    }
  })`;

  // Opens the microphone. Returns { start(), stop() }: phrases arrive between the two.
  async function open({ onPhrase, onLevel, onEnd }) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This page cannot use the microphone. It needs https.');
    const context = new AudioContext(); // right after the tap: browsers require it
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      context.close();
      throw new Error('No microphone access. Allow the microphone for this page.');
    }
    const phrases = splitter(context.sampleRate, onPhrase);
    let listening = false, closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      stream.getTracks().forEach((track) => track.stop());
      context.close();
      if (listening) phrases.end();
      onLevel(0);
    };
    try {
      const url = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
      await context.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
      node.port.onmessage = ({ data }) => { if (listening && !closed) onLevel(phrases.push(data)); };
      context.createMediaStreamSource(stream).connect(node);
      await context.resume();
    } catch {
      stop();
      throw new Error('The microphone could not be started. Try again.');
    }
    // Unplugged, or taken by a phone call.
    stream.getAudioTracks()[0].onended = () => { if (!closed) { stop(); onEnd(); } };
    return { start() { listening = true; }, stop };
  }

  return { prepare, recognise, open, close, splitter };
})();
