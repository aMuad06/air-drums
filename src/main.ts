// Entry point: start flow and the per-frame loop.
import '@fontsource-variable/inter';
import './styles/tokens.css';
import './styles/app.css';

import { AudioEngine, KITS } from './audio';
import { CameraError, cameraSupported, startCamera, type CameraErrorKind } from './camera';
import { HitDetector, thresholdFor, TIPS_ALL, TIPS_STICKS, type Hit } from './hits';
import { Looper } from './looper';
import { createPads, layoutPads, markHit } from './pads';
import { Renderer } from './render';
import { coachSeen, loadSettings, markCoachSeen, saveSettings, type Settings } from './settings';
import { Tracker, type Hand } from './tracker';
import { UI, type Notice } from './ui';

const video = document.getElementById('video') as HTMLVideoElement;
const canvas = document.getElementById('stage') as HTMLCanvasElement;

const settings: Settings = loadSettings();
const audio = new AudioEngine();
const tracker = new Tracker();
const hits = new HitDetector();
const looper = new Looper(audio);
const renderer = new Renderer(canvas);
const pads = createPads();

let mode: 'idle' | 'camera' | 'keys' = 'idle';
let hands: Hand[] = [];
let lastHandsAt = 0;
let trackingSince = 0;
let reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let starting = false;

// Performance stats for the debug readout.
const stats = { fps: 0, lastFrame: 0, pipelineMs: 0, lastHitLatency: 0 };

audio.kit = settings.kit;
audio.prefetch();
looper.bpm = settings.bpm;
looper.bars = settings.bars;
hits.threshold = thresholdFor(settings.sensitivity);

// Start fetching the hand model right away so Start feels instant.
let trackerProgress = 0;
let trackerLoading: Promise<void> | null = null;
function preloadTracker(): Promise<void> {
  if (tracker.ready) return Promise.resolve();
  if (!trackerLoading) {
    trackerLoading = tracker
      .load((p) => {
        trackerProgress = p;
        if (mode === 'camera') ui.setProgress(p);
      })
      .finally(() => {
        trackerLoading = null;
      });
  }
  return trackerLoading;
}
if (cameraSupported()) preloadTracker().catch(() => {});

// ---------- UI wiring ----------

const ui = new UI({
  start: () => void startWithCamera(),
  keyboardOnly: () => void startKeyboardOnly(),
  pad: (i) => {
    const pad = pads[i];
    if (pad) trigger({ pad, gain: 0.85, velocity: 0, x: pad.cx, y: pad.cy });
  },
  record: () => looper.toggleRecord(),
  play: () => looper.togglePlay(),
  clear: () => looper.clear(),
  metronome: () => update({ metronome: !settings.metronome }),
  pocket: () => update({ pocket: !settings.pocket }),
  nextKit: () => {
    const i = KITS.findIndex((k) => k.id === settings.kit);
    update({ kit: KITS[(i + 1) % KITS.length].id });
  },
  toggleDebug: () => ui.toggleDebug(),
  change: (patch) => update(patch),
});

function update(patch: Partial<Settings>) {
  Object.assign(settings, patch);
  if (patch.kit) audio.kit = patch.kit;
  if (patch.bpm !== undefined) looper.setBpm(patch.bpm);
  if (patch.bars !== undefined) looper.setBars(patch.bars);
  if (patch.metronome !== undefined) looper.setMetronome(patch.metronome);
  if (patch.sensitivity !== undefined) hits.threshold = thresholdFor(patch.sensitivity);
  if (patch.mirror !== undefined || patch.strike !== undefined) hits.clear(); // start tracking fresh
  if (patch.pocket !== undefined) audio.setRoom(patch.pocket ? 1.35 : 1);
  settings.bars = looper.bars; // the looper may refuse a length change
  saveSettings(settings);
  ui.syncSettings(settings);
  syncLooper();
}

looper.onChange = syncLooper;
looper.onPlayback = (padId, gain, time) => {
  const pad = pads.find((p) => p.id === padId);
  if (!pad) return;
  const at = performance.now() + (time - audio.now) * 1000;
  markHit(pad, gain, at);
  renderer.burst(pad, gain, at);
};

let lastLoopStatus = '';
function syncLooper() {
  const status = loopStatus();
  lastLoopStatus = status;
  ui.syncLooper(looper.state, looper.hasLoop, status);
}

function loopStatus(): string {
  const bars = looper.bars;
  const unit = bars === 1 ? 'bar' : 'bars';
  const layers = looper.layers.length;
  const pos = looper.loopPosition();
  if (looper.state === 'recording') {
    const bar = Math.min(bars, Math.floor(looper.recordedBeats() / 4) + 1);
    return `Rec ${bar} / ${bars}`;
  }
  if (looper.state === 'playing' && pos !== null) {
    return `Bar ${Math.floor(pos / 4) + 1} / ${bars} · ${layers} ${layers === 1 ? 'layer' : 'layers'}`;
  }
  if (looper.hasLoop) return `Stopped · ${layers} ${layers === 1 ? 'layer' : 'layers'}`;
  return `${bars} ${unit} · ${looper.bpm} BPM`;
}

ui.syncSettings(settings);
syncLooper();

matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => {
  reducedMotion = e.matches;
});

// ---------- Playing ----------

function trigger(hit: Hit) {
  // Pocket nudges hits onto the beat whenever there is a beat to follow.
  const now = audio.now;
  const { play, record } = settings.pocket ? looper.snap(now) : { play: now, record: now };
  const t = audio.play(hit.pad.id, hit.gain, play);
  const at = performance.now() + (t - audio.now) * 1000;
  markHit(hit.pad, hit.gain, at);
  renderer.burst(hit.pad, hit.gain, at, hit.x, hit.y);
  looper.record(hit.pad.id, hit.gain, record);
  if (ui.coachVisible && hit.velocity > 0) ui.hideCoach();
}

// ---------- Start flow ----------

const UNSUPPORTED =
  'Your browser can’t use the camera here. Open the site in a recent Chrome, Edge, Safari or Firefox over HTTPS, or play with the number keys.';

if (!cameraSupported() || typeof WebAssembly === 'undefined') {
  ui.showUnsupportedStart(UNSUPPORTED);
}

async function unlockAudio(): Promise<boolean> {
  try {
    await audio.unlock();
    audio.setRoom(settings.pocket ? 1.35 : 1);
    return true;
  } catch {
    ui.showNotice({
      title: 'Sounds couldn’t load',
      body: 'Check your connection and reload the page.',
      primary: { label: 'Reload', run: () => location.reload() },
    });
    return false;
  }
}

async function startWithCamera() {
  if (starting) return;
  starting = true;
  ui.setStartBusy(true);
  // Audio and camera must both start inside this click.
  const audioReady = unlockAudio();
  const camera = startCamera(video).then(
    () => null,
    (err: unknown) => (err instanceof CameraError ? err.kind : ('unknown' as CameraErrorKind)),
  );
  const [audioOk, cameraErr] = await Promise.all([audioReady, camera]);
  starting = false;
  ui.setStartBusy(false);
  if (!audioOk) return;

  if (cameraErr) {
    ui.showNotice(cameraNotice(cameraErr));
    return;
  }
  enterPlay('camera');
  ui.setCamera(true);
  void loadTracker();
}

async function startKeyboardOnly() {
  if (!(await unlockAudio())) return;
  enterPlay('keys');
  ui.setCamera(false);
  ui.setHint('Keyboard mode · number keys 1 to 0', cameraSupported() ? { label: 'Use camera', run: () => void retryCamera() } : undefined);
}

async function retryCamera() {
  ui.setHint(null);
  try {
    await startCamera(video);
  } catch (err) {
    ui.showNotice(cameraNotice(err instanceof CameraError ? err.kind : 'unknown'));
    return;
  }
  mode = 'camera';
  ui.setCamera(true);
  void loadTracker();
}

let looping = false;
function enterPlay(m: 'camera' | 'keys') {
  mode = m;
  ui.showPlay();
  onResize();
  if (!looping) requestAnimationFrame(frame);
  looping = true;
}

function cameraNotice(kind: CameraErrorKind): Notice {
  const keys = { label: 'Play with keyboard', run: () => void startKeyboardOnly() };
  const retry = { label: 'Try again', run: () => void (mode === 'keys' ? retryCamera() : startWithCamera()) };
  switch (kind) {
    case 'denied':
      return { title: 'Camera access is blocked', body: 'Allow camera access for this site in your browser’s settings, then try again.', primary: retry, secondary: keys };
    case 'not-found':
      return { title: 'No camera found', body: 'Connect a camera and try again, or play with the number keys.', primary: retry, secondary: keys };
    case 'in-use':
      return { title: 'Your camera is busy', body: 'Close other apps that are using the camera, then try again.', primary: retry, secondary: keys };
    case 'unsupported':
      return { title: 'Camera isn’t available', body: UNSUPPORTED, primary: keys };
    default:
      return { title: 'The camera didn’t start', body: 'Something went wrong starting the camera. Try again, or play with the number keys.', primary: retry, secondary: keys };
  }
}

function loadTracker(): Promise<void> {
  const ready = () => {
    ui.setProgress(null);
    if (!detecting) {
      ui.setHint(null);
      trackingSince = performance.now();
      lastHandsAt = trackingSince;
      startDetection();
      if (!coachSeen()) ui.showCoach();
    }
  };
  if (tracker.ready) {
    ready();
    return Promise.resolve();
  }
  ui.setProgress(trackerProgress);
  ui.setHint('Loading hand tracking…');
  return preloadTracker().then(ready, () => {
    ui.setProgress(null);
    ui.setHint(null);
    ui.showNotice({
      title: 'Hand tracking couldn’t load',
      body: 'Check your connection and try again. The number keys still work.',
      primary: { label: 'Try again', run: () => void loadTracker() },
      secondary: { label: 'Play with keyboard', run: () => ui.setHint('Keyboard mode · number keys 1 to 0') },
    });
  });
}

ui.onCoachDismiss = markCoachSeen;

// ---------- Detection (runs once per camera frame) ----------

let detecting = false;
let lastVideoTime = -1;
const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

function startDetection() {
  if (detecting) return;
  detecting = true;
  if (hasRVFC) video.requestVideoFrameCallback(onVideoFrame);
}

function onVideoFrame(now: number, meta: VideoFrameCallbackMetadata) {
  processFrame(now, meta.captureTime);
  video.requestVideoFrameCallback(onVideoFrame);
}

/** Maps normalized video coordinates to screen pixels, matching object-fit: cover. */
function toScreen(nx: number, ny: number): [number, number] {
  const W = renderer.width;
  const H = renderer.height;
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.max(W / vw, H / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  let x = (W - dw) / 2 + nx * dw;
  if (settings.mirror) x = W - x;
  return [x, (H - dh) / 2 + ny * dh];
}

function processFrame(now: number, captureTime?: number) {
  if (mode !== 'camera' || !tracker.ready) return;
  hands = tracker.detect(video, now);
  const t = performance.now();
  const frameHits = hits.update(hands, t, toScreen, renderer.height, pads, {
    pocket: settings.pocket,
    tips: settings.strike === 'sticks' ? TIPS_STICKS : TIPS_ALL,
  });
  for (const hit of frameHits) trigger(hit);

  // Stats: detection rate and capture-to-schedule time.
  if (stats.lastFrame) stats.fps += (1000 / Math.max(1, t - stats.lastFrame) - stats.fps) * 0.1;
  stats.lastFrame = t;
  if (captureTime && captureTime > 0 && captureTime <= t) {
    stats.pipelineMs += (t - captureTime - stats.pipelineMs) * 0.1;
  } else {
    stats.pipelineMs += (t - now + tracker.inferenceMs - stats.pipelineMs) * 0.1;
  }
  if (frameHits.length) stats.lastHitLatency = stats.pipelineMs + audio.outputLatencyMs;
  if (hands.length) lastHandsAt = t;
}

// ---------- Render loop ----------

let lastDebug = 0;
function frame(now: number) {
  // Fallback for browsers without requestVideoFrameCallback.
  if (!hasRVFC && detecting && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    processFrame(now);
  }

  const visibleHands = mode === 'camera' ? hands : [];
  renderer.draw({
    now: performance.now(),
    pads,
    hands: visibleHands,
    tips: mode === 'camera' ? hits.tips : [],
    toScreen,
    showSkeleton: settings.showSkeleton,
    reducedMotion,
  });

  // Quiet hint when tracking is running but no hands are in view.
  if (mode === 'camera' && tracker.ready && detecting) {
    const missing = now - lastHandsAt > 1500 && now - trackingSince > 1500;
    if (missing && !ui.coachVisible) ui.setHint('No hands detected. Make sure both hands are in view.');
    else if (!missing) ui.setHint(null);
  }

  if (looper.state === 'recording' || looper.state === 'playing') {
    const status = loopStatus();
    if (status !== lastLoopStatus) syncLooper();
  }

  if (ui.debugVisible && now - lastDebug > 250) {
    lastDebug = now;
    const lines = [
      `${stats.fps.toFixed(0).padStart(3)} fps   tracking (${tracker.delegate})`,
      `${tracker.inferenceMs.toFixed(1).padStart(5)} ms  inference`,
      `${stats.pipelineMs.toFixed(1).padStart(5)} ms  capture → schedule`,
      `${audio.outputLatencyMs.toFixed(1).padStart(5)} ms  audio output`,
      `${(stats.pipelineMs + audio.outputLatencyMs).toFixed(1).padStart(5)} ms  total (est.)`,
    ];
    ui.setDebug(mode === 'camera' ? lines.join('\n') : lines.slice(3, 4).join('\n'));
  }
  requestAnimationFrame(frame);
}

// ---------- Layout ----------

function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.resize(w, h);
  layoutPads(pads, w, h);
}
window.addEventListener('resize', onResize);
onResize();
