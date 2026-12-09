// Fingertip velocity tracking and hit detection.
import { DEFAULT_FILTER, OneEuroFilter2D } from './filter';
import { padAt, type Pad, type PadId } from './pads';
import type { Hand } from './tracker';

/** All the knobs that shape how hits feel. Velocities are in screen heights per second. */
export const TUNING = {
  /** Velocity threshold at sensitivity 1 (least sensitive) and 10 (most). */
  thresholdAtMin: 1.9,
  thresholdAtMax: 0.4,
  /** A finger re-arms once its downward speed drops below this fraction of the threshold. */
  rearmRatio: 0.4,
  /** Recent peak speed counts for this long, so a strike that slows as it reaches a pad still lands. */
  peakHoldMs: 70,
  /** Speed above the threshold that maps to full volume. */
  velocityRange: 2.6,
  /** Exponent of the velocity-to-gain curve (<1 makes soft hits louder). */
  gainCurve: 0.6,
  minGain: 0.2,
  maxGain: 1,
  /** Per-fingertip, per-pad debounce. */
  debounceMs: 110,
  /** Hits on the same pad within this window merge into one (a full-hand slap is one hit). */
  mergeMs: 40,
  /** Velocity is measured over at least this time span. */
  velocityWindowMs: 22,
  /** Hit-area growth, as a fraction of pad radius. */
  reach: 0.08,
  /** Any jump faster than this is a tracking glitch, not a strike. */
  glitchVelocity: 16,
  /** Forget a fingertip after it has been missing this long. */
  staleMs: 250,
};

/** Pocket: forgiving aim and dynamics. Applied on top of TUNING. */
export const POCKET = {
  thresholdScale: 0.72,
  reach: 0.38,
  mergeMs: 70,
  /** Gains are pulled into this range so every hit sounds confident. */
  gainFloor: 0.62,
  gainCeil: 1,
};

/** Fingertip landmark indices. "Sticks" uses only the index fingers. */
export const TIPS_STICKS = [8] as const;
export const TIPS_ALL = [4, 8, 12, 16, 20] as const;

export function thresholdFor(sensitivity: number): number {
  const t = (Math.min(10, Math.max(1, sensitivity)) - 1) / 9;
  return TUNING.thresholdAtMin + (TUNING.thresholdAtMax - TUNING.thresholdAtMin) * t;
}

export function velocityToGain(v: number, threshold: number): number {
  const n = Math.min(1, Math.max(0, (v - threshold) / TUNING.velocityRange));
  return TUNING.minGain + (TUNING.maxGain - TUNING.minGain) * Math.pow(n, TUNING.gainCurve);
}

export interface Fingertip {
  key: string;
  hand: string;
  x: number;
  y: number;
  /** Downward strike speed in screen heights per second. */
  v: number;
  pad: PadId | null;
  /** False while the finger is briefly lost but not yet forgotten. */
  visible: boolean;
}

export interface Hit {
  pad: Pad;
  gain: number;
  velocity: number;
  /** Where the strike landed, in screen pixels. */
  x: number;
  y: number;
}

interface Sample {
  t: number;
  x: number;
  y: number;
}

interface FingerState {
  filter: OneEuroFilter2D;
  raw: Sample[];
  speeds: { t: number; v: number }[];
  armed: boolean;
  lastHit: Map<PadId, number>;
  lastSeen: number;
  prevX: number;
  prevY: number;
  tip: Fingertip;
}

export type ToScreen = (nx: number, ny: number) => [number, number];

export interface DetectOptions {
  pocket: boolean;
  tips: readonly number[];
}

export class HitDetector {
  private fingers = new Map<string, FingerState>();
  private padLastHit = new Map<PadId, number>();
  threshold = thresholdFor(6);

  get tips(): Fingertip[] {
    const out: Fingertip[] = [];
    for (const f of this.fingers.values()) out.push(f.tip);
    return out;
  }

  /**
   * Processes one camera frame and returns the hits that should sound now.
   * @param now performance.now() in ms
   */
  update(hands: Hand[], now: number, toScreen: ToScreen, screenHeight: number, pads: Pad[], opts: DetectOptions): Hit[] {
    const hits: Hit[] = [];
    const seen = new Set<string>();
    const threshold = this.threshold * (opts.pocket ? POCKET.thresholdScale : 1);
    const reach = opts.pocket ? POCKET.reach : TUNING.reach;
    const mergeMs = opts.pocket ? POCKET.mergeMs : TUNING.mergeMs;

    for (const hand of hands) {
      for (const tipIndex of opts.tips) {
        const lm = hand.points[tipIndex];
        if (!lm) continue;
        const key = `${hand.id}:${tipIndex}`;
        seen.add(key);

        let f = this.fingers.get(key);
        if (!f || now - f.lastSeen > 100) {
          // New, or reacquired after a gap: start fresh so the jump isn't read as a strike.
          f = {
            filter: new OneEuroFilter2D(DEFAULT_FILTER),
            raw: [],
            speeds: [],
            armed: false,
            lastHit: f?.lastHit ?? new Map(),
            lastSeen: now,
            prevX: NaN,
            prevY: NaN,
            tip: { key, hand: hand.id, x: 0, y: 0, v: 0, pad: null, visible: true },
          };
          this.fingers.set(key, f);
        }
        f.lastSeen = now;
        f.tip.visible = true;

        // Raw positions drive velocity (no filter lag); filtered positions drive aim and drawing.
        const [rx, ry] = toScreen(lm.x, lm.y);
        f.raw.push({ t: now, x: rx, y: ry });
        if (f.raw.length > 6) f.raw.shift();
        const [fx, fy] = f.filter.filter(lm.x, lm.y, now / 1000);
        const [x, y] = toScreen(fx, fy);

        const v = this.strikeSpeed(f.raw, screenHeight);
        if (v !== null) {
          f.speeds.push({ t: now, v });
          while (f.speeds.length && now - f.speeds[0].t > TUNING.peakHoldMs) f.speeds.shift();
        }

        // Test the path travelled this frame, so fast strikes can't skip over a pad.
        const pad = this.padOnPath(pads, f.prevX, f.prevY, x, y, reach);
        f.prevX = x;
        f.prevY = y;
        f.tip.x = x;
        f.tip.y = y;
        f.tip.v = v ?? 0;
        f.tip.pad = padAt(pads, x, y, reach)?.id ?? null;

        if (v === null) continue;
        if (v < threshold * TUNING.rearmRatio) f.armed = true;
        if (!pad || !f.armed) continue;
        const peak = f.speeds.reduce((m, s) => Math.max(m, s.v), 0);
        if (peak < threshold || peak > TUNING.glitchVelocity) continue;

        const last = f.lastHit.get(pad.id) ?? -Infinity;
        if (now - last < TUNING.debounceMs) continue;
        f.lastHit.set(pad.id, now);
        f.armed = false;
        f.speeds.length = 0;

        let gain = velocityToGain(peak, threshold);
        if (opts.pocket) gain = POCKET.gainFloor + (POCKET.gainCeil - POCKET.gainFloor) * gain;
        const padLast = this.padLastHit.get(pad.id) ?? -Infinity;
        if (now - padLast < mergeMs) continue;
        this.padLastHit.set(pad.id, now);
        hits.push({ pad, gain, velocity: peak, x, y });
      }
    }

    for (const [key, f] of this.fingers) {
      if (seen.has(key)) continue;
      f.tip.visible = false;
      if (now - f.lastSeen > TUNING.staleMs) this.fingers.delete(key);
    }
    for (const p of pads) p.hovering = false;
    for (const f of this.fingers.values()) {
      if (!f.tip.visible || !f.tip.pad) continue;
      const p = pads.find((pp) => pp.id === f.tip.pad);
      if (p) p.hovering = true;
    }
    return hits;
  }

  /**
   * Downward strike speed. Mostly-downward diagonal strikes count at full speed;
   * sideways sweeps only count their vertical part.
   */
  private strikeSpeed(h: Sample[], screenHeight: number): number | null {
    if (h.length < 2) return null;
    const last = h[h.length - 1];
    for (let i = h.length - 2; i >= 0; i--) {
      const dt = last.t - h[i].t;
      if (dt >= TUNING.velocityWindowMs || i === 0) {
        if (dt <= 0) return null;
        const vx = (last.x - h[i].x) / screenHeight / (dt / 1000);
        const vy = (last.y - h[i].y) / screenHeight / (dt / 1000);
        return vy > 0 && vy >= Math.abs(vx) * 0.6 ? Math.hypot(vx, vy) : vy;
      }
    }
    return null;
  }

  private padOnPath(pads: Pad[], x0: number, y0: number, x1: number, y1: number, reach: number): Pad | null {
    if (Number.isNaN(x0)) return padAt(pads, x1, y1, reach);
    const steps = 5;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = padAt(pads, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, reach);
      if (p) return p;
    }
    return null;
  }

  clear() {
    this.fingers.clear();
  }
}
