# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

**Vision Eye Tracking** — a WebXR floating-bead gaze trainer and a proposed **eye-tracking
extension for WebXR**, sibling to `~/code/vision-home` (the confirm-only Brock-string app) and
to the native Quest Pro "Vision" app (`~/code/Hello World`). Vision Home exists because WebXR
exposes no gaze; this repo is the attack on that gap. **RESEARCH.md is the project's
foundation** — eight sourced research tracks plus the extension design and the capability
ladder. Read its synthesis (§1–8) before changing the extension or claiming anything about
platform capabilities; the appendices carry the citations.

## Architecture

Static site, no build step, no dependencies (same as Vision Home):

- `index.html` — landing page; settings in `localStorage` (`visionEyeTrackingSettings`).
- `webxr-eye-tracking.js` — the extension shim: `'eye-tracking'` feature descriptor +
  `XRFrame.getEyeGazes(baseSpace)`, with `simulated` and `bridge` providers. The API shape is
  the deliverable; providers are stand-ins until a browser ships the real thing.
- `main.js` — the app: fixation / smooth-pursuit / saccade exercises against the Vision Home
  bead (geometry copied verbatim from that repo's `makeBeadGeometry`).
- `lib/three.module.js` — vendored three.js r160, copied from vision-home.

## Hard rules

- **Provider honesty is a clinical invariant.** Simulated gaze is head-forward, never eye data.
  Every record carries `gazeProvider`; every `getEyeGazes()` result carries `provider`. Never
  let simulated data pass as clinical, and never "improve" the simulator by feeding it the
  target position — that fabricates results.
- **Platform facts are researched, not assumed.** No browser exposes continuous gaze to WebXR
  content (verified negative, RESEARCH.md F1). On standalone Quest a companion app cannot run
  behind the browser (F7) — the bridge provider is PC-topology only. Don't reintroduce claims
  the research already killed; if a platform fact matters, check RESEARCH.md first and update
  it (with sources) when the world changes.
- **The bridge wire protocol** (RESEARCH.md §5) is view-space by construction — gaze poses
  relative to OpenXR VIEW space, which coincides with WebXR viewer space. Don't add calibration
  steps; if alignment seems needed, the server is publishing the wrong space. Stale samples
  (>200 ms) must stay discarded; localhost-only in spirit (patient biometrics).
- **Vision Home's house rules carry over**: the patient's only control is the WebXR `select`
  event; never `speechSynthesis` (broken on Quest Browser — this app uses the in-VR text HUD
  instead of audio); timeouts are findings, never errors; settings/records live in
  `localStorage` only and the JSON download is the sole way data leaves; keep the live
  ground-truth indicators (gaze cursor, bead on-target glow).
- **Metrics respect the hardware** (F6): Quest Pro gaze is ~1.1–1.7° accurate at ≤90 Hz. The
  3° on-target cone and fixation/pursuit/latency metrics are sized to that; don't add metrics
  that need lab-grade trackers (microsaccades, saccade dynamics), and don't measure vergence
  from the per-eye social stream (it *forces* convergence — F5).

## Workflow

- `node --check main.js && node --check webxr-eye-tracking.js` before pushing.
- Local headset testing: `python3 -m http.server` in this directory, `adb reverse tcp:8000
  tcp:8000`, open `http://localhost:8000` in the Quest browser. No remote console — prefer
  changes whose success is visible in-headset or in the session record.
- Headless render check (same recipe as vision-home):
  `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new
  --use-angle=swiftshader --enable-unsafe-swiftshader --window-size=1200,900
  --virtual-time-budget=4000 --screenshot=out.png "http://localhost:8000/"`.
- Records mirror the Vision Home / native-app `SessionRecord` family; keep the shapes
  compatible — the professional reads all three.
- The capability ladder (RESEARCH.md §4) orders the roadmap: simulated → PCVR bridge →
  patched Wolvic → standardized module, with the native port + release-channel distribution
  as the worst case (§7, Appendix H).
