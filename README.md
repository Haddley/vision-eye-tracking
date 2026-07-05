# Vision Eye Tracking

A WebXR eye-movement trainer: the patient follows a floating red bead — the same 22mm drilled
bead as the [Vision Home](https://github.com/haddley/vision-home) Brock string, without the
string — through fixation, smooth-pursuit, and saccade exercises while the app measures gaze
quality (fixation stability, % time on target, saccade re-acquisition latency).

Sibling project to **Vision Home** (the confirm-only WebXR Brock-string app) and to the native
Quest Pro **Vision** app. Vision Home exists *because* WebXR exposes no eye tracking; this
project attacks that gap directly.

## The eye-tracking extension

No shipping headset browser exposes eye gaze to WebXR — not the Meta Quest Browser on the
Quest Pro (whose OpenXR runtime has the data, via `XR_EXT_eye_gaze_interaction`), and not
Safari on Apple Vision Pro (which reveals gaze only at the moment of pinch, as the
`transient-pointer` input). The full story — standards history, privacy arguments, every prior
attempt, the Quest Pro SDK surface, and the design rationale for what's in this repo — is in
**[RESEARCH.md](RESEARCH.md)**.

This repo therefore contains, in `webxr-eye-tracking.js`:

- **A proposed API shape** — an `'eye-tracking'` session feature descriptor plus
  `XRFrame.getEyeGazes(baseSpace)`, modeled on OpenXR `XR_EXT_eye_gaze_interaction` (the
  extension Quest Pro actually implements) expressed in the idiom of the WebXR Hand Input
  module, with the privacy posture both vendors have signalled would be required.
- **A shim that implements it today**, with pluggable providers:
  - `simulated` — head-forward gaze plus a fixational-jitter model. Runs everywhere now;
    develops and demos the app. Never clinically meaningful, and marked as such in every record.
  - `bridge` — live gaze over WebSocket from a native process reading
    `XR_EXT_eye_gaze_interaction` (wire protocol in RESEARCH.md). **Not possible on standalone
    Quest**: Horizon OS hands eye data only to the foreground OpenXR app, so a companion app
    and the browser can't run at once (verified — see RESEARCH.md §Prior attempts). Real
    topologies are PC-side (desktop browser + local gaze server; or Quest Pro → ALVR/Virtual
    Desktop → OSC → WebSocket). The provider exists so those rigs — and any future runtime
    that lifts the restriction — plug straight in.

An app written against the shim needs zero changes if a browser ever ships the real thing.

## Running

Static site, no build step, no dependencies:

```sh
python3 -m http.server 8000
# on a headset over USB: adb reverse tcp:8000 tcp:8000, then open http://localhost:8000
```

`node --check main.js && node --check webxr-eye-tracking.js` is the quick syntax gate.

## Privacy invariant (inherited from Vision Home)

Settings and session records live in `localStorage` only; the JSON download is the only way data
leaves the browser. Gaze data is the most sensitive biometric this family of apps will ever
touch — see RESEARCH.md's privacy section for why every browser vendor currently refuses to
expose it. Never add network calls carrying patient data. (The bridge provider's WebSocket is
device-local by design; treat any non-localhost bridge URL as a red flag.)

## House rules carried over from Vision Home

- The patient's only control is the WebXR `select` event (trigger / pinch).
- Never use `speechSynthesis` (broken on Quest Browser). This app uses an in-VR text panel
  instead of voice — acceptable here because, unlike vergence exercises, these tasks don't
  require fused binocular focus while instructions are shown.
- A timeout is a finding, never an error.
- Ground-truth indicators for invisible code paths (here: the gaze cursor and the bead's
  on-target glow) stay in the app; perception bugs are undebuggable without them.
