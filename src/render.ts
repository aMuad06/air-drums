// Canvas draw loop: pads, hand skeleton, fingertip trails.
import type { Fingertip } from './hits';
import { drawPads, type Pad } from './pads';
import { HAND_CONNECTIONS, type Hand } from './tracker';

const TRAIL_MS = 220;
const MAX_DPR = 2;

export interface Frame {
  now: number;
  pads: Pad[];
  hands: Hand[];
  tips: Fingertip[];
  toScreen: (nx: number, ny: number) => [number, number];
  showSkeleton: boolean;
  reducedMotion: boolean;
}

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  width = 0;
  height = 0;
  private trails = new Map<string, { x: number; y: number; t: number }[]>();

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

  draw(f: Frame) {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    drawPads(ctx, f.pads, f.now, f.reducedMotion);
    if (f.showSkeleton) this.drawSkeleton(f);
    if (!f.reducedMotion) this.drawTrails(f);
    this.drawTips(f);
  }

  private drawSkeleton(f: Frame) {
    const { ctx } = this;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(237,237,237,0.32)';
    ctx.fillStyle = 'rgba(237,237,237,0.55)';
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
      for (let i = 1; i < trail.length; i++) {
        const a = trail[i - 1];
        const b = trail[i];
        const life = 1 - (f.now - b.t) / TRAIL_MS;
        if (life <= 0) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineWidth = 1 + life * 3;
        ctx.strokeStyle = `rgba(237,237,237,${life * 0.45})`;
        ctx.stroke();
      }
    }
  }

  private drawTips(f: Frame) {
    const { ctx } = this;
    for (const tip of f.tips) {
      if (!tip.visible) continue;
      const pad = tip.pad ? f.pads.find((p) => p.id === tip.pad) : null;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, pad ? 5 : 4, 0, Math.PI * 2);
      ctx.fillStyle = pad ? `rgb(${pad.rgb.join(',')})` : 'rgba(237,237,237,0.85)';
      ctx.fill();
    }
  }
}
