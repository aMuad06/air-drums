// Web Audio engine: one shared AudioContext, all samples preloaded as AudioBuffers.
import type { PadId } from './pads';

export type KitId = 'acoustic' | 'electronic';
export const KITS: { id: KitId; label: string }[] = [
  { id: 'acoustic', label: 'Acoustic' },
  { id: 'electronic', label: 'Electronic' },
];
const PAD_IDS: PadId[] = ['kick', 'snare', 'hat-closed', 'hat-open', 'tom', 'crash'];
const BASE = import.meta.env.BASE_URL;

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private raw = new Map<string, Promise<ArrayBuffer>>();
  private buffers = new Map<string, AudioBuffer>();
  private pans = new Map<PadId, StereoPannerNode>();
  /** Open hi-hat voices, so a closed hat can choke them like a real pedal. */
  private openHats = new Set<{ src: AudioBufferSourceNode; gain: GainNode; start: number }>();
  kit: KitId = 'acoustic';

  /** Starts downloading sample bytes immediately; decoding waits for the context. */
  prefetch() {
    for (const kit of KITS) {
      for (const pad of PAD_IDS) {
        const key = `${kit.id}/${pad}`;
        if (this.raw.has(key)) continue;
        this.raw.set(
          key,
          fetch(`${BASE}samples/${key}.wav`).then((r) => {
            if (!r.ok) throw new Error(`Sample ${key} failed: ${r.status}`);
            return r.arrayBuffer();
          }),
        );
      }
    }
  }

  /** Creates (or resumes) the context. Must be called from a user gesture. */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.85;
      this.master.connect(this.ctx.destination);
      for (const id of PAD_IDS) {
        const pan = this.ctx.createStereoPanner();
        pan.connect(this.master);
        this.pans.set(id, pan);
      }
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.prefetch();
    await Promise.all(
      [...this.raw.entries()].map(async ([key, bytes]) => {
        if (this.buffers.has(key)) return;
        const data = (await bytes).slice(0); // decodeAudioData detaches its input
        this.buffers.set(key, await this.ctx!.decodeAudioData(data));
      }),
    );
  }

  setPan(id: PadId, pan: number) {
    this.pans.get(id)?.pan.setValueAtTime(pan, 0);
  }

  get now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  /** Output latency estimate in ms (buffering + hardware). */
  get outputLatencyMs(): number {
    if (!this.ctx) return 0;
    return ((this.ctx.baseLatency ?? 0) + (this.ctx.outputLatency ?? 0)) * 1000;
  }

  /**
   * Plays a pad. `when` is an AudioContext time; omit it to play immediately.
   * Returns the time the sound starts.
   */
  play(pad: PadId, gain: number, when?: number, kit: KitId = this.kit): number {
    const ctx = this.ctx;
    const buffer = this.buffers.get(`${kit}/${pad}`);
    const out = this.pans.get(pad);
    if (!ctx || !buffer || !out) return 0;
    const t = Math.max(when ?? 0, ctx.currentTime);

    if (pad === 'hat-closed') this.chokeOpenHats(t);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const g = ctx.createGain();
    // Velocity maps to gain on a gentle curve; dB-ish feel without silence at the bottom.
    g.gain.value = gain * gain * 0.85 + 0.15 * gain;
    src.connect(g).connect(out);
    src.start(t);

    if (pad === 'hat-open') {
      const voice = { src, gain: g, start: t };
      this.openHats.add(voice);
      src.onended = () => this.openHats.delete(voice);
    }
    return t;
  }

  private chokeOpenHats(t: number) {
    for (const v of this.openHats) {
      if (v.start >= t) continue; // scheduled after this hit; leave it alone
      v.gain.gain.setTargetAtTime(0, t, 0.012);
      v.src.stop(t + 0.08);
      this.openHats.delete(v);
    }
  }

  /** A short synthesized click for the metronome. */
  click(when: number, accent: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(accent ? 0.32 : 0.2, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    osc.connect(g).connect(this.master);
    osc.start(when);
    osc.stop(when + 0.06);
  }
}
