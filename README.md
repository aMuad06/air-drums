# Air Drums

A finger drum kit you play in the air. Your webcam tracks your fingertips. Strike down on a pad to play it, and strike faster to play louder.

**Live:** https://amuad06.github.io/air-drums/

![Air Drums: six pads along the bottom of the screen, the snare mid-hit](docs/screenshot.png)

Video is processed on your device with MediaPipe and is never uploaded.

## Playing

1. Open the site in a recent Chrome, Edge, Safari or Firefox and press **Start**. Allow camera access when asked.
2. Sit back so both hands are in view, raise your hands above the pads, and tap down onto a pad with any fingertip.
3. No camera? Choose **Play with keyboard** and use keys 1 to 6.

| Key | Action |
| --- | --- |
| 1 to 6 | Kick, snare, closed hat, open hat, tom, crash |
| R | Record. While a loop is playing, R records an overdub layer. While recording, R finishes the take early. |
| Space | Play or stop the loop |
| M | Metronome |
| K | Switch kit (acoustic or electronic) |
| S | Settings |
| D | Performance readout (FPS, inference time, estimated latency) |

**Looper.** Choose a length of 1, 2 or 4 bars and a tempo (100 BPM by default), then press R. Recording stops on its own after one cycle and the loop starts playing. Press R again to stack another layer on top. Loops are stored in beats, so changing the tempo while a loop plays keeps it in time. To change the loop length, clear the loop first.

## Development

```sh
npm install
npm run dev       # http://localhost:5173/air-drums/
npm run build     # type-check and build into dist/
npm run samples   # regenerate public/samples
```

The camera only works on `localhost` or over HTTPS.

Pushing to `main` deploys to GitHub Pages through `.github/workflows/deploy.yml`. In the repo settings, set **Pages → Source** to **GitHub Actions**.

## How hit detection works

The code is in `src/hits.ts`, and every tuning value is in the `TUNING` object at the top of that file.

1. **Tracking.** MediaPipe HandLandmarker runs in VIDEO mode on the GPU delegate and tracks up to two hands. It falls back to the CPU if the GPU isn't available. Detection runs once per camera frame using `requestVideoFrameCallback`, not once per display frame.
2. **Smoothing.** Each fingertip (landmarks 4, 8, 12, 16 and 20) runs through a One Euro filter. It smooths heavily when the finger is still, which removes jitter, and barely at all when it moves fast, which avoids lag during a strike.
3. **Velocity.** Each fingertip keeps a short history of its screen positions. Vertical velocity is measured over at least 28 ms, in screen heights per second, so it doesn't depend on resolution.
4. **Trigger.** A hit fires when a fingertip is inside a pad, moving down faster than the threshold, and *armed*. A finger is armed once its downward speed drops below 35% of the threshold, for example when it pauses or lifts. Firing disarms it, so one strike can only make one sound, and you can strike the same pad again without leaving it.
5. **Debounce.** Each fingertip-and-pad pair has a 120 ms debounce. Hits on the same pad within 40 ms of each other are merged, so slapping with a whole hand plays one hit instead of a flam. Jumps faster than 14 heights/s are treated as tracking glitches and ignored.
6. **Velocity to volume.** Speed above the threshold is normalized, shaped by a power curve (exponent 0.6), and clamped to a gain between 0.18 and 1.
7. **Sound.** Each hit starts an `AudioBufferSourceNode` right away at `audioContext.currentTime` on a shared, low-latency `AudioContext`. All samples are decoded ahead of time. A closed hi-hat chokes a ringing open hi-hat. The looper and metronome are scheduled ahead of time on the audio clock.

## Samples

All twelve samples in `public/samples` (two kits of six) are synthesized by `scripts/gen-samples.mjs`. They use sine sweeps, filtered noise and the classic six-square-wave metal source. No third-party recordings are used, and the samples are released under CC0 like the rest of this repo's assets.

The hand-tracking model (`public/models/hand_landmarker.task`) is Google's MediaPipe Hand Landmarker, licensed under Apache 2.0.

## Stack

Vite, vanilla TypeScript, MediaPipe Tasks Vision, Web Audio API, Canvas 2D, Lucide icons and Inter.
