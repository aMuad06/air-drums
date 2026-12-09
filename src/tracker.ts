// MediaPipe HandLandmarker setup and per-frame landmark extraction.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

export const FINGERTIPS = [4, 8, 12, 16, 20] as const;
export const HAND_CONNECTIONS = HandLandmarker.HAND_CONNECTIONS;

export interface Hand {
  /** Stable-ish id: handedness label, disambiguated if both hands share it. */
  id: string;
  /** 21 landmarks, normalized to the video frame (0..1, unmirrored). */
  points: { x: number; y: number }[];
}

const BASE = import.meta.env.BASE_URL;

/** Downloads the model with byte-level progress so the UI can show a real bar. */
async function fetchModel(onProgress: (p: number) => void): Promise<Uint8Array> {
  const res = await fetch(`${BASE}models/hand_landmarker.task`);
  if (!res.ok || !res.body) throw new Error(`Model request failed: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 7_800_000;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress(Math.min(received / total, 1));
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export class Tracker {
  private landmarker: HandLandmarker | null = null;
  private lastTs = -1;
  /** Inference time of the most recent frame, in ms. */
  inferenceMs = 0;
  delegate: 'GPU' | 'CPU' = 'GPU';

  async load(onProgress: (p: number) => void): Promise<void> {
    // Weight the bar: WASM runtime ~20%, model download ~70%, init ~10%.
    onProgress(0.02);
    const [fileset, model] = await Promise.all([
      FilesetResolver.forVisionTasks(`${BASE}mediapipe`).then((f) => {
        onProgress(0.2);
        return f;
      }),
      fetchModel((p) => onProgress(0.2 + p * 0.7)),
    ]);
    const create = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      this.landmarker = await create('GPU');
    } catch {
      this.delegate = 'CPU';
      this.landmarker = await create('CPU');
    }
    onProgress(1);
  }

  get ready() {
    return this.landmarker !== null;
  }

  /** Runs detection on the current video frame. `ts` must increase monotonically (ms). */
  detect(video: HTMLVideoElement, ts: number): Hand[] {
    if (!this.landmarker || video.readyState < 2) return [];
    if (ts <= this.lastTs) ts = this.lastTs + 0.01;
    this.lastTs = ts;
    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(video, ts);
    this.inferenceMs = performance.now() - t0;

    const hands: Hand[] = [];
    const seen = new Set<string>();
    result.landmarks.forEach((lm, i) => {
      let id = result.handedness[i]?.[0]?.categoryName ?? `Hand${i}`;
      if (seen.has(id)) id = `${id}${i}`;
      seen.add(id);
      hands.push({ id, points: lm.map((p) => ({ x: p.x, y: p.y })) });
    });
    return hands;
  }
}
