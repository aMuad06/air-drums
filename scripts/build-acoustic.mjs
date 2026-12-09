// Builds the acoustic kit in public/samples/acoustic from Virtuosity Drums
// (https://github.com/sfzinstruments/virtuosity_drums, CC0 1.0).
//
// For every piece it downloads the close, mid, overhead and room microphones,
// mixes them with per-piece weights, trims the tail, and writes a soft and a
// hard velocity layer as 16-bit mono WAV. Requires macOS `afconvert` (FLAC decode).
//
//   node scripts/build-acoustic.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'virtuosity');
const OUT = join(ROOT, 'public', 'samples', 'acoustic');
const REPO = 'sfzinstruments/virtuosity_drums';
const RAW = `https://raw.githubusercontent.com/${REPO}/master/`;
const SR = 44100;

const CLOSE_KICK = { kickmic: 1, mid: 0.35, oh: 0.45, room: 0.35 };
const CLOSE_SNARE = { snaremic: 1, mid: 0.35, oh: 0.55, room: 0.4 };
const KIT_MICS = { oh: 1, mid: 0.6, room: 0.45 };
const HATS = { oh: 1, snaremic: 0.2, mid: 0.4, room: 0.3 };

/**
 * id: output name. art: articulation. layers: [soft, hard] velocity layers.
 * rate: optional resample factor (<1 lowers pitch), maxSec: tail length.
 */
const PIECES = [
  { id: 'kick', art: 'kick_snoff', layers: [2, 4], mics: CLOSE_KICK, maxSec: 1.2 },
  { id: 'snare', art: 'snare_center', layers: [16, 34], mics: CLOSE_SNARE, maxSec: 1.2 },
  { id: 'hat-closed', art: 'hh_closed', layers: [2, 4], mics: HATS, maxSec: 0.6 },
  { id: 'hat-open', art: 'hh_open', layers: [2, 4], mics: HATS, maxSec: 2.2 },
  { id: 'tom-hi', art: 'htom_center', layers: [8, 15], mics: KIT_MICS, maxSec: 1.6 },
  { id: 'tom-mid', art: 'ltom_center', layers: [8, 15], mics: KIT_MICS, maxSec: 1.8 },
  { id: 'tom-floor', art: 'ltom_center', layers: [8, 15], mics: KIT_MICS, rate: 0.74, maxSec: 2.2 },
  { id: 'crash', art: 'crash_crash', layers: [2, 3], mics: KIT_MICS, maxSec: 3.5 },
  { id: 'ride', art: 'ride_ride', layers: [2, 3], mics: KIT_MICS, maxSec: 3 },
  { id: 'splash', art: 'crash_crash', layers: [1, 3], mics: KIT_MICS, rate: 1.45, maxSec: 1.6 },
];

function listFiles() {
  const cached = join(CACHE, 'tree.txt');
  if (!existsSync(cached)) {
    mkdirSync(CACHE, { recursive: true });
    const out = execFileSync('gh', ['api', `repos/${REPO}/git/trees/master?recursive=1`, '--jq', '.tree[].path'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    writeFileSync(cached, out);
  }
  return readFileSync(cached, 'utf8').split('\n');
}

function findPath(files, mic, art, vl) {
  const re = new RegExp(`^Samples/${mic}/[^/]+/${mic}_${art}_vl${vl}(_rr1)?\\.flac$`);
  return files.find((f) => re.test(f));
}

async function fetchWav(path) {
  const flac = join(CACHE, path);
  const wav = flac.replace(/\.flac$/, '.wav');
  if (!existsSync(wav)) {
    mkdirSync(dirname(flac), { recursive: true });
    const res = await fetch(RAW + path);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    writeFileSync(flac, Buffer.from(await res.arrayBuffer()));
    execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${SR}`, flac, wav]);
  }
  return readWav(readFileSync(wav));
}

/** Reads 16-bit PCM WAV and returns mono Float32 at the file's rate. */
function readWav(buf) {
  let off = 12, fmt, data;
  while (off < buf.length - 8) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12) };
    if (id === 'data') data = buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  const frames = data.length / 2 / fmt.ch;
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < fmt.ch; c++) s += data.readInt16LE((i * fmt.ch + c) * 2);
    out[i] = s / fmt.ch / 32768;
  }
  return out;
}

function resample(x, rate) {
  const n = Math.floor(x.length / rate);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * rate, j = Math.floor(p), f = p - j;
    y[i] = (x[j] ?? 0) * (1 - f) + (x[j + 1] ?? 0) * f;
  }
  return y;
}

function trim(x, maxSec) {
  // Start at the first transient, end where the tail falls below -60 dB.
  let start = 0;
  while (start < x.length && Math.abs(x[start]) < 0.003) start++;
  start = Math.max(0, start - 32);
  let end = Math.min(x.length, start + Math.round(maxSec * SR));
  let lastLoud = start;
  for (let i = start; i < end; i++) if (Math.abs(x[i]) > 0.001) lastLoud = i;
  end = Math.min(end, lastLoud + Math.round(0.05 * SR));
  const y = x.slice(start, end);
  const fade = Math.min(y.length, Math.round(0.08 * SR));
  for (let i = 0; i < fade; i++) y[y.length - 1 - i] *= i / fade;
  return y;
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

const files = listFiles();
mkdirSync(OUT, { recursive: true });

for (const piece of PIECES) {
  const mixes = [];
  for (const vl of piece.layers) {
    let mix = null;
    for (const [mic, weight] of Object.entries(piece.mics)) {
      const path = findPath(files, mic, piece.art, vl);
      if (!path) throw new Error(`Missing ${mic} ${piece.art} vl${vl}`);
      const x = await fetchWav(path);
      if (!mix) mix = new Float32Array(x.length);
      for (let i = 0; i < Math.min(mix.length, x.length); i++) mix[i] += x[i] * weight;
    }
    if (piece.rate) mix = resample(mix, piece.rate);
    mixes.push(trim(mix, piece.maxSec));
  }
  // Normalize the hard layer to -1 dBFS and keep the soft layer's relative level.
  const peakOf = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const peak = peakOf(mixes[1]);
  const softPeak = peakOf(mixes[0]);
  const g = 0.89 / peak;
  // Soft layers are boosted a little so quiet hits still read; dynamics come from gain at playback.
  const gs = Math.min(0.89 / softPeak, g * 1.6);
  writeFileSync(join(OUT, `${piece.id}-soft.wav`), wav(mixes[0].map((v) => v * gs)));
  writeFileSync(join(OUT, `${piece.id}.wav`), wav(mixes[1].map((v) => v * g)));
  console.log(piece.id, (mixes[1].length / SR).toFixed(2) + 's');
}
