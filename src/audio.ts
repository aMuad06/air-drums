// Web Audio engine: one shared AudioContext, all samples preloaded as AudioBuffers.
//
// Signal path per hit:
//   soft + hard layer (crossfaded by velocity) -> gain -> pan -> dry bus ----> compressor -> master
//                                                          \-> reverb send -/
import { PAD_DEFS, type PadId } from './pads';

export type KitId = 'acoustic' | 'electronic';
export const KITS: { id: KitId; label: string }[] = [
  { id: 'acoustic', label: 'Acoustic' },
  { id: 'electronic', label: 'Electronic' },
];
const PAD_IDS = PAD_DEFS.map((d) => d.id);
const LAYERS = ['', '-soft'] as const;
const BASE = import.meta.env.BASE_URL;

interface Voice {
  srcs: AudioBufferSourceNode[];
  gain: GainNode;
  start: number;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dry: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private raw = new Map<string, Promise<ArrayBuffer>>();
  private buffers = new Map<string, AudioBuffer>();
  private pans = new Map<PadId, { pan: StereoPannerNode; send: GainNode }>();
  /** Open hi-hat voices, so a closed hat can choke them like a real pedal. */
  private openHats = new Set<Voice>();
  kit: KitId = 'acoustic';

  /** Starts downloading sample bytes immediately; decoding waits for the context. */
  prefetch() {
    for (const kit of KITS) {
      for (const pad of PAD_IDS) {
        for (const layer of LAYERS) {
          const key = `${kit.id}/${pad}${layer}`;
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
  }

  /** Creates (or resumes) the context. Must be called from a user gesture. */
  async unlock(): Promise<void> {
    if (!this.ctx) this.build();
    const ctx = this.ctx!;
    if (ctx.state !== 'running') await ctx.resume();
    this.prefetch();
    await Promise.all(
      [...this.raw.entries()].map(async ([key, bytes]) => {
        if (this.buffers.has(key)) return;
        const data = (await bytes).slice(0); // decodeAudioData detaches its input
        this.buffers.set(key, await ctx.decodeAudioData(data));
      }),
    );
  }

  private build() {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new Ctx({ latencyHint: 'interactive' }));

    // Gentle bus compression glues the kit together and adds punch.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 8;
    comp.ratio.value = 3;
    comp.attack.value = 0.004;
    comp.release.value = 0.14;
    this.master = ctx.createGain();
    this.master.gain.value = 1.1;
    comp.connect(this.master).connect(ctx.destination);

    this.dry = ctx.createGain();
    this.dry.connect(comp);

    const reverb = ctx.createConvolver();
    reverb.buffer = this.impulse(1.5);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.32;
    this.reverbSend.connect(reverb).connect(comp);

    for (const def of PAD_DEFS) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = def.pan;
      const send = ctx.createGain();
      send.gain.value = def.room;
      pan.connect(this.dry);
      pan.connect(send).connect(this.reverbSend);
      this.pans.set(def.id, { pan, send });
    }
  }

  /** A synthetic room: decaying stereo noise, darker as it fades. */
  private impulse(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.round(seconds * ctx.sampleRate);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    const pre = Math.round(0.012 * ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = pre; i < len; i++) {
        const t = (i - pre) / ctx.sampleRate;
        const cutoff = 0.6 * Math.exp(-t * 2.2) + 0.05;
        lp += cutoff * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.exp(-t * 4.2) * 1.6;
      }
    }
    return buf;
  }

  /** Reverb amount multiplier; Pocket makes the room a little bigger. */
  setRoom(scale: number) {
    this.reverbSend?.gain.setTargetAtTime(0.32 * scale, this.ctx?.currentTime ?? 0, 0.05);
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
    const hard = this.buffers.get(`${kit}/${pad}`);
    const soft = this.buffers.get(`${kit}/${pad}-soft`);
    const out = this.pans.get(pad);
    if (!ctx || !hard || !out) return 0;
    const t = Math.max(when ?? 0, ctx.currentTime);

    if (pad === 'hat-closed') this.chokeOpenHats(t);

    const g = ctx.createGain();
    // Loudness curve: dB-ish feel without silence at the bottom.
    const jitter = 1 + (Math.random() - 0.5) * 0.06;
    g.gain.value = (0.18 + 0.82 * gain * gain) * jitter;
    g.connect(out.pan);

    // Crossfade soft and hard layers: soft strikes sound soft, not just quieter.
    const hardMix = soft ? Math.min(1, Math.max(0, (gain - 0.3) / 0.5)) : 1;
    const detune = (Math.random() - 0.5) * 16; // a few cents, like real strikes
    const srcs: AudioBufferSourceNode[] = [];
    for (const [buffer, mix] of [
      [hard, hardMix],
      [soft, 1 - hardMix],
    ] as const) {
      if (!buffer || mix < 0.02) continue;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.detune.value = detune;
      const m = ctx.createGain();
      m.gain.value = Math.sqrt(mix);
      src.connect(m).connect(g);
      src.start(t);
      srcs.push(src);
    }

    if (pad === 'hat-open' && srcs.length) {
      const voice = { srcs, gain: g, start: t };
      this.openHats.add(voice);
      srcs[0].onended = () => this.openHats.delete(voice);
    }
    return t;
  }

  private chokeOpenHats(t: number) {
    for (const v of this.openHats) {
      if (v.start >= t) continue; // scheduled after this hit; leave it alone
      v.gain.gain.setTargetAtTime(0, t, 0.015);
      for (const s of v.srcs) s.stop(t + 0.1);
      this.openHats.delete(v);
    }
  }

  /** A short synthesized click for the metronome. Bypasses the reverb. */
  click(when: number, accent: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(accent ? 0.3 : 0.18, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    osc.connect(g).connect(this.master);
    osc.start(when);
    osc.stop(when + 0.06);
  }
}
