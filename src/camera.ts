// Webcam setup and error classification.

export type CameraErrorKind = 'denied' | 'not-found' | 'in-use' | 'unsupported' | 'unknown';

export class CameraError extends Error {
  constructor(public kind: CameraErrorKind, message?: string) {
    super(message ?? kind);
  }
}

export function cameraSupported(): boolean {
  return !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia);
}

/** Requests the camera and plays it in `video`. Must run from a user gesture. */
export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  if (!cameraSupported()) throw new CameraError('unsupported');

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: 1280 },
        height: { ideal: 720 },
        // Higher frame rates directly reduce motion-to-sound latency.
        frameRate: { ideal: 60 },
      },
    });
  } catch (err) {
    throw classify(err);
  }

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await new Promise<void>((resolve) => {
    if (video.readyState >= 2) return resolve();
    video.addEventListener('loadeddata', () => resolve(), { once: true });
  });
  await video.play();
  return stream;
}

function classify(err: unknown): CameraError {
  const name = err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new CameraError('denied');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new CameraError('not-found');
    case 'NotReadableError':
    case 'AbortError':
      return new CameraError('in-use');
    case 'TypeError':
      return new CameraError('unsupported');
    default:
      return new CameraError('unknown', String(err));
  }
}
