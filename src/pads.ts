// The kit: piece definitions, a full-screen drum-set layout, and pad drawing.

export type PadId =
  | 'kick'
  | 'snare'
  | 'hat-closed'
  | 'hat-open'
  | 'tom-hi'
  | 'tom-mid'
  | 'tom-floor'
  | 'crash'
  | 'ride'
  | 'splash';

export type PadKind = 'drum' | 'cymbal' | 'kick';

export interface PadDef {
  id: PadId;
  label: string;
  key: string;
  kind: PadKind;
  /** Stereo position, -1 (left) to 1 (right), as seen by the player. */
  pan: number;
  /** Reverb send, 0..1. */
  room: number;
}

export interface Pad extends PadDef {
  rgb: [number, number, number];
  /** Center and radius in CSS pixels. */
  cx: number;
  cy: number;
  r: number;
  /** performance.now() of the last hit, or -Infinity. */
  hitAt: number;
  hitGain: number;
  hover: number; // 0..1, eased
  hovering: boolean;
}

export const PAD_DEFS: PadDef[] = [
  { id: 'kick', label: 'Kick', key: '1', kind: 'kick', pan: 0, room: 0.15 },
  { id: 'snare', label: 'Snare', key: '2', kind: 'drum', pan: -0.08, room: 0.5 },
  { id: 'hat-closed', label: 'Hi-hat', key: '3', kind: 'cymbal', pan: -0.4, room: 0.2 },
  { id: 'hat-open', label: 'Open hat', key: '4', kind: 'cymbal', pan: -0.5, room: 0.3 },
  { id: 'tom-hi', label: 'High tom', key: '5', kind: 'drum', pan: -0.15, room: 0.45 },
  { id: 'tom-mid', label: 'Mid tom', key: '6', kind: 'drum', pan: 0.15, room: 0.45 },
  { id: 'tom-floor', label: 'Floor tom', key: '7', kind: 'drum', pan: 0.4, room: 0.45 },
  { id: 'crash', label: 'Crash', key: '8', kind: 'cymbal', pan: -0.55, room: 0.5 },
  { id: 'ride', label: 'Ride', key: '9', kind: 'cymbal', pan: 0.55, room: 0.35 },
  { id: 'splash', label: 'Splash', key: '0', kind: 'cymbal', pan: 0.45, room: 0.45 },
];

/**
 * Positions as [x, y, r]. x and y are fractions of the screen; r is a fraction
 * of a reference size (see layoutPads). Arranged like a right-handed kit seen
 * in a mirror: hats and crash on the left, ride and floor tom on the right,
 * toms across the top, kick at the bottom in the middle.
 */
const LANDSCAPE: Record<PadId, [number, number, number]> = {
  crash: [0.15, 0.25, 0.155],
  'hat-open': [0.075, 0.49, 0.1],
  'hat-closed': [0.19, 0.64, 0.12],
  'tom-hi': [0.4, 0.36, 0.11],
  'tom-mid': [0.6, 0.36, 0.11],
  snare: [0.355, 0.7, 0.13],
  kick: [0.515, 0.86, 0.12],
  'tom-floor': [0.69, 0.71, 0.14],
  ride: [0.865, 0.5, 0.165],
  splash: [0.84, 0.2, 0.11],
};

const PORTRAIT: Record<PadId, [number, number, number]> = {
  crash: [0.24, 0.2, 0.17],
  splash: [0.78, 0.17, 0.13],
  'tom-hi': [0.33, 0.37, 0.14],
  'tom-mid': [0.7, 0.37, 0.14],
  'hat-open': [0.13, 0.52, 0.11],
  'hat-closed': [0.2, 0.66, 0.13],
  ride: [0.84, 0.54, 0.15],
  snare: [0.5, 0.62, 0.15],
  'tom-floor': [0.77, 0.76, 0.15],
  kick: [0.42, 0.86, 0.15],
};

function readRgb(id: PadId): [number, number, number] {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--pad-${id}`).trim();
  const parts = raw.split(/\s+/).map(Number);
  return parts.length === 3 && parts.every((n) => !Number.isNaN(n))
    ? (parts as [number, number, number])
    : [200, 200, 200];
}

export function createPads(): Pad[] {
  return PAD_DEFS.map((d) => ({
    ...d,
    rgb: readRgb(d.id),
    cx: 0,
    cy: 0,
    r: 0,
    hitAt: -Infinity,
    hitGain: 0,
    hover: 0,
    hovering: false,
  }));
}

export function layoutPads(pads: Pad[], width: number, height: number) {
  const portrait = width / height < 1;
  const table = portrait ? PORTRAIT : LANDSCAPE;
  // Reference size keeps pads from overlapping on both wide and squarish screens.
  const ref = portrait ? Math.min(width, height * 0.5) : Math.min(height, width * 0.6);
  for (const p of pads) {
    const [x, y, r] = table[p.id];
    p.cx = x * width;
    p.cy = y * height;
    p.r = r * ref;
  }
}

/**
 * Returns the pad a point is over. `reach` grows each pad's hit area
 * (0.1 = 10% larger radius). Overlaps go to the pad whose center is closest
 * relative to its size.
 */
export function padAt(pads: Pad[], x: number, y: number, reach = 0.1): Pad | null {
  let best: Pad | null = null;
  let bestScore = Infinity;
  for (const p of pads) {
    const d = Math.hypot(x - p.cx, y - p.cy) / p.r;
    if (d <= 1 + reach && d < bestScore) {
      best = p;
      bestScore = d;
    }
  }
  return best;
}

export function markHit(pad: Pad, gain: number, now = performance.now()) {
  pad.hitAt = now;
  pad.hitGain = gain;
}

const ATTACK_MS = 18;
const DECAY_MS = 260;

/** 0..1 flash intensity. */
export function hitEnvelope(pad: Pad, now: number): number {
  const dt = now - pad.hitAt;
  if (dt < 0 || dt > ATTACK_MS + DECAY_MS) return 0;
  if (dt < ATTACK_MS) return dt / ATTACK_MS;
  const d = (dt - ATTACK_MS) / DECAY_MS;
  return (1 - d) * (1 - d);
}

const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2);
}

/** Scale applied to a pad at `now`: drums punch inward, cymbals wobble. */
function padScale(p: Pad, now: number, reducedMotion: boolean): number {
  const hover = 1 + p.hover * 0.025;
  if (reducedMotion) return hover;
  const dt = (now - p.hitAt) / 1000;
  if (dt < 0 || dt > 0.9) return hover;
  if (p.kind === 'cymbal') {
    return hover + 0.06 * p.hitGain * Math.sin(dt * 38) * Math.exp(-dt * 6);
  }
  // Drum head: quick squash, springs back.
  return hover - 0.07 * p.hitGain * Math.exp(-dt * 22) * Math.cos(dt * 30);
}

export function drawPads(ctx: CanvasRenderingContext2D, pads: Pad[], now: number, reducedMotion: boolean) {
  for (const p of pads) {
    // Ease hover in and out so aiming feels smooth.
    p.hover += ((p.hovering ? 1 : 0) - p.hover) * 0.25;
    const e = hitEnvelope(p, now) * (0.45 + 0.55 * p.hitGain);
    const s = padScale(p, now, reducedMotion);
    const r = p.r * s;
    const { cx, cy, rgb } = p;

    // Body
    const g = ctx.createRadialGradient(cx, cy - r * 0.3, r * 0.1, cx, cy, r);
    const base = p.kind === 'cymbal' ? 0.04 : 0.07;
    g.addColorStop(0, rgba(rgb, base + 0.06 + p.hover * 0.1 + e * 0.55));
    g.addColorStop(1, rgba(rgb, base * 0.4 + p.hover * 0.05 + e * 0.25));
    circle(ctx, cx, cy, r);
    if (e > 0.02 && !reducedMotion) {
      ctx.shadowColor = rgba(rgb, 0.7 * e);
      ctx.shadowBlur = 50 * e;
    }
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';

    // Rim
    ctx.lineWidth = p.kind === 'kick' ? 3 : p.kind === 'cymbal' ? 1.25 : 2;
    ctx.strokeStyle = rgba(rgb, 0.5 + p.hover * 0.4 + e * 0.1);
    ctx.stroke();

    // Detail: drum heads get an inner ring; cymbals get grooves and a bell.
    ctx.lineWidth = 1;
    if (p.kind === 'cymbal') {
      for (const f of [0.42, 0.62, 0.82]) {
        circle(ctx, cx, cy, r * f);
        ctx.strokeStyle = rgba(rgb, 0.1 + e * 0.25);
        ctx.stroke();
      }
      circle(ctx, cx, cy, r * 0.17);
      ctx.fillStyle = rgba(rgb, 0.22 + e * 0.5);
      ctx.fill();
    } else {
      circle(ctx, cx, cy, r * 0.86);
      ctx.strokeStyle = rgba(rgb, 0.16 + e * 0.3);
      ctx.stroke();
      if (p.kind === 'kick') {
        circle(ctx, cx, cy, r * 0.3);
        ctx.strokeStyle = rgba(rgb, 0.22 + e * 0.4);
        ctx.stroke();
      }
    }

    // Label
    const size = Math.round(Math.max(11, Math.min(13, p.r * 0.13)));
    ctx.font = `500 ${size}px "Inter Variable", Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ly = cy + r * (p.kind === 'cymbal' ? 0.52 : 0.45);
    ctx.fillStyle = `rgba(237,237,237,${0.7 + p.hover * 0.2 + e * 0.1})`;
    ctx.fillText(p.label, cx, ly);
    ctx.font = `500 ${size - 1}px "Inter Variable", Inter, system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(138,138,142,0.85)';
    ctx.fillText(p.key, cx, ly + size + 4);
  }
}
