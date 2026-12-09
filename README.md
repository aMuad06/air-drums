# Air Drums

A full drum kit you play in the air. Your webcam tracks your fingertips. Strike down on a drum or cymbal to play it, and strike faster to play louder.

**Live:** https://amuad06.github.io/air-drums/

![Air Drums: a ten-piece kit spread across the screen, with the crash, snare and kick mid-hit](docs/screenshot.png)

Video is processed on your device with MediaPipe and is never uploaded.

## Playing

1. Open the site in a recent Chrome, Edge, Safari or Firefox and press **Start**. Allow camera access when asked.
2. Sit back so your hands and upper body are in view. Point your index fingers like drumsticks and strike down onto any piece.
3. No camera? Choose **Play with keyboard** and use the number keys.

The kit is spread across the whole screen like a real right-handed kit seen in a mirror. Crash, open hat and hi-hat are on the left. Two toms are across the top. Snare and kick are low in the middle. Floor tom, ride and splash are on the right. On a portrait screen the kit rearranges to fit.

| Key | Action |
| --- | --- |
| 1 to 9, 0 | Kick, snare, hi-hat, open hat, high tom, mid tom, floor tom, crash, ride, splash |
| P | Pocket on or off |
| R | Record. While a loop is playing, R records an overdub layer. While recording, R finishes the take early. |
| Space | Play or stop the loop |
| M | Metronome |
| K | Switch kit (acoustic or electronic) |
| S | Settings (tempo, loop length, sensitivity, video options) |
| D | Performance readout (FPS, inference time, estimated latency) |

**Pocket** is on by default. It makes your playing sound tighter than it is:
- With the metronome or a loop running, hits land on the nearest 16th note. An early hit waits for the beat, up to 55 ms. A late hit plays at once but is recorded on the beat.
- Each drum's hit area grows by 38%, so near misses count.
- Strikes need less speed to register.
- Dynamics are evened out so every hit sounds confident.
- Near-simultaneous double hits merge into one.
- The room reverb gets a little bigger.

Turn Pocket off (P) for raw, unassisted playing.

**Looper.** Set the length (1, 2 or 4 bars) and tempo (100 BPM by default) in Settings, then press R. Recording stops on its own after one cycle and the loop starts playing. Press R again to stack another layer on top. Loops are stored in beats, so changing the tempo while a loop plays keeps it in time.

## Development

```sh
npm install
npm run dev       # http://localhost:5173/air-drums/
npm run build     # type-check and build into dist/
npm run samples   # regenerate the electronic kit
node scripts/build-acoustic.mjs   # rebuild the acoustic kit (macOS, needs gh)
```

The camera only works on `localhost` or over HTTPS.

Pushing to `main` deploys to GitHub Pages through `.github/workflows/deploy.yml`. In the repo settings, set **Pages → Source** to **GitHub Actions**.

## How hit detection works

The code is in `src/hits.ts`, and every tuning value is in the `TUNING` and `POCKET` objects at the top of that file.

1. **Tracking.** MediaPipe HandLandmarker runs in VIDEO mode on the GPU delegate and tracks up to two hands. It falls back to the CPU if the GPU isn't available. The model starts downloading as soon as the page opens. Detection runs once per camera frame using `requestVideoFrameCallback`.
2. **Strike points.** By default only the index fingertips play (landmark 8), like a pair of sticks. This avoids stray hits from the other fingers. Settings → Play with → All fingers uses all five fingertips (landmarks 4, 8, 12, 16 and 20).
3. **Two signals per fingertip.** Velocity comes from the *raw* landmark positions over the last ~22 ms, so smoothing never blunts a strike. Aim and drawing use positions smoothed by a One Euro filter, which removes jitter when still but lets fast moves through.
4. **Strike speed.** Speed is measured in screen heights per second. Mostly-downward diagonal strikes count at full speed, while sideways sweeps only count their vertical part. The peak speed of the last 70 ms is held, so a strike that slows as it reaches a drum still lands at full force.
5. **Trigger.** Each frame tests the whole path the fingertip travelled, so a fast strike can't skip over a drum between frames. A hit fires when that path touches a drum, the held peak speed is above the threshold, and the finger is *armed*. A finger arms once it slows to under 40% of the threshold, for example when it pauses or lifts. Firing disarms it, so one strike makes exactly one sound.
6. **Debounce.** Each fingertip-and-drum pair has a 110 ms debounce. Hits on the same drum within 40 ms merge (70 ms with Pocket). Jumps faster than 16 heights/s are ignored as tracking glitches.
7. **Velocity to sound.** Speed above the threshold maps through a power curve to a gain between 0.2 and 1. The gain then crossfades two recorded velocity layers, so soft hits sound soft, not just quieter. Each hit gets a few cents of random detune and ±3% level variation so repeats don't sound robotic.
8. **Playback.** Hits start an `AudioBufferSourceNode` immediately on a shared low-latency `AudioContext`. The signal runs through a per-drum stereo pan, a reverb send and a gentle bus compressor. A closed hi-hat chokes a ringing open hi-hat. The looper, metronome and Pocket's beat snapping all schedule against the audio clock.

## Samples

- **Acoustic kit:** built from [Virtuosity Drums](https://github.com/sfzinstruments/virtuosity_drums) by sfzinstruments, which is CC0 1.0. `scripts/build-acoustic.mjs` downloads the close, mid, overhead and room microphones for each piece, mixes them, and writes a soft and a hard velocity layer. The floor tom and splash are pitch-shifted from the low tom and the crash.
- **Electronic kit:** synthesized from scratch by `scripts/gen-samples.mjs` (sine sweeps, filtered noise and the classic six-square-wave metal source), released as CC0.
- **Hand-tracking model:** `public/models/hand_landmarker.task` is Google's MediaPipe Hand Landmarker, licensed under Apache 2.0.

## Stack

Vite, vanilla TypeScript, MediaPipe Tasks Vision, Web Audio API, Canvas 2D, Lucide icons and Inter.
