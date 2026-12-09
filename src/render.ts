// Canvas draw loop: pads, hit effects, hand skeleton, fingertip trails.
import type { Fingertip } from './hits';
import { drawPads, type Pad } from './pads';
import { HAND_CONNECTIONS, type Hand } from './tracker';

const TRAIL_MS = 240;
const MAX_DPR = 2;
const MAX_PARTICLES = 360;

export interface Frame {
  now: number;
  pads: Pad[];
  hands: Hand[];
  tips: Fingertip[];
  toScreen: (nx: number, ny: number) => [number, number];
  showSkeleton: boolean;
  reducedMotion: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  size: number;
  rgb: [number, number, number];
}

interface Wave {
  x: number;
  y: number;
  r0: number;
  born: number;
  gain: number;
  rgb: [number, number, number];
  cymbal: boolean;
}

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;
  private trails = new Map<string, { x: number; y: number; t: number }[]>();
  private particles: Particle[] = [];
  private waves: Wave[] = [];
  private kickAt = -Infinity;
  private kickGain = 0;
  private kickRgb: [number, number, number] = [255, 255, 255];

  constructor(private canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
  }

  resize(width: number, height: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Spawns hit effects. `at` is performance.now() when the sound starts. */
  burst(pad: Pad, gain: number, at: number, x = pad.cx, y = pad.cy) {
    this.waves.push({ x: pad.cx, y: pad.cy, r0: pad.r, born: at, gain, rgb: pad.rgb, cymbal: pad.kind === 'cymbal' });
    if (pad.kind === 'kick') {
      this.kickAt = at;
      this.kickGain = gain;
      this.kickRgb = pad.rgb;
    }
    const n = Math.round(6 + gain * (pad.kind === 'cymbal' ? 22 : 14));
    // Sparks fly out from where the stick landed, mostly away from the center.
    const ox = x - pad.cx;
    const oy = y - pad.cy;
    const bias = Math.atan2(oy, ox);
    const biased = Math.hypot(ox, oy) > pad.r * 0.2;
    for (let i = 0; i < n && this.particles.length < MAX_PARTICLES; i++) {
      const a = biased && Math.random() < 0.6 ? bias + (Math.random() - 0.5) * 1.6 : Math.random() * Math.PI * 2;
      const speed = (120 + Math.random() * 380) * (0.5 + gain);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed - 60,
        born: at,
        life: 380 + Math.random() * 420,
        size: 1 + Math.random() * 2.2 * (0.6 + gain),
        rgb: pad.rgb,
      });
    }
  }

  draw(f: Frame) {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!f.reducedMotion) this.drawKickPulse(f.now);
    drawPads(ctx, f.pads, f.now, f.reducedMotion);
    if (!f.reducedMotion) {
      this.drawWaves(f.now);
      this.drawParticles(f.now);
    } else {
      this.particles.length = 0;
      this.waves.length = 0;
    }
    if (f.showSkeleton) this.drawSkeleton(f);
    if (!f.reducedMotion) this.drawTrails(f);
    this.drawTips(f);
  }

  private drawKickPulse(now: number) {
    const dt = now - this.kickAt;
    if (dt < 0 || dt > 420) return;
    const a = (1 - dt / 420) ** 2 * 0.16 * (0.4 + this.kickGain);
    const { ctx, width: W, height: H } = this;
    const g = ctx.createRadialGradient(W / 2, H, 0, W / 2, H, Math.max(W, H) * 0.9);
    const [r, gg, b] = this.kickRgb;
    g.addColorStop(0, `rgba(${r},${gg},${b},${a})`);
    g.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  private drawWaves(now: number) {
    const { ctx } = this;
    this.waves = this.waves.filter((w) => now - w.born < 520);
    for (const w of this.waves) {
      const t = (now - w.born) / 520;
      if (t < 0) continue;
      const ease = 1 - (1 - t) ** 3;
      const rings = w.cymbal ? 2 : 1;
      for (let k = 0; k < rings; k++) {
        const tk = Math.max(0, ease - k * 0.18);
        const r = w.r0 * (1 + tk * (0.35 + 0.5 * w.gain));
        ctx.beginPath();
        ctx.arc(w.x, w.y, r, 0, Math.PI * 2);
        ctx.lineWidth = (w.cymbal ? 1.5 : 2.5) * (1 - t) + 0.5;
        ctx.strokeStyle = `rgba(${w.rgb[0]},${w.rgb[1]},${w.rgb[2]},${(1 - t) * 0.7 * (0.4 + 0.6 * w.gain)})`;
        ctx.stroke();
      }
    }
  }

  private drawParticles(now: number) {
    const { ctx } = this;
    const alive: Particle[] = [];
    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      const age = now - p.born;
      if (age > p.life) continue;
      alive.push(p);
      if (age < 0) continue;
      const s = age / 1000;
      // Simple drag and gravity, evaluated in closed form so frame rate doesn't matter.
      const drag = (1 - Math.exp(-4 * s)) / 4;
      const x = p.x + p.vx * drag;
      const y = p.y + p.vy * drag + 220 * s * s;
      const life = 1 - age / p.life;
      ctx.beginPath();
      ctx.arc(x, y, p.size * (0.5 + life * 0.5), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.rgb[0]},${p.rgb[1]},${p.rgb[2]},${life * 0.9})`;
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    this.particles = alive;
  }

  private drawSkeleton(f: Frame) {
    const { ctx } = this;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(237,237,237,0.3)';
    ctx.fillStyle = 'rgba(237,237,237,0.5)';
    for (const hand of f.hands) {
      const pts = hand.points.map((p) => f.toScreen(p.x, p.y));
      ctx.beginPath();
      for (const { start, end } of HAND_CONNECTIONS) {
        const a = pts[start];
        const b = pts[end];
        if (!a || !b) continue;
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
      for (const [x, y] of pts) {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private tipColor(f: Frame, tip: Fingertip): [number, number, number] {
    const pad = tip.pad ? f.pads.find((p) => p.id === tip.pad) : null;
    return pad ? pad.rgb : [237, 237, 237];
  }

  private drawTrails(f: Frame) {
    const { ctx } = this;
    const live = new Set<string>();
    for (const tip of f.tips) {
      if (!tip.visible) continue;
      live.add(tip.key);
      let trail = this.trails.get(tip.key);
      if (!trail) this.trails.set(tip.key, (trail = []));
      const last = trail[trail.length - 1];
      if (!last || last.x !== tip.x || last.y !== tip.y) trail.push({ x: tip.x, y: tip.y, t: f.now });
    }
    ctx.lineCap = 'round';
    for (const [key, trail] of this.trails) {
      while (trail.length && f.now - trail[0].t > TRAIL_MS) trail.shift();
      if (!live.has(key) && trail.length === 0) {
        this.trails.delete(key);
        continue;
      }
      const tip = f.tips.find((t) => t.key === key);
      const [r, g, b] = tip ? this.tipColor(f, tip) : [237, 237, 237];
      for (let i = 1; i < trail.length; i++) {
        const a = trail[i - 1];
        const c = trail[i];
        const life = 1 - (f.now - c.t) / TRAIL_MS;
        if (life <= 0) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(c.x, c.y);
        ctx.lineWidth = 1 + life * 5;
        ctx.strokeStyle = `rgba(${r},${g},${b},${life * 0.5})`;
        ctx.stroke();
      }
    }
  }

  private drawTips(f: Frame) {
    const { ctx } = this;
    for (const tip of f.tips) {
      if (!tip.visible) continue;
      const [r, g, b] = this.tipColor(f, tip);
      const aiming = !!tip.pad;
      // Soft halo, then a solid core: reads as a glowing stick tip.
      const halo = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, aiming ? 18 : 12);
      halo.addColorStop(0, `rgba(${r},${g},${b},0.45)`);
      halo.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, aiming ? 18 : 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, aiming ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
    }
  }
}
