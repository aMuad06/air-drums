// Synthesizes the drum samples in public/samples.
// Every sound is generated from oscillators, noise and simple filters, so the
// samples are original and free to use (CC0). Run with `npm run samples`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100;
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'samples');

// Deterministic noise so regenerating gives identical files.
let seed = 0x2f6e2b1;
const noise = () => {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return ((seed >>> 0) / 0xffffffff) * 2 - 1;
};

const buf = (sec) => new Float32Array(Math.round(sec * SR));
const env = (t, decay) => Math.exp(-t / decay);

/** RBJ biquad, processed in place. */
function biquad(x, type, freq, q = 0.707) {
  const w = (2 * Math.PI * freq) / SR, c = Math.cos(w), a = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; }
  else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
  else { b0 = a; b1 = 0; b2 = -a; } // band-pass, constant peak gain
  const a0 = 1 + a, a1 = -2 * c, a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

/** Sine with exponential pitch sweep f0 -> f1 over `sweep` seconds. */
function sweptSine(out, f0, f1, sweep, decay, amp = 1, drive = 0) {
  let ph = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const f = f1 + (f0 - f1) * Math.exp(-t / sweep);
    ph += (2 * Math.PI * f) / SR;
    let s = Math.sin(ph) * env(t, decay);
    if (drive) s = Math.tanh(s * (1 + drive)) / Math.tanh(1 + drive);
    out[i] += s * amp;
  }
}

function addNoise(out, decay, amp, attack = 0.0005) {
  const n = new Float32Array(out.length);
  for (let i = 0; i < n.length; i++) {
    const t = i / SR;
    n[i] = noise() * env(t, decay) * Math.min(1, t / attack);
  }
  return n.map((v, i) => (out[i] += v * amp, v));
}

/** Six detuned square waves, the classic analog metal source. */
function metal(len, base = 1) {
  const freqs = [205.3, 304.4, 369.6, 522.7, 540, 800].map((f) => f * base);
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (const f of freqs) s += ((i * f) / SR) % 1 < 0.5 ? 1 : -1;
    x[i] = s / freqs.length;
  }
  return x;
}

const mixInto = (out, src, amp, decay) => {
  for (let i = 0; i < out.length; i++) out[i] += src[i] * amp * (decay ? env(i / SR, decay) : 1);
};

function finish(x, peak = 0.9) {
  // Short fade-in avoids clicks, fade-out at the tail, then normalize.
  const fadeIn = 16, fadeOut = Math.min(x.length, Math.round(0.02 * SR));
  for (let i = 0; i < fadeIn; i++) x[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) x[x.length - 1 - i] *= i / fadeOut;
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  return x.map((v) => (v / (m || 1)) * peak);
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const kits = {
  acoustic: {
    kick() {
      const x = buf(0.6);
      sweptSine(x, 160, 52, 0.03, 0.22, 1, 0.6);
      const click = buf(0.6); addNoise(click, 0.004, 1); biquad(click, 'lp', 3500);
      mixInto(x, click, 0.5);
      return finish(x);
    },
    snare() {
      const x = buf(0.45);
      sweptSine(x, 260, 185, 0.02, 0.07, 0.55);
      const n = buf(0.45); addNoise(n, 0.13, 1); biquad(n, 'hp', 1200); biquad(n, 'lp', 9000);
      mixInto(x, n, 0.9);
      return finish(x);
    },
    hatClosed() {
      const x = buf(0.12);
      const m = metal(x.length, 1.6); biquad(m, 'hp', 7000);
      const n = buf(0.12); addNoise(n, 1, 1); biquad(n, 'hp', 8000);
      mixInto(x, m, 0.8, 0.028); mixInto(x, n, 0.4, 0.022);
      return finish(x, 0.75);
    },
    hatOpen() {
      const x = buf(0.9);
      const m = metal(x.length, 1.6); biquad(m, 'hp', 6500);
      const n = buf(0.9); addNoise(n, 1, 1); biquad(n, 'hp', 7500);
      mixInto(x, m, 0.8, 0.3); mixInto(x, n, 0.45, 0.24);
      return finish(x, 0.72);
    },
    tom() {
      const x = buf(0.7);
      sweptSine(x, 210, 130, 0.08, 0.26, 1, 0.3);
      const n = buf(0.7); addNoise(n, 0.03, 1); biquad(n, 'bp', 900, 1.2);
      mixInto(x, n, 0.25);
      return finish(x);
    },
    crash() {
      const x = buf(2.6);
      const m = metal(x.length, 2.1); biquad(m, 'hp', 4000);
      const n = buf(2.6); addNoise(n, 1, 1); biquad(n, 'hp', 5000); biquad(n, 'lp', 14000);
      mixInto(x, n, 0.9, 0.8); mixInto(x, m, 0.35, 0.55);
      return finish(x, 0.7);
    },
  },
  electronic: {
    kick() {
      const x = buf(1.1);
      sweptSine(x, 120, 45, 0.045, 0.45, 1, 1.4);
      const click = buf(1.1); addNoise(click, 0.002, 1); biquad(click, 'bp', 2500, 0.8);
      mixInto(x, click, 0.25);
      return finish(x);
    },
    snare() {
      // Clap: a few quick noise bursts followed by a short tail.
      const x = buf(0.5);
      const n = buf(0.5); for (let i = 0; i < n.length; i++) n[i] = noise();
      biquad(n, 'bp', 1150, 1.4);
      for (let i = 0; i < x.length; i++) {
        const t = i / SR;
        let e = 0;
        for (const o of [0, 0.011, 0.023]) if (t >= o) e = Math.max(e, env(t - o, 0.009));
        if (t >= 0.031) e = Math.max(e, env(t - 0.031, 0.11) * 0.8);
        x[i] = n[i] * e;
      }
      sweptSine(x, 330, 210, 0.01, 0.04, 0.15);
      return finish(x);
    },
    hatClosed() {
      const x = buf(0.09);
      const m = metal(x.length); biquad(m, 'bp', 10000, 1); biquad(m, 'hp', 7000);
      mixInto(x, m, 1, 0.018);
      return finish(x, 0.7);
    },
    hatOpen() {
      const x = buf(0.6);
      const m = metal(x.length); biquad(m, 'bp', 10000, 1); biquad(m, 'hp', 7000);
      mixInto(x, m, 1, 0.16);
      return finish(x, 0.68);
    },
    tom() {
      const x = buf(0.6);
      sweptSine(x, 240, 150, 0.05, 0.2, 1);
      return finish(x);
    },
    crash() {
      const x = buf(1.8);
      const m = metal(x.length, 1.3); biquad(m, 'bp', 8000, 0.7);
      const n = buf(1.8); addNoise(n, 1, 1); biquad(n, 'hp', 6000);
      mixInto(x, m, 0.8, 0.6); mixInto(x, n, 0.5, 0.5);
      return finish(x, 0.68);
    },
  },
};

const names = { kick: 'kick', snare: 'snare', hatClosed: 'hat-closed', hatOpen: 'hat-open', tom: 'tom', crash: 'crash' };
for (const [kit, voices] of Object.entries(kits)) {
  const dir = join(OUT, kit);
  mkdirSync(dir, { recursive: true });
  for (const [voice, fn] of Object.entries(voices)) {
    writeFileSync(join(dir, `${names[voice]}.wav`), wav(fn()));
  }
}
console.log('Wrote samples to', OUT);
