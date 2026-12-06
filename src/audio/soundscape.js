// Winter Colonies: generative ambient sound. Entirely procedural WebAudio, no audio files.
//
// OFF by default and nothing is created (no AudioContext, no buffers, no timers) until the user
// clicks the small "sound" control (or presses M). Always starts off; the choice is not persisted.
//
// Layers, all driven by island-mean model state and the sun:
//   drone   detuned sine/triangle pairs on a modal chord (just ratios). Root = mean pressure
//           (990..1040 hPa) quantised to a whole-tone step (A1 B1 C#2 D#2). Sun opens the lowpass and
//           brings a major third + a shimmering fifth/ninth; cloud darkens and dries it; night is
//           lower (a whole tone) and thinner. A very slow "breath" LFO (60 s x day-length/8 h).
//   wind    pink noise through a slowly sweeping bandpass, level from mean wind, pan drifting.
//   rain    sparse soft droplets (pentatonic blips + filtered noise ticks); zero precip = none.
//   chimes  bus 'transform' {i,x,y,to}: glassy inharmonic bell on a pentatonic scale of the drone root
//           (butterfly higher/brighter, moth lower/muted). <= 3 per second, 12 voices with stealing.
//   breath  bus 'breathe' {i,x,y}: a slow filtered-noise exhale plus a low soft tone (pitch per colony).
//   bud     bus 'bud' {x,y}: one small round drop.
// Chain: layers -> (dry + procedural reverb ~20%) -> highpass -> compressor -> tanh soft clip ->
//        master gain (<= 0.25) -> destination. Everything eases; envelopes start and end at zero.
//
// Exposes (ctx.mod.sound): analyser (AnalyserNode, once started), on, ac, toggle(), setOn(v), level(),
// info(). Control: ./control.js (self-contained DOM + CSS, prefix wc-snd).

import { clamp, smooth, rand, mtof, pinkNoise, whiteNoise, impulseResponse, softClipCurve } from './dsp.js';
import { createControl } from './control.js';

const LEVEL = 0.22;            // master gain when on (hard ceiling 0.25)
const FADE_S = 3.2;            // s, fade in/out (smootherstep)
const MAX_VOICES = 12;         // bells + breaths + buds
const MAX_GRAINS = 36;         // concurrent rain grains
const PENT_MAJ = [0, 2, 4, 7, 9];
const PENT_MIN = [0, 3, 5, 7, 10];
const BELL_RATIOS = [1, 2.756, 5.404, 8.933];   // free-free bar / glass-ish inharmonic series
const TICK = 0.09;             // s, scheduler interval
const STEP = 0.25;             // s, parameter update interval

export default function create(ctx) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;                             // no WebAudio: no control, no module

  const { bus, model } = ctx;
  let ac = null, G = null;                          // AudioContext and node graph (built on first click)
  let on = false, paused = false, fading = false;
  let offTimer = 0, pauseTimer = 0, tickTimer = 0, acc = 0, periodAcc = 99;
  let disposed = false, failed = false;
  const unsub = [];
  const lastV = new Map();                          // AudioParam -> last value we sent

  // musical / environmental state, eased in JS so bells and drone agree on the root
  const S = { rootMidi: 37, rootIdx: -1, bright: false, sun: 0, cloud: 0.8, wind: 10, precip: 0, day: 1, rain: 0, period: 60 };
  const voices = [];
  const queue = [];
  let lastChime = -9, lastBreath = -9, lastBud = -9, rainNext = 0, grains = 0;

  // -------------------------------------------------------------------------------- control
  const control = createControl(ctx, () => setOn(!on));
  control.el.setAttribute('aria-label', 'Turn sound on');

  // -------------------------------------------------------------------------------- helpers
  const sc = () => (S.bright ? PENT_MAJ : PENT_MIN);
  const noteFrom = (base, count, hn) => {           // pentatonic note index by height on screen
    const k = clamp(Math.round(hn * (count - 1) + rand(-0.8, 0.8)), 0, count - 1);
    return base + 12 * Math.floor(k / 5) + sc()[k % 5];
  };
  const panFromX = x => clamp(((Number.isFinite(x) ? x : ctx.view.w / 2) / (ctx.view.w || 1)) * 2 - 1, -1, 1) * 0.8;
  const heightFromY = y => clamp(1 - (Number.isFinite(y) ? y : ctx.view.h / 2) / (ctx.view.h || 1));

  function panner(v = 0) {
    if (ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = v; return p; }
    return ac.createGain();                         // old Safari: no panning, still sounds
  }
  function lfo(freq) { const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = freq; o.start(); return o; }
  function amt(from, v, to) { const g = ac.createGain(); g.gain.value = v; from.connect(g); if (to) g.connect(to); return g; }
  function biq(type, f, q = 0.7) { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }

  /** Ease an AudioParam toward v. Skips changes smaller than eps (relative) so the timeline stays short. */
  function set(p, v, tau = 2, eps = 0.004, init = false) {
    if (!p || !Number.isFinite(v)) return;
    if (init) { p.value = v; lastV.set(p, v); return; }
    const l = lastV.get(p);
    if (l !== undefined && Math.abs(v - l) <= Math.max(1e-5, Math.abs(l) * eps)) return;
    lastV.set(p, v);
    p.setTargetAtTime(v, ac.currentTime, tau);
  }

  /** Smooth 0..1..0 envelope as a value curve: sin^2 swell over `swell` of the length, exponential-ish
   *  release after, tapered to exactly 0 at the end (no click when the source stops). */
  function breathCurve(swell, k, n = 128) {
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1);
      const up = x < swell ? Math.pow(Math.sin((x / swell) * Math.PI / 2), 2) : Math.exp(-(x - swell) / (1 - swell) * k);
      const tail = x > 0.88 ? Math.pow(Math.cos((x - 0.88) / 0.12 * Math.PI / 2), 2) : 1;
      c[i] = up * tail;
    }
    c[0] = 0; c[n - 1] = 0;
    return c;
  }

  // -------------------------------------------------------------------------------- graph
  function build() {
    ac = new AC({ latencyHint: 'playback' });       // ambient: favour stability over latency
    const noise = pinkNoise(ac, 10, 2);
    const white = whiteNoise(ac, 2);

    // master chain
    const mixIn = ac.createGain();
    const hp = biq('highpass', 28, 0.5);
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -22; comp.knee.value = 20; comp.ratio.value = 4; comp.attack.value = 0.02; comp.release.value = 0.4;
    const shaper = ac.createWaveShaper(); shaper.curve = softClipCurve(); shaper.oversample = '2x';
    const master = ac.createGain(); master.gain.value = 0;
    const analyser = ac.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0;
    mixIn.connect(hp); hp.connect(comp); comp.connect(shaper); shaper.connect(master);
    master.connect(ac.destination); master.connect(analyser);

    // reverb: procedural impulse response, ~20% wet
    const revIn = ac.createGain();
    const conv = ac.createConvolver(); conv.buffer = impulseResponse(ac, 3.5);
    const revOut = ac.createGain(); revOut.gain.value = 0.2;
    revIn.connect(conv); conv.connect(revOut); revOut.connect(mixIn);
    const route = (node, send) => { node.connect(mixIn); const s = ac.createGain(); s.gain.value = send; node.connect(s); s.connect(revIn); return s; };

    // ---------------------------------------------------------------- drone
    const droneOut = ac.createGain();
    const droneBus = ac.createGain(); droneBus.gain.value = 1;     // breath LFOs add to this
    const f1 = biq('lowpass', 500, 0.45), f2 = biq('lowpass', 500, 0.6);
    droneBus.connect(f1); f1.connect(f2); f2.connect(droneOut);
    const dv = {};
    const pair = (name, ratio, type, cents, width, trem) => {
      const g = ac.createGain(); g.gain.value = 0;
      let tail = g;
      if (trem) {                                                   // shimmer: slow tremolo
        const t = ac.createGain(); t.gain.value = 0.62; g.connect(t); tail = t;
        const l = lfo(trem); amt(l, 0.38, t.gain);
      }
      tail.connect(droneBus);
      const oscs = [-1, 1].map(sgn => {
        const o = ac.createOscillator(); o.type = type; o.detune.value = sgn * cents; o.frequency.value = 110 * ratio;
        const p = panner(sgn * width); o.connect(p); p.connect(g); o.start(); return o;
      });
      dv[name] = { g, oscs, ratio };
    };
    pair('root', 1, 'triangle', 5, 0.35);
    pair('fifth', 1.5, 'triangle', 4, 0.55);
    pair('oct', 2, 'sine', 6, 0.7);
    pair('min3', 2.4, 'sine', 5, 0.6);
    pair('maj3', 2.5, 'sine', 5, 0.6);
    pair('shimA', 3, 'sine', 9, 0.8, 0.113);
    pair('shimB', 4.5, 'sine', 11, 0.9, 0.171);
    const breathLfo = lfo(1 / 60), slowLfo = lfo(1 / 97);
    amt(breathLfo, 380, f1.detune); amt(breathLfo, 380, f2.detune); amt(breathLfo, 0.10, droneBus.gain);
    amt(slowLfo, 160, f1.detune); amt(slowLfo, 160, f2.detune); amt(slowLfo, 0.05, droneBus.gain);
    route(droneOut, 0.32);

    // ---------------------------------------------------------------- wind
    const windOut = ac.createGain();
    const wsrc = ac.createBufferSource(); wsrc.buffer = noise; wsrc.loop = true; wsrc.start(0, rand(0, 5));
    const wbp = biq('bandpass', 420, 0.8), wbp2 = biq('bandpass', 1700, 1.1), wlp = biq('lowpass', 2600, 0.4);
    const wair = ac.createGain(); wair.gain.value = 0.22;
    const wgust = ac.createGain(); wgust.gain.value = 0.8;
    const wlvl = ac.createGain(); wlvl.gain.value = 0;
    const wpan = panner(0);
    wsrc.connect(wbp); wsrc.connect(wbp2); wbp.connect(wlp); wbp2.connect(wair); wair.connect(wlp);
    wlp.connect(wgust); wgust.connect(wlvl); wlvl.connect(wpan); wpan.connect(windOut);
    const sweep = lfo(1 / 31); amt(sweep, 520, wbp.detune); amt(sweep, -380, wbp2.detune);
    amt(lfo(1 / 9.3), 0.2, wgust.gain); amt(lfo(1 / 14.1), 0.12, wgust.gain);
    if (wpan.pan) amt(lfo(1 / 43), 0.7, wpan.pan);
    route(windOut, 0.2);

    // ---------------------------------------------------------------- rain, bells, breath
    const rainOut = ac.createGain();  route(rainOut, 0.34);
    const bellOut = ac.createGain();  route(bellOut, 0.5);
    const breathOut = ac.createGain(); route(breathOut, 0.4);

    G = { mixIn, comp, master, analyser, revOut, droneBus, f1, f2, dv, breathLfo, slowLfo, windOut, wbp, wbp2, wlvl,
      rainOut, bellOut, breathOut, noise, white, droneOut };
    apply(true);                                    // set everything to its real starting value, no sweeps
  }

  // -------------------------------------------------------------------------------- parameter mapping
  function apply(init = false) {
    const st = model.stations, n = st.length || 1;
    let sun = 0, cloud = 0, wind = 0, precip = 0, pres = 0;
    for (const s of st) { sun += s.sun; cloud += s.cloud; wind += s.wind; precip += s.precip; pres += s.pressure; }
    sun /= n; cloud /= n; wind /= n; precip /= n; pres /= n;
    const day = clamp(model.day);
    Object.assign(S, { sun, cloud, wind, precip, day });
    S.bright = sun > 0.3;

    // root: pressure -> whole-tone step A1..E2 (hysteresis so a hovering value cannot flutter)
    const raw = clamp((pres - 990) / 50) * 3;
    if (S.rootIdx < 0 || Math.abs(raw - S.rootIdx) > 0.7) S.rootIdx = clamp(Math.round(raw), 0, 3);
    const rootQ = 33 + 2 * S.rootIdx - 2 * (1 - day);                        // night: up to a whole tone lower
    S.rootMidi = init ? rootQ : S.rootMidi + (rootQ - S.rootMidi) * (1 - Math.exp(-STEP / 6));
    const f0 = mtof(S.rootMidi);
    const D = G.dv;
    for (const v of Object.values(D)) for (const o of v.oscs) set(o.frequency, f0 * v.ratio, 0.4, 0.0004, init);

    // drone colour
    const thin = 0.35 + 0.65 * day;                                          // night is thinner
    const sunMode = smooth(0.08, 0.65, sun);                                 // minor colour -> major colour
    const shimDay = day * (1 - 0.65 * cloud);
    const g = (v, k) => v * k * 0.5;                                         // 0.5: two oscillators per voice
    set(D.root.g.gain, g(0.22 * (1 + 0.2 * cloud), 1), 3, 0.004, init);
    set(D.fifth.g.gain, g(0.1, 0.55 + 0.45 * day), 3, 0.004, init);
    set(D.oct.g.gain, g(0.12, thin), 3, 0.004, init);
    set(D.min3.g.gain, g(0.085, (1 - sunMode) * thin), 4, 0.004, init);
    set(D.maj3.g.gain, g(0.085, sunMode * thin), 4, 0.004, init);
    set(D.shimA.g.gain, g(0.06, smooth(0.12, 0.85, sun) * shimDay), 4, 0.004, init);
    set(D.shimB.g.gain, g(0.045, smooth(0.3, 0.95, sun) * shimDay), 4, 0.004, init);
    const bright = clamp((0.2 + 0.75 * sun) * (1 - 0.45 * cloud) * (0.5 + 0.5 * day));
    const cutoff = 400 * Math.pow(2, bright * 3.2);                          // ~500 Hz overcast .. ~2.6 kHz sunny
    set(G.f1.frequency, cutoff, 3, 0.004, init); set(G.f2.frequency, cutoff * 1.15, 3, 0.004, init);
    set(G.revOut.gain, 0.24 - 0.08 * cloud, 4, 0.004, init);                 // cloud = closer, drier

    // breath period: 60 s base scaled by day length (about 60 s in December, ~2x at midsummer)
    if (periodAcc > 5) {
      periodAcc = 0;
      let dl = 0, k = 0;
      for (let i = 0; i < n; i++) { const f = model.facts && model.facts(i); if (f && f.dayLen > 0) { dl += f.dayLen; k++; } }
      S.period = k ? 60 * clamp(dl / k / 28000, 0.8, 2.2) : 60;
      set(G.breathLfo.frequency, 1 / S.period, 10, 0.002, init);
      set(G.slowLfo.frequency, 1 / (S.period * 1.618), 10, 0.002, init);
    }

    // wind: calm floor, capped ceiling; a windier day whistles higher
    const wl = 0.012 + 1.05 * Math.pow(smooth(5, 60, wind), 1.15);
    set(G.wlvl.gain, wl, 3, 0.004, init);
    set(G.wbp.frequency, 260 + 7 * Math.min(wind, 70), 4, 0.004, init);
    set(G.wbp2.frequency, 1300 + 18 * Math.min(wind, 70), 4, 0.004, init);

    // rain: Poisson rate of droplets; none at all when it is dry
    const tgt = precip < 0.03 ? 0 : clamp(0.5 + 6.5 * Math.sqrt(precip), 0, 15) * (ctx.reduced ? 0.6 : 1);
    S.rain = init ? tgt : S.rain + (tgt - S.rain) * (1 - Math.exp(-STEP / 4));
    if (S.rain < 0.05 && tgt === 0) S.rain = 0;
  }

  // -------------------------------------------------------------------------------- voices
  function register(v) {
    v.n = v.srcs.length;
    voices.push(v);
    for (const s of v.srcs) s.onended = () => {
      if (--v.n > 0) return;
      const i = voices.indexOf(v); if (i >= 0) voices.splice(i, 1);
      try { v.tail.disconnect(); } catch { /* already gone */ }
    };
    while (voices.length > MAX_VOICES) steal(voices.shift());
  }
  function steal(v) {
    const t = ac.currentTime;
    v.steal.gain.setTargetAtTime(0, t, 0.03);
    for (const s of v.srcs) { try { s.stop(t + 0.3); } catch { /* ended */ } }
  }
  /** steal -> pan -> out. `steal` is a plain gain with no automation, so a voice can be faded safely
   *  even while its own envelope (possibly a value curve) is still running. */
  function voiceOut(dest, pan, from) {
    const stl = ac.createGain(); from.connect(stl);
    const pn = panner(pan); stl.connect(pn); pn.connect(dest);
    return { stl, pn };
  }

  function ringBell(freq, o) {
    const t = ac.currentTime + 0.012;
    const sum = ac.createGain();
    let tail = sum;
    if (o.lp) { const f = biq('lowpass', o.lp, 0.5); sum.connect(f); tail = f; }
    const { stl, pn } = voiceOut(G.bellOut, o.pan, tail);
    const srcs = [];
    for (const [ratio, amp, dm] of o.partials) {
      const fp = freq * ratio * (1 + rand(-0.002, 0.002));
      if (fp > 7500 || amp <= 0) continue;
      const osc = ac.createOscillator(); osc.type = 'sine'; osc.frequency.value = fp;
      const tau = (o.decay * dm) / 5;
      const g = ac.createGain(); g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(o.gain * amp, t + o.attack);
      g.gain.setTargetAtTime(0, t + o.attack, tau);
      osc.connect(g); g.connect(sum);
      osc.start(t); osc.stop(t + o.attack + tau * 9);
      srcs.push(osc);
    }
    if (srcs.length) register({ srcs, steal: stl, tail: pn });
  }

  function playChime(e) {
    const moth = e.to === 'moth';
    const pan = panFromX(e.x), hn = heightFromY(e.y);
    if (moth) {
      ringBell(mtof(noteFrom(S.rootMidi + 24, 5, hn)), {
        pan, gain: 0.10, attack: 0.014, decay: rand(2.0, 2.6), lp: 1100,
        partials: [[BELL_RATIOS[0], 1, 1], [BELL_RATIOS[1], 0.14, 0.5]],
      });
    } else {
      ringBell(mtof(noteFrom(S.rootMidi + 36, 9, hn)), {
        pan, gain: 0.13, attack: 0.004, decay: rand(3.0, 3.8), lp: 0,
        partials: [[BELL_RATIOS[0], 1, 1], [BELL_RATIOS[1], 0.42, 0.55], [BELL_RATIOS[2], 0.18, 0.3], [BELL_RATIOS[3], 0.06, 0.2]],
      });
    }
  }

  function onTransform(e) {
    if (!on || paused || !ac) return;
    e = e || {};
    if (ctx.reduced && Math.random() > 0.65) return;        // start gently when motion is reduced
    const gap = ctx.reduced ? 0.9 : 0.34;                   // 0.34 s => never more than 3 in any second
    const now = ac.currentTime;
    if (now - lastChime >= gap) { lastChime = now; playChime(e); return; }
    queue.push({ e, t: now });
    while (queue.length > (ctx.reduced ? 1 : 4)) queue.shift();
  }
  function pump() {
    if (!queue.length) return;
    const now = ac.currentTime, gap = ctx.reduced ? 0.9 : 0.34;
    while (queue.length && now - queue[0].t > 1.6) queue.shift();
    if (queue.length && now - lastChime >= gap) { lastChime = now; playChime(queue.shift().e); }
  }

  function onBreathe(e) {
    if (!on || paused || !ac) return;
    e = e || {};
    const now = ac.currentTime;
    if (now - lastBreath < 1.4) return;
    lastBreath = now;
    const t = now + 0.02, dur = 6.8;
    const pan = panFromX(e.x);
    // the exhale: noise through a bandpass that opens then closes
    const src = ac.createBufferSource(); src.buffer = G.noise; src.loop = true;
    const bp = biq('bandpass', 450, 1.1), lp = biq('lowpass', 2400, 0.4);
    bp.frequency.setValueAtTime(450, t);
    bp.frequency.exponentialRampToValueAtTime(1050, t + 1.7);
    bp.frequency.exponentialRampToValueAtTime(540, t + dur);
    const env = ac.createGain(); env.gain.value = 0;
    env.gain.setValueCurveAtTime(breathCurve(0.25, 4.2), t, dur);
    const sum = ac.createGain();
    src.connect(bp); bp.connect(lp); lp.connect(env); env.connect(sum);
    // and a low soft tone, a different pitch for each colony
    const i = Number.isFinite(e.i) ? clamp(Math.round(e.i), 0, 5) : 0;
    const deg = [...sc(), 12][i];
    const tone = ac.createOscillator(); tone.type = 'sine'; tone.frequency.value = mtof(S.rootMidi + 12 + deg);
    const tg = ac.createGain(); tg.gain.value = 0;
    tg.gain.setValueCurveAtTime(breathCurve(0.3, 3.4), t, dur);
    const tl = ac.createGain(); tl.gain.value = 0.11;
    tone.connect(tg); tg.connect(tl); tl.connect(sum);
    const g = ac.createGain(); g.gain.value = 0.42; sum.connect(g);
    const { stl, pn } = voiceOut(G.breathOut, pan, g);
    src.start(t, rand(0, 6)); tone.start(t);
    src.stop(t + dur + 0.05); tone.stop(t + dur + 0.05);
    register({ srcs: [src, tone], steal: stl, tail: pn });
  }

  function onBud(e) {
    if (!on || paused || !ac) return;
    e = e || {};
    const now = ac.currentTime;
    if (now - lastBud < 0.08) return;
    lastBud = now;
    const t = now + 0.01;
    const f = mtof(noteFrom(S.rootMidi + 36, 7, heightFromY(e.y)));
    const o1 = ac.createOscillator(); o1.type = 'sine';
    o1.frequency.setValueAtTime(f * 0.78, t); o1.frequency.exponentialRampToValueAtTime(f, t + 0.07);
    const o2 = ac.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 2.01;
    const g1 = ac.createGain(), g2 = ac.createGain();
    for (const [g, pk, tau] of [[g1, 0.17, 0.11], [g2, 0.025, 0.05]]) {
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(pk, t + 0.004); g.gain.setTargetAtTime(0, t + 0.004, tau);
    }
    const sum = ac.createGain(); o1.connect(g1); o2.connect(g2); g1.connect(sum); g2.connect(sum);
    const { stl, pn } = voiceOut(G.bellOut, panFromX(e.x), sum);
    o1.start(t); o2.start(t); o1.stop(t + 1.2); o2.stop(t + 0.6);
    register({ srcs: [o1, o2], steal: stl, tail: pn });
  }

  // -------------------------------------------------------------------------------- rain
  function grain(t) {
    if (grains >= MAX_GRAINS) return;
    const pn = panner(rand(-0.85, 0.85)); pn.connect(G.rainOut);
    const lvl = 0.55 + 0.45 * clamp(S.precip / 2);
    const done = () => { if (--grains <= 0) grains = 0; try { pn.disconnect(); } catch { /* gone */ } };
    grains++;
    if (Math.random() < 0.42) {                              // a pitched drop, high on the root's pentatonic scale
      const note = S.rootMidi + 48 + 12 * Math.floor(rand(0, 2)) + sc()[Math.floor(rand(0, 5))];
      const f = Math.min(3300, mtof(note));
      const o = ac.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f * 0.9, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.025);
      const tau = rand(0.04, 0.09), g = ac.createGain();
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(rand(0.02, 0.042) * lvl, t + 0.003);
      g.gain.setTargetAtTime(0, t + 0.003, tau);
      o.connect(g); g.connect(pn); o.start(t); o.stop(t + 0.003 + tau * 9); o.onended = done;
    } else {                                                 // a soft filtered-noise tick
      const s = ac.createBufferSource(); s.buffer = G.white;
      const bp = biq('bandpass', rand(2200, 6200), rand(1.2, 3));
      const tau = rand(0.012, 0.03), g = ac.createGain();
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(rand(0.05, 0.1) * lvl, t + 0.002);
      g.gain.setTargetAtTime(0, t + 0.002, tau);
      s.connect(bp); bp.connect(g); g.connect(pn);
      s.start(t, rand(0, 1.8)); s.stop(t + 0.002 + tau * 9); s.onended = done;
    }
  }
  function scheduleRain() {
    const now = ac.currentTime;
    if (S.rain <= 0.05) { rainNext = now; return; }
    if (rainNext < now) rainNext = now;
    let guard = 0;
    while (rainNext < now + 0.3 && guard++ < 12) {
      grain(rainNext);
      rainNext += -Math.log(1 - Math.random()) / S.rain;
    }
  }

  // -------------------------------------------------------------------------------- scheduler
  function tick() {
    if (!ac || paused || !(on || fading)) return;
    scheduleRain();
    pump();
  }
  function startTicker() { if (!tickTimer) tickTimer = setInterval(tick, TICK * 1000); }
  function stopTicker() { clearInterval(tickTimer); tickTimer = 0; }

  // -------------------------------------------------------------------------------- on / off
  /** Fade the master. `secs` >= 1: a smootherstep value curve from wherever the gain is now (so a
   *  mid-fade reversal is seamless, and the onset is soft rather than exponential-fast); shorter: a quick exponential. */
  function fadeTo(target, secs) {
    const p = G.master.gain, t = ac.currentTime;
    if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t);
    else { p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); }
    const v0 = p.value;
    if (secs < 1) { p.setValueAtTime(v0, t); p.setTargetAtTime(target, t, secs / 3); return; }
    const n = 96, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = i / (n - 1); c[i] = v0 + (target - v0) * x * x * x * (x * (x * 6 - 15) + 10); }
    p.setValueAtTime(v0, t);
    p.setValueCurveAtTime(c, t, secs);
  }
  function resume() { try { const r = ac.resume(); if (r && r.catch) r.catch(() => {}); } catch { /* ignore */ } }

  function setOn(v) {
    v = !!v;
    if (disposed || failed || v === on) return;
    if (v) {
      if (!ac) {
        try { build(); } catch (err) {
          console.warn('[sound] audio unavailable:', err && err.message);
          try { ac && ac.close(); } catch { /* ignore */ }
          ac = G = null; failed = true; control.dispose(); return;
        }
      }
      on = true; fading = false; paused = document.hidden;
      clearTimeout(offTimer);
      acc = STEP; periodAcc = 99;
      control.setLabel(true); control.el.setAttribute('aria-label', 'Turn sound off');
      if (!paused) { apply(false); fadeTo(LEVEL, FADE_S); resume(); }
      startTicker();
    } else {
      on = false; fading = true; queue.length = 0;
      control.setLabel(false); control.el.setAttribute('aria-label', 'Turn sound on');
      if (!ac) return;
      if (!paused) fadeTo(0, FADE_S);
      clearTimeout(offTimer);
      offTimer = setTimeout(() => {                         // fully silent by now: end any tails, stop the clock, save the CPU
        fading = false; stopTicker();
        if (on || !ac) return;
        for (const v of voices.slice()) steal(v);           // a suspended context would otherwise keep them for the next "on"
        offTimer = setTimeout(() => { if (!on && ac && ac.state === 'running') ac.suspend().catch(() => {}); }, 450);
      }, FADE_S * 1000 + 400);
    }
  }

  function onVisibility() {
    if (!ac || disposed) return;
    if (document.hidden) {
      if (paused) return;
      paused = true;
      fadeTo(0, 0.15);
      clearTimeout(pauseTimer);
      pauseTimer = setTimeout(() => { if (paused && ac.state === 'running') ac.suspend().catch(() => {}); }, 450);
    } else if (paused) {
      paused = false;
      clearTimeout(pauseTimer);
      if (on) { apply(false); resume(); fadeTo(LEVEL, 1.5); }
    }
  }

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.key !== 'm' && e.key !== 'M') return;
    const tg = e.target;
    if (tg instanceof Element && tg.closest('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    setOn(!on);
  }
  // a Safari/iOS context can be "interrupted" (a call, another app): the next touch wakes it
  function onPointer() { if (on && !paused && ac && ac.state !== 'running') resume(); }

  window.addEventListener('keydown', onKey);
  window.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('visibilitychange', onVisibility);
  unsub.push(bus.on('transform', onTransform), bus.on('breathe', onBreathe), bus.on('bud', onBud));

  // -------------------------------------------------------------------------------- instance
  const inst = {
    get analyser() { return G ? G.analyser : null; },
    get on() { return on; },
    get ac() { return ac; },
    get graph() { return G; },
    setOn, toggle: () => setOn(!on),
    /** { peak, rms } of the last ~43 ms of master output (post fade), or null before first start. */
    level() {
      if (!G) return null;
      const a = G.analyser, buf = inst._buf || (inst._buf = new Float32Array(a.fftSize));
      a.getFloatTimeDomainData(buf);
      let pk = 0, ss = 0;
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > pk) pk = v; ss += v * v; }
      return { peak: pk, rms: Math.sqrt(ss / buf.length) };
    },
    info() {
      return { state: ac ? ac.state : 'none', on, paused, voices: voices.length, grains, rain: +S.rain.toFixed(2),
        rootMidi: +S.rootMidi.toFixed(2), rootHz: +mtof(S.rootMidi).toFixed(1), period: +S.period.toFixed(1),
        bright: S.bright, sun: +S.sun.toFixed(2), cloud: +S.cloud.toFixed(2), wind: +S.wind.toFixed(1),
        precip: +S.precip.toFixed(2), master: G ? +G.master.gain.value.toFixed(4) : 0 };
    },
    update(ctx, dt) {
      control.tone(ctx.model.day, dt);
      if (!ac || !on || paused) return;
      acc += dt; periodAcc += dt;
      if (acc < STEP) return;
      acc = 0;
      try { apply(false); } catch (err) { console.warn('[sound]', err && err.message); }
    },
    dispose() {
      disposed = true; on = false;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('visibilitychange', onVisibility);
      unsub.forEach(u => u());
      clearTimeout(offTimer); clearTimeout(pauseTimer); stopTicker();
      queue.length = 0;
      if (ac) { try { G.master.gain.cancelScheduledValues(0); G.master.gain.value = 0; ac.close(); } catch { /* ignore */ } }
      ac = G = null;
      control.dispose();
    },
  };
  return inst;
}
