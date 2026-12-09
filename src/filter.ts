// One Euro filter (Casiez et al., 2012): a low-pass filter whose cutoff rises
// with speed. Slow movement gets heavy smoothing (no jitter), fast movement
// gets almost none (no lag), which is exactly what a drum strike needs.

export interface OneEuroParams {
  /** Cutoff in Hz at rest. Lower = smoother but laggier when still. */
  minCutoff: number;
  /** How quickly the cutoff opens up with speed. Higher = less lag on fast moves. */
  beta: number;
  /** Cutoff for the derivative estimate, in Hz. */
  dCutoff: number;
}

export const DEFAULT_FILTER: OneEuroParams = { minCutoff: 1.7, beta: 0.9, dCutoff: 1.0 };

const alpha = (cutoff: number, dt: number) => {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
};

export class OneEuroFilter {
  private x = 0;
  private dx = 0;
  private t = -1;

  constructor(private p: OneEuroParams = DEFAULT_FILTER) {}

  /** @param value raw sample  @param t timestamp in seconds */
  filter(value: number, t: number): number {
    if (this.t < 0) {
      this.x = value;
      this.dx = 0;
      this.t = t;
      return value;
    }
    const dt = Math.max(t - this.t, 1e-3);
    this.t = t;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.p.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset() {
    this.t = -1;
  }
}

/** Convenience pair for 2D points. */
export class OneEuroFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  constructor(p: OneEuroParams = DEFAULT_FILTER) {
    this.fx = new OneEuroFilter(p);
    this.fy = new OneEuroFilter(p);
  }
  filter(x: number, y: number, t: number): [number, number] {
    return [this.fx.filter(x, t), this.fy.filter(y, t)];
  }
}
