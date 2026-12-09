// Shared transport, metronome and loop recorder.
// Everything is scheduled on the AudioContext clock with a short lookahead,
// so timing stays sample-accurate even if the main thread hiccups.
import type { AudioEngine } from './audio';
import type { PadId } from './pads';

const LOOKAHEAD_S = 0.12;
const TICK_MS = 25;
const BEATS_PER_BAR = 4;

export type LooperState = 'empty' | 'stopped' | 'recording' | 'playing';

interface LoopEvent {
  beat: number; // position within the loop, in beats
  pad: PadId;
  gain: number;
}

export class Looper {
  bpm = 100;
  bars: 1 | 2 | 4 = 2;
  metronome = false;
  state: LooperState = 'empty';
  layers: LoopEvent[][] = [];

  /** Audio time of beat 0. */
  private origin = 0;
  /** Beats already handed to the audio engine. */
  private scheduledTo = 0;
  private running = false;
  private timer: number | null = null;
  private recording: LoopEvent[] | null = null;
  private recordStartBeat = 0;
  /** Notifies the UI on every state change (not every tick). */
  onChange: () => void = () => {};
  /** Fires when an event is scheduled, with its AudioContext time, so the pad can flash in sync. */
  onPlayback: (pad: PadId, gain: number, time: number) => void = () => {};

  constructor(private audio: AudioEngine) {}

  get loopBeats() {
    return this.bars * BEATS_PER_BAR;
  }
  private get spb() {
    return 60 / this.bpm;
  }
  get hasLoop() {
    return this.layers.length > 0;
  }

  get isRunning() {
    return this.running;
  }

  /**
   * Pocket timing. When the transport runs, a hit just before a 16th note is
   * delayed onto it (up to `maxAheadS`); a late hit plays now but is recorded on
   * the grid. Returns when to play and when to record, in AudioContext time.
   */
  snap(t: number, maxAheadS = 0.055): { play: number; record: number } {
    if (!this.running) return { play: t, record: t };
    const step = this.spb / 4;
    const grid = this.origin + Math.round((t - this.origin) / step) * step;
    if (grid > t) return grid - t <= maxAheadS ? { play: grid, record: grid } : { play: t, record: t };
    return t - grid <= step / 2 ? { play: t, record: grid } : { play: t, record: t };
  }

  /** Current beat since origin, or null when the transport is idle. */
  currentBeat(): number | null {
    if (!this.running || !this.audio.ctx) return null;
    return (this.audio.now - this.origin) / this.spb;
  }

  /** 0-based position within the loop, in beats. */
  loopPosition(): number | null {
    const b = this.currentBeat();
    return b === null ? null : ((b % this.loopBeats) + this.loopBeats) % this.loopBeats;
  }

  /** Beats recorded so far in the active take. */
  recordedBeats(): number {
    const b = this.currentBeat();
    return b === null || this.state !== 'recording' ? 0 : Math.max(0, b - this.recordStartBeat);
  }

  setBpm(bpm: number) {
    if (this.running) {
      // Keep the current musical position while changing speed.
      const beat = this.currentBeat() ?? 0;
      this.bpm = bpm;
      this.origin = this.audio.now - beat * this.spb;
    } else {
      this.bpm = bpm;
    }
  }

  setBars(bars: 1 | 2 | 4) {
    if (this.hasLoop || this.state === 'recording') return;
    this.bars = bars;
    this.onChange();
  }

  setMetronome(on: boolean) {
    this.metronome = on;
    if (on && !this.running) this.startTransport(this.audio.now + 0.05);
    if (!on && this.state !== 'playing' && this.state !== 'recording') this.stopTransport();
    this.onChange();
  }

  /** R: start a take, overdub a new layer, or finish the current take early. */
  toggleRecord() {
    if (!this.audio.ctx) return;
    if (this.state === 'recording') {
      this.commitTake();
      this.onChange();
      return;
    }
    if (this.state === 'playing') {
      // Overdub: record one full cycle starting from where we are now.
      this.recordStartBeat = this.currentBeat() ?? 0;
    } else {
      // Fresh take (or restart of a stopped loop with a new layer): beat 0 is now.
      this.startTransport(this.audio.now);
      this.recordStartBeat = 0;
    }
    this.recording = [];
    this.state = 'recording';
    this.onChange();
  }

  /** Space: play or stop the loop. */
  togglePlay() {
    if (this.state === 'recording') {
      this.commitTake();
      this.state = this.hasLoop ? 'stopped' : 'empty';
      if (!this.metronome) this.stopTransport();
    } else if (this.state === 'playing') {
      this.state = 'stopped';
      if (!this.metronome) this.stopTransport();
    } else if (this.hasLoop) {
      this.startTransport(this.audio.now + 0.03);
      this.state = 'playing';
    }
    this.onChange();
  }

  clear() {
    this.layers = [];
    this.recording = null;
    this.state = 'empty';
    if (!this.metronome) this.stopTransport();
    this.onChange();
  }

  /** Call for every live hit. `time` is the AudioContext time the sound starts. */
  record(pad: PadId, gain: number, time: number) {
    if (this.state !== 'recording' || !this.recording) return;
    const beat = (time - this.origin) / this.spb;
    if (beat < this.recordStartBeat - 0.05) return;
    const pos = ((beat % this.loopBeats) + this.loopBeats) % this.loopBeats;
    this.recording.push({ beat: pos, pad, gain });
  }

  private commitTake() {
    const take = this.recording;
    this.recording = null;
    if (take && take.length > 0) {
      this.layers.push(take);
      // The scheduler has already looked ahead past "now", so hand over any
      // events of the new layer that fall inside that window.
      const nowBeat = (this.audio.now - this.origin) / this.spb;
      this.scheduleRange([take], nowBeat, this.scheduledTo);
    }
    this.state = this.hasLoop ? 'playing' : 'empty';
    if (!this.hasLoop && !this.metronome) this.stopTransport();
  }

  private startTransport(at: number) {
    // A restart re-aligns beat 0 so recordings and clicks share a grid.
    this.origin = at;
    this.scheduledTo = 0;
    this.running = true;
    if (this.timer === null) {
      this.timer = window.setInterval(() => this.tick(), TICK_MS);
    }
    this.tick();
  }

  private stopTransport() {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick() {
    if (!this.running || !this.audio.ctx) return;
    const now = this.audio.now;

    // Auto-finish a take after one full loop cycle.
    if (this.state === 'recording') {
      const beat = (now - this.origin) / this.spb;
      if (beat - this.recordStartBeat >= this.loopBeats) {
        this.commitTake();
        this.onChange();
      }
    }

    const from = Math.max(this.scheduledTo, (now - this.origin) / this.spb);
    const to = (now + LOOKAHEAD_S - this.origin) / this.spb;
    if (to <= from) return;

    if (this.metronome) {
      for (let b = Math.ceil(from - 1e-9); b < to; b++) {
        if (b < 0) continue;
        this.audio.click(this.origin + b * this.spb, b % BEATS_PER_BAR === 0);
      }
    }

    // Layers play back while playing and while overdubbing.
    if ((this.state === 'playing' || this.state === 'recording') && this.hasLoop) {
      this.scheduleRange(this.layers, from, to);
    }
    this.scheduledTo = to;
  }

  /** Schedules every event of `layers` whose absolute beat is in [from, to). */
  private scheduleRange(layers: LoopEvent[][], from: number, to: number) {
    if (to <= from) return;
    const L = this.loopBeats;
    for (let c = Math.floor(from / L); c <= Math.floor(to / L); c++) {
      for (const layer of layers) {
        for (const e of layer) {
          const abs = c * L + e.beat;
          if (abs < from || abs >= to) continue;
          const at = this.audio.play(e.pad, e.gain, this.origin + abs * this.spb);
          this.onPlayback(e.pad, e.gain, at);
        }
      }
    }
  }
}
