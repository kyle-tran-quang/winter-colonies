// Small DSP helpers for the soundscape: maths, procedural noise buffers, a procedural reverb
// impulse response and a soft-clip curve. No audio files anywhere; everything is generated here.

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = arr => arr[Math.floor(Math.random() * arr.length)];
/** MIDI note number to Hz (A4 = 69 = 440 Hz). */
export const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

/**
 * Seamlessly loopable pink noise (Paul Kellet's filter), `channels` independent channels.
 * The loop seam is hidden with an equal-power crossfade of the tail into the head.
 */
export function pinkNoise(ac, seconds = 8, channels = 2, fade = 0.35) {
  const sr = ac.sampleRate, L = Math.floor(seconds * sr), N = Math.floor(fade * sr);
  const buf = ac.createBuffer(channels, L, sr);
  for (let c = 0; c < channels; c++) {
    const raw = new Float32Array(L + N);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    const out = buf.getChannelData(c);
    out.set(raw.subarray(0, L));
    for (let j = 0; j < N; j++) {
      const a = (j / N) * Math.PI / 2;
      out[j] = raw[j] * Math.sin(a) + raw[L + j] * Math.cos(a);
    }
  }
  return buf;
}

/** Mono white noise, for very short grains (rain). */
export function whiteNoise(ac, seconds = 2) {
  const buf = ac.createBuffer(1, Math.floor(seconds * ac.sampleRate), ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/**
 * Procedural reverb tail: exponentially decaying noise that also darkens as it decays (a one-pole
 * low-pass whose cutoff falls with time), 20 ms pre-delay, a soft 30 ms swell-in. Stereo, decorrelated.
 */
export function impulseResponse(ac, seconds = 3.5, preDelay = 0.02) {
  const sr = ac.sampleRate, L = Math.floor(seconds * sr), pd = Math.floor(preDelay * sr);
  const buf = ac.createBuffer(2, L, sr);
  const rate = 6.91 / (seconds * 0.9);            // about -60 dB at 90% of the length
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = pd; i < L; i++) {
      const t = (i - pd) / sr;
      const k = lerp(0.5, 0.09, Math.pow(Math.min(1, t / seconds), 0.5));   // one-pole coefficient
      lp += k * ((Math.random() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-rate * t) * Math.min(1, t / 0.03);
    }
  }
  return buf;
}

/**
 * tanh soft clip. A WaveShaper clamps its input to [-1, 1], so the output can never exceed tanh(1) = 0.76
 * whatever happens upstream; with the master gain at 0.22 the hard ceiling is about 0.17 (-15 dBFS).
 * For ordinary levels it is nearly transparent.
 */
export function softClipCurve(n = 2049) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = Math.tanh((i / (n - 1)) * 2 - 1);
  return c;
}
