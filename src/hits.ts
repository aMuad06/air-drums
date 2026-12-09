// Fingertip velocity tracking and hit detection.
import { DEFAULT_FILTER, OneEuroFilter2D } from './filter';
import { padAt, type Pad, type PadId } from './pads';
import { FINGERTIPS, type Hand } from './tracker';

/** All the knobs that shape how hits feel. Velocities are in screen heights per second. */
export const TUNING = {
  /** Velocity threshold at sensitivity 1 (least sensitive) and 10 (most). */
  thresholdAtMin: 2.4,
  thresholdAtMax: 0.55,
  /** A finger re-arms once its downward speed drops below this fraction of the threshold. */
  rearmRatio: 0.35,
  /** Speed above the threshold that maps to full volume. */
  velocityRange: 3.2,
  /** Exponent of the velocity-to-gain curve (<1 makes soft hits louder). */
  gainCurve: 0.6,
  minGain: 0.18,
  maxGain: 1,
  /** Per-fingertip, per-pad debounce. */
  debounceMs: 120,
  /** Hits on the same pad within this window merge into one (a full-hand slap is one hit). */
  mergeMs: 40,
  /** Velocity is measured over at least this time span, to reduce noise. */
  velocityWindowMs: 28,
  /** Any jump faster than this is a tracking glitch, not a strike. */
  glitchVelocity: 14,
  /** Forget a fingertip after it has been missing this long. */
  staleMs: 250,
};

/** Maps sensitivity (1..10) to a velocity threshold. */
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
  x: number;
  y: number;
  /** Downward velocity in screen heights per second. */
  vy: number;
  pad: PadId | null;
  /** False while the finger is briefly lost but not yet forgotten. */
  visible: boolean;
}

export interface Hit {
  pad: Pad;
  gain: number;
  velocity: number;
}

interface FingerState {
  filter: OneEuroFilter2D;
  history: { t: number; x: number; y: number }[];
  armed: boolean;
  lastHit: Map<PadId, number>;
  lastSeen: number;
  tip: Fingertip;
}

export type ToScreen = (nx: number, ny: number) => [number, number];

export class HitDetector {
  private fingers = new Map<string, FingerState>();
  private padLastHit = new Map<PadId, number>();
  threshold = thresholdFor(6);

  /** Currently tracked fingertips, in screen pixels. */
  get tips(): Fingertip[] {
    const out: Fingertip[] = [];
    for (const f of this.fingers.values()) out.push(f.tip);
    return out;
  }

  /**
   * Processes one camera frame. Returns the hits that should sound now.
   * @param now performance.now() in ms
   */
  update(hands: Hand[], now: number, toScreen: ToScreen, screenHeight: number, pads: Pad[]): Hit[] {
    const hits: Hit[] = [];
    const tSec = now / 1000;
    const seen = new Set<string>();

    for (const hand of hands) {
      for (const tipIndex of FINGERTIPS) {
        const lm = hand.points[tipIndex];
        if (!lm) continue;
        const key = `${hand.id}:${tipIndex}`;
        seen.add(key);

        let f = this.fingers.get(key);
        if (!f) {
          f = {
            filter: new OneEuroFilter2D(DEFAULT_FILTER),
            history: [],
            armed: false,
            lastHit: new Map(),
            lastSeen: now,
            tip: { key, x: 0, y: 0, vy: 0, pad: null, visible: true },
          };
          this.fingers.set(key, f);
        }
        if (now - f.lastSeen > 100) {
          // Reacquired after a gap: start fresh so the jump is not read as a strike.
          f.filter = new OneEuroFilter2D(DEFAULT_FILTER);
          f.history.length = 0;
          f.armed = false;
        }
        f.lastSeen = now;
        f.tip.visible = true;

        const [fx, fy] = f.filter.filter(lm.x, lm.y, tSec);
        const [x, y] = toScreen(fx, fy);
        f.history.push({ t: now, x, y });
        if (f.history.length > 8) f.history.shift();

        const vy = this.velocity(f.history, screenHeight);
        const pad = padAt(pads, x, y);
        f.tip.x = x;
        f.tip.y = y;
        f.tip.vy = vy ?? 0;
        f.tip.pad = pad?.id ?? null;

        if (vy === null) continue;
        if (vy < this.threshold * TUNING.rearmRatio) f.armed = true;
        if (!pad || !f.armed || vy < this.threshold || vy > TUNING.glitchVelocity) continue;

        const last = f.lastHit.get(pad.id) ?? -Infinity;
        if (now - last < TUNING.debounceMs) continue;
        f.lastHit.set(pad.id, now);
        f.armed = false;

        const gain = velocityToGain(vy, this.threshold);
        const padLast = this.padLastHit.get(pad.id) ?? -Infinity;
        if (now - padLast < TUNING.mergeMs) continue;
        this.padLastHit.set(pad.id, now);
        hits.push({ pad, gain, velocity: vy });
      }
    }

    for (const [key, f] of this.fingers) {
      if (seen.has(key)) continue;
      f.tip.visible = false;
      if (now - f.lastSeen > TUNING.staleMs) this.fingers.delete(key);
    }
    for (const p of pads) p.hover = false;
    for (const f of this.fingers.values()) {
      if (!f.tip.visible || !f.tip.pad) continue;
      const p = pads.find((pp) => pp.id === f.tip.pad);
      if (p) p.hover = true;
    }
    return hits;
  }

  /** Downward velocity over the most recent window, or null if there is too little history. */
  private velocity(h: FingerState['history'], screenHeight: number): number | null {
    if (h.length < 3) return null;
    const last = h[h.length - 1];
    for (let i = h.length - 2; i >= 0; i--) {
      const dt = last.t - h[i].t;
      if (dt >= TUNING.velocityWindowMs) {
        return (last.y - h[i].y) / screenHeight / (dt / 1000);
      }
    }
    return null;
  }

  clear() {
    this.fingers.clear();
  }
}
