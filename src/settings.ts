// Persisted user settings. Changes apply instantly and are saved on every change.
import type { KitId } from './audio';

export interface Settings {
  sensitivity: number; // 1..10
  showVideo: boolean;
  showSkeleton: boolean;
  mirror: boolean;
  kit: KitId;
  bpm: number;
  bars: 1 | 2 | 4;
  metronome: boolean;
  /** Assist: tighter timing, forgiving aim, even dynamics. */
  pocket: boolean;
  /** Which fingertips play: index fingers only, or all five. */
  strike: 'sticks' | 'fingers';
}

const KEY = 'air-drums:settings';
const COACH_KEY = 'air-drums:coached';

export const DEFAULTS: Settings = {
  sensitivity: 6,
  showVideo: true,
  showSkeleton: false,
  mirror: true,
  kit: 'acoustic',
  bpm: 100,
  bars: 2,
  metronome: false,
  pocket: true,
  strike: 'sticks',
};

export const BPM_MIN = 40;
export const BPM_MAX = 220;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode, blocked): settings just won't persist */
  }
}

export function loadSettings(): Settings {
  const s = { ...DEFAULTS };
  try {
    const parsed = JSON.parse(read(KEY) ?? '{}') as Partial<Settings>;
    if (typeof parsed.sensitivity === 'number') s.sensitivity = clamp(Math.round(parsed.sensitivity), 1, 10);
    if (typeof parsed.showVideo === 'boolean') s.showVideo = parsed.showVideo;
    if (typeof parsed.showSkeleton === 'boolean') s.showSkeleton = parsed.showSkeleton;
    if (typeof parsed.mirror === 'boolean') s.mirror = parsed.mirror;
    if (parsed.kit === 'acoustic' || parsed.kit === 'electronic') s.kit = parsed.kit;
    if (typeof parsed.bpm === 'number') s.bpm = clamp(Math.round(parsed.bpm), BPM_MIN, BPM_MAX);
    if (parsed.bars === 1 || parsed.bars === 2 || parsed.bars === 4) s.bars = parsed.bars;
    if (typeof parsed.pocket === 'boolean') s.pocket = parsed.pocket;
    if (parsed.strike === 'sticks' || parsed.strike === 'fingers') s.strike = parsed.strike;
    // The metronome always starts off; it is a momentary tool, not a preference.
  } catch {
    /* corrupt JSON: fall back to defaults */
  }
  return s;
}

export function saveSettings(s: Settings) {
  const { metronome: _m, ...rest } = s;
  write(KEY, JSON.stringify(rest));
}

export const coachSeen = () => read(COACH_KEY) === '1';
export const markCoachSeen = () => write(COACH_KEY, '1');

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
