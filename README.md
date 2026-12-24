# tok

A rally and score counter for volleyball, beach rackets, table tennis and more — count every hit by hand or with earbuds, let sound, motion and camera try it for you (experimental), and film your sessions. No account, no server.

[![Demo: the phone counts the hits of a table tennis rally, a record falls, then a match score is kept](docs/demo.webp)](https://tok.maxgfr.fr/)

**Live:** https://tok.maxgfr.fr/ — install it from the browser menu ("Add to Home Screen") and it works offline.

## What it does

- **Manual (the default)**: tap anywhere for each hit, or click with Bluetooth earbuds or a remote (play = +1, next = end rally, previous = undo). A click and a chime confirm every hit and every rally end. A rally ends after its sport's usual pause (1.5 s for table tennis, 2.5 s for beach rackets, 4 s for volleyball…) or when you end it; Settings changes that per sport, down to No limit (the default for Custom).
- **Rally mode** counts touches in a row (beach rackets, table tennis, volleyball passing, keep-ups, jump rope…). It celebrates today's best, your record and your goal.
- **Match mode** keeps the score with each sport's rules:
  - rally-point scoring for volleyball, beach volley, badminton, table tennis, pickleball and roundnet;
  - tennis and padel with games, sets and tie-breaks.

  One tap on a half of the screen gives the point. When the teams change ends, **Swap sides** turns the board so that each half stays in front of its team. Points per set, sets to win, win by two (or games per set and golden point for tennis and padel) start at the official rules and can be changed per sport in Settings.

- **Auto (experimental)** hears every "tok" through the microphone, with a spectral-flux onset detector in an AudioWorklet. It can also feel impacts through the accelerometer, and on camera it follows the ball with MediaPipe's EfficientDet-Lite0 in a worker. The sensors are fused, so one hit counts once; taps still add what they miss, and you end each rally. Switch between Manual and Auto at any time during a session. Pick the microphone in Settings.
- **Mic settings, during play**: tap the mic chip to see what the detector hears, set the sensitivity, turn the voice filter on or off (your own voice is not a hit), or go back to the default. It is kept per sport. **Restart** puts the rally in progress back at 0, and one tap takes it back until the next rally opens.
- **Recording** films the session with the score burned in, as an MP4 with exact timing (WebCodecs, MediaRecorder where it is missing). Recordings are saved on the device as they are made, so closing the tab while filming loses a few seconds at most; they are chaptered and captioned by rally, with a jump to the best rally. You can share or save them, or cut any rally into its own clip.
- **Corrections**: in a session's detail, fix any rally's count or delete it; records, averages and replay chapters follow. A session can also be ended without saving it, with an Undo on the setup screen.
- **Per-sport settings**: goal, automatic rally end, rallies per session (the session ends on its own after that many) and match rules, with one Reset to the sport's defaults.
- **Nothing is lost** when the tab is closed or reloaded during a session: the next time tok opens, it offers to keep playing where you were, to end the session as it stands or to delete it.
- **History** shows your record, daily best and average on one fixed scale, and every rally of every session.
- **Coach** (optional) calls the count or the score out loud, using on-device voices only. Earbuds or a Bluetooth remote can act as a clicker (experimental).
- **Backup**: export every session and setting to a file, import it on another phone. An import says what it replaced and can be undone until tok is closed.

## Privacy, enforced

Everything runs in the browser, and audio and video never leave the device. This is backed by three mechanisms, not just stated here:

- a Content-Security-Policy with `connect-src 'self'` is injected at build time;
- `scripts/check-no-network.mjs` fails the build if anything in `dist/` can reach another origin;
- an end-to-end test asserts that no request leaves the origin while camera tracking runs.

MediaPipe Tasks sends usage metrics to Google by default. The build turns that logger into a no-op, and it stops with an error if a library upgrade changes the code being patched. A page's `<meta>` CSP does not reach a dedicated worker, so the worker that runs MediaPipe also locks its own `fetch`, `XMLHttpRequest` and beacons to tok's origin. Its wasm runtime and model are self-hosted under `models/` and only downloaded when the camera is turned on. Speech recognition is deliberately not used, because browsers send the audio to a cloud service.

## Known limits

- iOS stops the microphone and camera when the screen locks. tok keeps the screen on (Wake Lock), and pocket mode blacks it out to save battery.
- Small fast balls (matkot, table tennis) are hard to see at 30 fps, so sound is what counts for those; vision helps most for volleyball and keep-ups.
- Who won a point is not detected: one tap, or the earbud clicker, gives it.
- The reference recordings in `fixtures/` are synthetic. Thresholds were tuned on them, not on real courts, so tune the sensitivity from the mic chip for your place.

## Develop

```sh
pnpm install
pnpm dev
pnpm verify     # typecheck, lint, format, unit tests, build, privacy gate
pnpm e2e        # Chromium with a fake mic/camera fed from fixtures/*.wav
pnpm fixtures   # regenerate the synthetic recordings
```

## License

MIT
