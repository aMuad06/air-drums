// Pad definitions, responsive layout, and per-pad visual state.

export type PadId = 'kick' | 'snare' | 'hat-closed' | 'hat-open' | 'tom' | 'crash';

export interface PadDef {
  id: PadId;
  label: string;
  key: string;
  /** RGB triplet, read from the matching CSS token. */
  rgb: [number, number, number];
  /** Stereo position, -1 (left) to 1 (right). */
  pan: number;
}

export interface Pad extends PadDef {
  x: number;
  y: number;
  w: number;
  h: number;
  /** performance.now() of the last hit, or -Infinity. */
  hitAt: number;
  hitGain: number;
  hover: boolean;
}

const DEFS: Omit<PadDef, 'rgb'>[] = [
  { id: 'kick', label: 'Kick', key: '1', pan: 0 },
  { id: 'snare', label: 'Snare', key: '2', pan: 0.05 },
  { id: 'hat-closed', label: 'Closed hat', key: '3', pan: -0.3 },
  { id: 'hat-open', label: 'Open hat', key: '4', pan: -0.3 },
  { id: 'tom', label: 'Tom', key: '5', pan: 0.25 },
  { id: 'crash', label: 'Crash', key: '6', pan: 0.4 },
];

function readRgb(id: PadId): [number, number, number] {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--pad-${id}`).trim();
  const parts = raw.split(/\s+/).map(Number);
  return parts.length === 3 && parts.every((n) => !Number.isNaN(n))
    ? (parts as [number, number, number])
    : [200, 200, 200];
}

export function createPads(): Pad[] {
  return DEFS.map((d) => ({
    ...d,
    rgb: readRgb(d.id),
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    hitAt: -Infinity,
    hitGain: 0,
    hover: false,
  }));
}

/**
 * Lays the pads out in CSS pixels. Wide screens: one row along the lower part
 * of the screen. Narrow or portrait screens: a 3x2 grid.
 */
export function layoutPads(pads: Pad[], width: number, height: number) {
  const narrow = width < 720 || width / height < 1;
  const gap = narrow ? 12 : 16;
  const side = narrow ? 16 : Math.max(32, width * 0.06);
  const bottom = narrow ? 32 : Math.max(32, height * 0.08);
  const cols = narrow ? 3 : 6;
  const rows = narrow ? 2 : 1;
  const w = (width - side * 2 - gap * (cols - 1)) / cols;
  // Pads are tall enough to aim at but never cover the face.
  const h = narrow ? Math.min(w * 1.05, height * 0.17) : Math.min(w * 0.9, height * 0.24);
  const top = height - bottom - rows * h - (rows - 1) * gap;

  pads.forEach((p, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    p.x = side + col * (w + gap);
    p.y = top + row * (h + gap);
    p.w = w;
    p.h = h;
  });
}

export function padAt(pads: Pad[], x: number, y: number): Pad | null {
  for (const p of pads) {
    if (x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h) return p;
  }
  return null;
}

export function markHit(pad: Pad, gain: number, now = performance.now()) {
  pad.hitAt = now;
  pad.hitGain = gain;
}

// Hit envelope: fast attack, ~250ms decay.
const ATTACK_MS = 24;
const DECAY_MS = 250;

/** 0..1 flash intensity for a pad at time `now`. */
export function hitEnvelope(pad: Pad, now: number): number {
  const dt = now - pad.hitAt;
  if (dt < 0 || dt > ATTACK_MS + DECAY_MS) return 0;
  if (dt < ATTACK_MS) return dt / ATTACK_MS;
  const d = (dt - ATTACK_MS) / DECAY_MS;
  return (1 - d) * (1 - d);
}

export function padProgress(pad: Pad, now: number): number {
  return Math.min(1, Math.max(0, (now - pad.hitAt) / (ATTACK_MS + DECAY_MS)));
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export function drawPads(ctx: CanvasRenderingContext2D, pads: Pad[], now: number, reducedMotion: boolean) {
  const radius = 20;
  for (const p of pads) {
    const e = hitEnvelope(p, now) * (0.45 + 0.55 * p.hitGain);
    const hover = p.hover ? 1 : 0;

    // Fill: calm and mostly transparent, brightens on hover and hit.
    roundRect(ctx, p.x, p.y, p.w, p.h, radius);
    ctx.fillStyle = rgba(p.rgb, 0.05 + hover * 0.07 + e * 0.4);
    if (e > 0 && !reducedMotion) {
      ctx.shadowColor = rgba(p.rgb, 0.55 * e);
      ctx.shadowBlur = 36 * e;
    }
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';

    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(p.rgb, 0.4 + hover * 0.3 + e * 0.3);
    ctx.stroke();

    // Expanding ring that fades out, scaled by velocity.
    if (!reducedMotion && p.hitAt > -Infinity) {
      const t = padProgress(p, now);
      if (t > 0 && t < 1) {
        const grow = (1 - (1 - t) * (1 - t)) * (8 + 18 * p.hitGain);
        roundRect(ctx, p.x - grow, p.y - grow, p.w + grow * 2, p.h + grow * 2, radius + grow);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(p.rgb, (1 - t) * 0.6 * (0.4 + 0.6 * p.hitGain));
        ctx.stroke();
      }
    }

    // Labels: small and quiet.
    ctx.font = '500 12px "Inter Variable", Inter, system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = `rgba(237,237,237,${0.72 + e * 0.28})`;
    ctx.fillText(p.label, p.x + 12, p.y + p.h - 12);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(138,138,142,0.9)';
    ctx.fillText(p.key, p.x + p.w - 12, p.y + p.h - 12);
  }
}
