# RESEARCH.md — An Eye-Tracking Extension for WebXR (Meta Quest Pro profile)

Research and design notes for **vision-eye-tracking**, the sibling project to
[Vision Home](https://github.com/haddley/vision-home). Compiled 2026-07-05 from eight
parallel research tracks (full notes preserved as Appendices A–H; every claim there carries a
source URL, and unverifiable claims are marked UNVERIFIED).

**The question.** Vision Home exists because WebXR exposes no eye tracking — its README says so
in its first paragraph. This project attacks that gap: can a web page running in a headset
browser get the patient's eye gaze, and if so, how? What would a *Meta Quest Pro specific
eye-tracking extension for WebXR* look like, and what is the honest path to running it?

**The one-paragraph answer.** The Quest Pro's eye tracking is fully plumbed one layer below the
browser — OpenXR ships it, the permission system gates it, apps use it — and no browser bridges
it to web content, anywhere, by *policy*, not plumbing. The W3C proposal has been stalled since
2022 on privacy grounds that are well-founded (gaze is simultaneously a biometric identifier, an
attention/health-inference channel, and leakable through side channels). The only shipped
gaze-derived WebXR input is Apple's `transient-pointer`: one cyclopean ray per pinch. So this
repo does the four things that are actually available: (1) specifies the extension the way the
standards bodies would (a translation of OpenXR `XR_EXT_eye_gaze_interaction` into WebXR idiom,
copying the Hand Input module's privacy machinery); (2) implements it as a JS shim with
pluggable providers so the app runs today; (3) documents the two real-hardware routes (a PCVR
bridge that works now, and a patched open-source browser); and (4) documents the worst-case
fallback — a native OpenXR port and how it would be distributed to patients.

---

## Table of contents

1. [Framing: OpenXR and WebXR are complementary layers](#1-framing)
2. [What the research established](#2-findings) — ten load-bearing findings
3. [The proposed extension](#3-the-proposed-extension) — feature descriptor, API, privacy
4. [The capability ladder](#4-capability-ladder) — from simulated gaze to a standardized module
5. [The companion bridge protocol](#5-bridge-protocol)
6. [The app in this repo](#6-the-app)
7. [Worst case: native OpenXR port and distribution](#7-native-port)
8. [Open questions](#8-open-questions)
- Appendix A — WebVR→WebXR standards history & eye-tracking proposals
- Appendix B — Meta Quest Pro native SDK & Quest Browser
- Appendix C — Prior attempts, polyfill mechanics, bridging architectures
- Appendix D — Cabanier's WebXR Expression Tracking draft
- Appendix E — Apple Vision Pro
- Appendix F — OpenXR as a standard; eye extensions across vendors
- Appendix G — Tobii & the Quest-Pro-as-research-instrument scene
- Appendix H — Distributing a native Quest eye-tracking app

---

<a name="1-framing"></a>
## 1. Framing: OpenXR and WebXR are complementary layers

OpenXR (Khronos) is the low-level native API between an app and the headset runtime; WebXR (W3C
Immersive Web WG) is the high-level browser API. They do not compete — **WebXR browsers are
OpenXR clients**: desktop Chrome's WebXR has run on the system OpenXR runtime by default since
Chrome 81 (2020), the Meta Quest Browser is Chromium on the Horizon OS OpenXR runtime, and
Wolvic uses one OpenXR backend across every device it supports (Appendix F §6–7).

The two standards even evolve the same way. OpenXR grows by *extensions* — vendor-prefixed
(`XR_FB_*`, `XR_META_*`), then multi-vendor (`XR_EXT_*`), then ratified/core — opted into at
`xrCreateInstance` via `enabledExtensionNames`. WebXR grows by *feature modules* — incubated in
the Community Group, promoted to the Working Group — opted into at `requestSession` via
`requiredFeatures`/`optionalFeatures`. The one deliberate asymmetry: WebXR has no equivalent of
`xrEnumerateInstanceExtensionProperties`, for anti-fingerprinting reasons. You cannot enumerate
features; you can only ask and be refused. Any eye-tracking design must be ask-don't-enumerate
(ours is).

Where the layers differ is exactly the row that motivates this project. WebXR on Quest already
has hand tracking (25 joints/hand), passthrough AR, anchors, planes, meshes, depth, hit-testing,
90/120 Hz, and Layers — hardware access is *not* generally limited. **Eye tracking is the
deliberate exception**: the runtime beneath the browser ships three eye-related OpenXR
extensions, and the browser bridges none of them. And WebXR's distribution advantage — a patient
clicks a URL instead of sideloading an APK — is precisely why a home-therapy app wants to live
on the web side of that boundary (§7 shows what distribution costs when it can't).

<a name="2-findings"></a>
## 2. What the research established

Ten load-bearing findings, each traceable to an appendix:

**F1 — No browser exposes continuous eye gaze to web content. Verified negative, all platforms.**
Not Quest Browser (no flag, no release note, through Browser 146), not Wolvic, not Safari on
Vision Pro, not desktop Chrome (zero hits for `XR_EXT_eye_gaze_interaction` in the Chromium
tree; no chromestatus entry; no crbug). No GitHub repo even polyfills a credible API shape.
(Appendices B §4, C §2.4–2.6.)

**F2 — The standards discussion has been stuck since 2018, and the sticking point is privacy,
not feasibility.** `immersive-web/proposals#25` (2018, Magic Leap era) framed the question;
`#79` (Nov 2022, Quest Pro era) proposed exactly what we build here — `XR_EXT_eye_gaze_interaction`
behind a hand-tracking-style permission — and remains open with no feature repo. At the March
2024 F2F, Apple: gaze is "not currently exposed on AVP even to native apps… very privacy
invasive"; Google's position is UA-only consumption; Mozilla historically opposed. The WG's
live direction is gaze-*derived* primitives instead: `transient-pointer` (shipped),
Interactive Regions (`#86`), readback-proof dynamic foveation (`webxr#1420`). (Appendix A §3.)

**F3 — The privacy objections are substantive.** Kröger et al. 2019: gaze streams support
inference of identity, age, gender, personality, drug use, emotional state, health conditions,
and sexual preference; later work shows above-chance re-identification from gaze alone. Gaze
also leaks through outputs: GAZEploit (CVE-2024-40865) reconstructed Vision Pro users' typed
passwords from their *avatar's* rendered eyes, and EyeSpy partially reconstructs gaze from
foveated rendering artifacts. Coarse gaze is still attention data — unlike hand joints, it
cannot be rounded into safety. Any honest proposal concedes this and gates hard. (Appendices A
§5, E §3.)

**F4 — OpenXR already standardized the thing we want, as a three-tier privacy ladder.**
`XR_META_foveation_eye_tracked`: gaze consumed by the compositor, never exposed.
`XR_EXT_eye_gaze_interaction`: one combined (cyclopean) gaze pose as an *interaction profile*
(`/user/eyes_ext/input/gaze_ext/pose`), quality signalled by a tracked-bit, sample time via a
chained struct — the cross-vendor consensus signal (Meta, Varjo, PICO, Magic Leap, Monado,
VDXR, Android XR all ship it). `XR_FB_eye_tracking_social`: per-eye poses for avatars. Google's
new Android XR API reproduces the same two-tier split independently — interaction profile for
aiming, vendor data API for the rest. This ladder is the design our WebXR extension mirrors.
(Appendix F §4–5.)

**F5 — On Quest Pro, the per-eye "social" stream is clinically dishonest; the combined EXT ray
is the real signal.** Meta's own docs: the social per-eye gaze is temporally smoothed and
"necessarily converges in front of the user", and its per-eye confidence is **hard-coded to
0.5**. A vergence-therapy app must not measure vergence with a stream that *forces* convergence.
`XR_EXT_eye_gaze_interaction` (on-device since Horizon OS v71 beta — notably shipped *after*
the Quest Pro's discontinuation) is the interaction-grade signal and the right substrate.
(Appendix B §2, §5.3.)

**F6 — Quest Pro gaze quality is therapy-adequate, not lab-grade.** Benchmarks: ~1.1–1.7°
median accuracy, 0.66–1.1° precision, ≤90 Hz (per rendered frame), degrading with headset
slippage and in the periphery. Good enough for fixation stability, pursuit %-on-target, and
saccade re-acquisition latency at our 3° cone; not good enough for microsaccades or saccade
dynamics (those need 250–1000 Hz lab trackers). Tobii's product tiering — free interaction SDK
(combined ray + convergence distance) vs licensed Ocumen (per-eye, pupillometry) — independently
validates splitting "interaction gaze" from "research gaze". Quest Pro's tracking is Meta
in-house (The Eye Tribe lineage); the rumored Tobii deal was actually PSVR2. (Appendix G.)

**F7 — On standalone Quest, a companion-app bridge is architecturally impossible.** Eye data
flows only to the *foreground* OpenXR app; Horizon OS has no third-party background tracking
services. A native gaze server and the browser cannot run at once (this is why every VRCFT-style
pipeline routes through a PC). The bridge provider in this repo therefore targets PC topologies
only. (Appendix C §3 Option B.)

**F8 — A real-gaze WebXR testbed exists today on PC, one patch away.** Desktop Chrome's WebXR
is OpenXR; Virtual Desktop's VDXR runtime forwards Quest Pro eye tracking and exposes
`XR_EXT_eye_gaze_interaction` to PC OpenXR apps (which Meta's own Link runtime does not).
The missing link is that Chromium's `device/vr/openxr` never requests the extension. Two
consequences: (a) without patching anything, a PC-side gaze reader + localhost WebSocket + this
repo's bridge provider gives real Quest Pro gaze in a WebXR page **now**; (b) a Chromium patch
(model: `openxr_hand_tracker.cc`, register in `openxr_extension_handler_factories.cc`, surface
behind an `'eye-tracking'` feature) is mechanical. Wolvic is the lowest-friction browser to
patch: its OpenXR backend *already binds* eye gaze on Quest Pro — but uses it only for the
browser's own pointer, deliberately stopping short of web content. (Appendices C §3, F §7, B §5.2.)

**F9 — Meta already prototyped the nearest cousin, and it's being revived.** Cabanier's "WebXR
Expression Tracking – Level 1" (Dec 2022) exposes the 63 `XR_FB_face_tracking` blendshapes —
including per-eye look-direction weights, a deliberately coarse gaze proxy — behind an
`"expression-tracking"` feature descriptor, hooked onto `XRFrame`, with consent/rounding/
immersive-only MUSTs. A prototype ran in a Meta Quest Browser build (his demo consumes
`frame.expressions`). It stalled in 2023, then at the **Nov 2025 F2F reached "general consensus
that there is appetite"** and moved into the immersive-web org (Dec 2025). The window for a
well-argued gaze proposal is reopening — and the expression draft's shape is the template ours
follows. (Appendix D.)

**F10 — Apple's model is the privacy ceiling any proposal must answer to.** visionOS withholds
gaze *architecturally* — system-composited hover effects, no entitlement at any tier, "your eye
input is not shared with apps, websites, or Apple" — and Safari's `transient-pointer` reveals
exactly one gaze ray per pinch, hand-steered thereafter. On Vision Pro this app family can only
ever do confirm-at-gaze (which is one real fixation datum per select — the iTrace pattern —
and matches Vision Home's existing interaction rule exactly). (Appendix E.)

<a name="3-the-proposed-extension"></a>
## 3. The proposed extension: WebXR Eye Tracking (Quest Pro profile)

Design principle: **translate `XR_EXT_eye_gaze_interaction` into WebXR idiom, wearing the Hand
Input module's privacy machinery, shaped like the Expression Tracking draft.** Every choice
below is a precedent citation, not an invention — a deliberate strategy, because the proposals
repo's own README says "most of the work of landing a feature is social, not technical."

### 3.1 Feature descriptor

```js
navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['eye-tracking'] });
```

`'eye-tracking'` is the descriptor `proposals#79` asks for ("similar to how hand tracking is
currently treated"). Granting it requires (all three, following hand tracking on Quest):
explicit consent at session creation; the OS-level per-app eye-tracking permission
(`com.oculus.permission.EYE_TRACKING` on Horizon OS — a "dangerous"-tier runtime permission);
and the user's device-level eye-tracking toggle. Immersive sessions only; `inline` MUST NOT
support it. No enumeration: the only way to discover support is to ask.

### 3.2 API

```webidl
partial interface XRFrame {
  XREyeGazes? getEyeGazes(XRSpace baseSpace);
};

interface XREyeGazes {
  readonly attribute XRRigidTransform transform;  // gaze pose in baseSpace:
                                                  //   origin between the eyes,
                                                  //   -Z along gaze, +Y up
                                                  //   (OpenXR gaze-space convention)
  readonly attribute float confidence;            // 0..1; quantized (see 3.3)
  readonly attribute DOMHighResTimeStamp sampleTime;
  readonly attribute XREyeGaze? left;             // reserved, null in Level 1
  readonly attribute XREyeGaze? right;            // reserved, null in Level 1
};
```

- **Attached to `XRFrame`**, like hand poses and `frame.expressions` in the expression draft:
  gaze is frame-coherent sensor data, not an event stream. Returns `null` whenever tracking is
  unavailable, degraded below the runtime's "nominal" bar (the EXT tracked-bit cleared), the
  permission was withdrawn mid-session, or the frame is not an animation-frame callback.
- **One combined cyclopean ray.** Level 1 deliberately excludes per-eye data: per-eye poses
  reveal IPD (a biometric — Cabanier's own objection in `#79`), and on the only target hardware
  the per-eye stream is avatar-filtered anyway (F5). The `left`/`right` slots are reserved so a
  Level 2 on future hardware (e.g. Android XR's `XR_ANDROID_eye_tracking`) does not break the
  shape.
- **`sampleTime`** mirrors `XrEyeGazeSampleTimeEXT` — the runtime's actual sample/extrapolation
  time, so latency is measurable rather than hidden.
- **Input-source alternative.** The other defensible shape is an auxiliary `XRInputSource` with
  a new `targetRayMode` and `profiles: ['ext-eye-gaze-interaction', 'generic-eye-gaze']` —
  closest to OpenXR's interaction-profile model, and the route Chromium's own README suggests
  for new input. We chose the frame-query shape because gaze here is a *measurement channel*,
  not a pointer: it must not fire select events, and it must be impossible to confuse with the
  patient's one control (Vision Home's cardinal interaction rule). A real standards proposal
  should present both and let the WG choose; either way, minting the first eye-gaze entry in the
  `webxr-input-profiles` registry (verified: none exists) is part of the work.

### 3.3 Privacy section (normative sketch)

Copied structurally from Hand Input / Expression Tracking, tightened for gaze:

- UA **MUST** obtain explicit consent at session creation; the prompt MUST name eye tracking
  specifically (not bundled into a generic "motion data" grant).
- Data **MUST NOT** be specific enough to identify individuals: angular precision **rounded**
  (not noised) to no finer than the hardware's honest accuracy (~1°, per F6 — rounding below
  measured accuracy costs nothing clinically); `confidence` quantized to a small set of levels;
  rounding lattice consistent within a browsing context, varied across contexts.
- Delivery rate capped at the session frame rate (no side-channel oversampling); no pupil
  diameter, no eye openness, no IPD, no per-eye data in Level 1.
- UA **SHOULD** surface a persistent in-headset indicator while gaze flows to content (the
  system-UI analogue of this app's magenta-dot convention).
- The GAZEploit/EyeSpy lesson goes in Security Considerations: implementations must treat
  rendered *outputs* that correlate with gaze (avatar eyes, foveation patterns) as part of the
  attack surface.

### 3.4 What the shim in this repo implements

`webxr-eye-tracking.js` implements 3.1–3.2 as a page-loaded module (Quest Browser has no
extension mechanism, so page-include is the only injection point — the same reality that shaped
Meta's own IWER emulator, which likewise overrides `navigator.xr` from script):

- Patches `navigator.xr.requestSession` to intercept the `'eye-tracking'` descriptor (stripping
  it before the native call, since an unknown *required* feature would reject the session), and
  installs `XRFrame.prototype.getEyeGazes`.
- Composes gaze-in-viewer-space with the frame's viewer pose to answer queries against any
  `baseSpace`, exactly as a native implementation would locate the gaze action space.
- Providers: `simulated` (head-forward + fixational-jitter model — development only, and every
  sample is labeled `provider: 'simulated'` so it can never masquerade as clinical data) and
  `bridge` (§5). A page written against the shim runs unmodified on any future native
  implementation — that is the point of speccing before shipping.

<a name="4-capability-ladder"></a>
## 4. The capability ladder

Ordered by increasing fidelity and decreasing availability. The app targets the API, not the
rung; records always name the provider so a professional can weigh the data accordingly.

| # | Rung | Gaze | Works | Status |
|---|------|------|-------|--------|
| 0 | `simulated` provider | head-forward proxy | any WebXR browser, today | **built** (this repo) |
| 1 | Vision Pro confirm-at-gaze | 1 real ray per pinch | Safari, visionOS 2+, today | design documented (F10); fits Vision Home's confirm-only tier |
| 2 | PCVR `bridge` provider | real Quest Pro gaze, ≤90 Hz | today, with a PC | **shim built**; PC gaze server is the missing piece (§5) |
| 3 | Patched Wolvic (or Chromium) | real gaze, standalone | sideloaded browser | roadmap; Wolvic already binds `XR_EXT_eye_gaze_interaction` on Quest Pro |
| 4 | Standardized `'eye-tracking'` module | real gaze, stock browsers | — | this document's §3 is the draft; expression-tracking revival (F9) is the vehicle to watch |
| W | Native OpenXR port | full native access | today | worst case; §7 |

**Rung 2 topology (the buildable-now testbed):** Quest Pro ⇄ Virtual Desktop ⇄ PC. VDXR exposes
`XR_EXT_eye_gaze_interaction`; desktop Chrome runs the WebXR session through VDXR and streams
the rendered frames back to the headset; a small PC-side OpenXR reader (or the VRCFT/ALVR OSC
path with an OSC→WebSocket hop) publishes gaze on `ws://localhost`; the bridge provider feeds it
to `getEyeGazes()`. Both the page's viewer space and the streamed gaze describe the same
physical headset through the same runtime, so view-relative coordinates align by construction.
The foreground-app restriction (F7) doesn't apply — the browser *is* the OpenXR client.

**Rung 3 sketch:** Wolvic's native layer already creates the gaze action space on Quest Pro
(Horizon OS v71+). The patch is: expose the located gaze pose across the engine boundary as
§3's API behind the `'eye-tracking'` descriptor + a consent prompt, with §3.3's rounding. In
Chromium terms: an `openxr_eye_gaze` extension helper modeled on `openxr_hand_tracker.cc`. The
hard part is neither — it's being *the* fork patients must sideload, which is why rung 3 is a
research vehicle and rung 4 is the destination.

<a name="5-bridge-protocol"></a>
## 5. The companion bridge protocol

The `bridge` provider consumes JSON text frames over WebSocket, one object per native frame:

```json
{ "t": 123456.7,
  "origin": [0.0, 0.0, 0.0],
  "orientation": [0.0, 0.0, 0.0, 1.0],
  "confidence": 1.0 }
```

- Pose is the gaze pose **relative to OpenXR VIEW space** (origin between the eyes, −Z forward,
  +Y up, meters, right-handed) — which coincides with WebXR viewer space, so the shim's
  composition needs no calibration step. A server reading `XR_EXT_eye_gaze_interaction` gets
  this by locating the gaze action space against VIEW space each frame.
- `orientation` is an `[x, y, z, w]` unit quaternion; `origin` is usually near zero (the EXT
  gaze origin sits between the eyes) and exists for runtimes that report an offset.
- `confidence`: 1.0 when the EXT tracked-bit is set, 0.0 when cleared (the EXT extension has no
  float confidence; do not invent one). `t` is the server's monotonic milliseconds.
- Staleness rule (implemented): samples older than 200 ms are discarded — a frozen gaze ray
  silently corrupts every metric; no data is better than stale data.
- Transport is deliberately localhost-only in spirit: this is patient biometric data. The
  landing page treats any non-localhost bridge URL as a configuration smell.

<a name="6-the-app"></a>
## 6. The app in this repo

A floating-target trainer reusing Vision Home's bead — the same 22 mm lathed sphere with a real
drilled bore (`makeBeadGeometry(0.011, 0.002)`), the object patients already know from the
Brock string — as the gaze target, world-anchored at 1 m (unlike the camera-parented string:
eye-movement targets must hold still while the head moves, or the metrics measure the head).

Three exercises, each a standard clinical eye-movement class, metrics sized to F6's accuracy
numbers (on-target cone 3°, comfortably above the ~1.1–1.7° device accuracy):

- **Steady fixation** — bead static at 0°/±10°; RMS angular error, % time within the cone.
- **Smooth pursuit** — sinusoidal sweeps (horizontal ±12°, vertical ±8°, circular) at
  0.2–0.25 Hz; % on-target, mean error.
- **Saccades** — bead jumps between ±10° at randomized intervals; re-acquisition latency
  (first sample beginning ≥100 ms of continuous on-target gaze), miss count.

House rules carried over from Vision Home: select is the only control; no `speechSynthesis`
(in-VR text panel instead — acceptable here because these tasks, unlike vergence work, don't
require fused binocular focus during instructions); timeouts are findings; records in
`localStorage` only, JSON download is the only exit; live ground-truth indicators (gaze cursor,
bead on-target glow) for otherwise-invisible code paths. Every record carries `gazeProvider`
so simulated sessions can never be read as clinical data.

<a name="7-native-port"></a>
## 7. Worst case: native OpenXR port and distribution

If no browser rung materializes, the fallback is native — and it is smaller than it looks,
because the native clinical "Vision" app already exists: the port is a *home edition* of it (or
a native re-implementation of Vision Home's routine) using `XR_EXT_eye_gaze_interaction` for
monitoring/feedback (per F5, not the social extension). What actually changes is distribution
(full verified detail in Appendix H):

1. **Pilot — Release Channels (the right first step).** Free verified developer org (ID check)
   → upload APK to the invite-only ALPHA channel (**no store review**; automated checks only)
   → invite ≤200 patients by email or a manual-approval invite link. Patients need only a
   normal Meta account — the app lands in their Library like a store app and auto-updates. Eye
   tracking works because the permission is granted at runtime on-device. Do not request the
   2,500-tester raise (it permanently forces manual Data Use Checkup review).
2. **Own devices — sideloading.** Developer Mode + adb; the eye-tracking permission needs no
   Meta approval at all in dev builds. Unrealistic for patients.
3. **Clinic loaners — Meta Horizon Managed Services** (~$180/device/year), private-APK push, no
   store involvement; the Luminopia model (FDA-authorized VR amblyopia therapy, fleet-managed
   via MDM).
4. **Scale — Horizon Store.** Post-App-Lab-merger (Aug 2024) the subjective quality gate is
   gone; requirements are technical/privacy review, a Data Use Checkup disclosing eye-tracking
   data, a public privacy policy + in-app informed consent (mandatory for the Eye Tracking API),
   and medical-claims-safe listing copy ("training routine prescribed by your eye-care
   professional", never "treats convergence insufficiency" — store content guidelines restrict
   medical claims).
5. **The proven clinical pattern — Vivid Vision Home** (commercial vergence therapy, the direct
   prior art): a store-reviewed but unlisted app delivered by **provider-issued redeem code**,
   plus an in-app activation code carrying the clinical configuration. Maps one-to-one onto the
   Vision-app-configures / patient-app-executes / JSON-records-return architecture.

Also verified: Meta supports packaging WebXR apps as **store PWAs** (Bubblewrap/TWA) — Vision
Home itself could be store-installable — but a PWA is the browser in a wrapper and inherits the
browser's eye-tracking ceiling. The asymmetry is real under current platform rules.

<a name="8-open-questions"></a>
## 8. Open questions

- **Hardware horizon.** Quest Pro was discontinued (sales ended Jan 2025) with no successor
  announced; its `XR_EXT_eye_gaze_interaction` support arrived *after* discontinuation. The
  installed base shrinks while Android XR ships eye tracking day one — a proposal pitched
  "Quest Pro specific" should be worded "any OpenXR runtime with the EXT extension".
- **Confidence semantics.** EXT gives a binary tracked-bit; FB social's float is a fixed 0.5.
  Whether our API's 0..1 `confidence` should collapse to {0, 1} in Level 1 is open; the shim
  keeps the float for bridge providers that genuinely have one.
- **Calibration.** No web-facing calibration API exists or is proposed anywhere; the runtime
  owns calibration (system UI on Quest). A clinical app may want a *validation* activity
  (fixate known targets, report residual error) — buildable today on this repo's API, and
  worth doing before trusting any session's metrics.
- **Standards timing.** The Nov 2025 expression-tracking revival is the door. A gaze-ray
  Level 1 with F3-grade mitigations, a working shim, a PCVR reference implementation, and a
  clinical use case in hand is a credible thing to bring to the CG — that is what this repo is
  for.

---

# Appendices — full research notes

Eight research tracks, preserved verbatim (including each track's own Sources list). Overlap
between appendices is intentional: independent agents cross-verified the same load-bearing
facts (e.g. `proposals#79`, Wolvic's pointer-only gaze, the VDXR path) from different sources.


---

# Appendix A — WebVR -> WebXR standards history & eye-tracking proposals

# WebXR Standards History & Eye Tracking / Gaze — Research Notes

*(Research date: 2026-07-05. All claims below verified against the linked primary sources unless marked otherwise.)*

---

## 1. WebVR → WebXR history and how the standard is organized

**WebVR (2014–2018, dead end):** Conceived spring 2014 by Vladimir Vukićević (Mozilla), with major contributions from Brandon Jones (Google) and Boris Smus. WebVR 1.0 was announced jointly by Mozilla VR and Google Chrome teams on 1 March 2016; the last tagged version was **1.1 (April 2017)**. It was only ever a Community Group draft — it never entered the W3C Recommendation track — and was implemented in Firefox and Chromium before being **deprecated and removed**, superseded in 2018 by the WebXR Device API (redesigned to cover VR *and* AR). ([Wikipedia: WebXR](https://en.wikipedia.org/wiki/WebXR), [webvr repo](https://github.com/immersive-web/webvr))

**Governance:** Two bodies at W3C:
- **Immersive Web Community Group** (formerly the WebVR CG) — incubation. "Most new ideas start there."
- **Immersive Web Working Group** — official 24 September 2018; standards-track work. Co-chairs (as listed on the WG page): **Ada Rose Cannon (Apple), Ayşegül Yönet (Invited Expert), Chris Wilson (Google)**. ([w3.org/immersive-web/](https://www.w3.org/immersive-web/))

**Module structure** (status per the WG homepage): core **WebXR Device API** — Candidate Recommendation; **AR Module Level 1** — Candidate Recommendation; **Gamepads Module** — Working Draft; plus **Hand Input Module**, **Layers API**, **DOM Overlays**, **Hit Test**, **Depth Sensing**, **Lighting Estimation** (Working Drafts), and **Anchors** (Editor's Draft). Incubations live in their own repos in the [immersive-web GitHub org](https://github.com/immersive-web) (e.g., `body-tracking`, `marker-tracking`, `real-world-geometry`).

**How a capability gets added** (per [immersive-web/proposals README](https://github.com/immersive-web/proposals)):
1. File an issue on the **proposals repo**; discussion until momentum builds or stalls.
2. "**Recruit feature advocates**" — "two or three people from separate organizations" — then ask a CG chair to **create a feature repo**.
3. Write an **explainer**, iterate, **prototype** in a browser.
4. "Convince a working group to take on your feature and turn it into a standard." The README's key line: *"Most of the work of landing a feature is social, not technical."*

**Permission pattern:** every sensitive module defines a **feature descriptor** string (e.g., `"hand-tracking"`, `"hit-test"`, `"depth-sensing"`) that pages must list in `requiredFeatures` / `optionalFeatures` at `navigator.xr.requestSession()`, letting the UA gate each capability behind consent at session start. ([WebXR Device API, feature dependencies](https://immersive-web.github.io/webxr/#feature-dependencies))

---

## 2. The WebXR input model — and why "gaze" does NOT mean eye gaze

**`XRInputSource.targetRayMode`** enum values ([spec](https://immersive-web.github.io/webxr/#xrinputsource-interface)):
- `"gaze"` — the target ray originates at the **viewer** (headset) and follows the direction the *head* is facing. This is **head gaze**, for headsets with no controllers/hand tracking (gaze-and-dwell/clicker devices). **It has never meant eye tracking** — a persistent source of confusion.
- `"tracked-pointer"` — controller or hand pointing ray.
- `"screen"` — touch on a 2D screen (handheld AR).
- `"transient-pointer"` — added 2023 for Apple Vision Pro "natural input" (below).

**Apple Vision Pro / `transient-pointer`:** Ada Rose Cannon (Apple) proposed it; the spec change is **[immersive-web/webxr PR #1343 "Transient intent addition"](https://github.com/immersive-web/webxr/pull/1343)**, merged **5 October 2023** (alternatives debated in-thread: `transient-intent`, `untracked-pointer`; `transient-pointer` won; commenters included toji, cabanier, Manishearth — toji explicitly noted Apple's design is privacy-preserving because sites can't detect gaze until an interaction begins).

The WebKit blog post exists: **["Introducing Natural Input for WebXR in Apple Vision Pro"](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/)** (March 2024; shipped behind a flag in Safari 17.4 / visionOS 1.1). Mechanics:
- The `inputSources` array is **empty until the user pinches**. At pinch, a new `XRInputSource` with `targetRayMode: "transient-pointer"` appears; the session fires `inputsourceschange` then `selectstart`.
- Its `targetRaySpace` "represents the user's gaze direction… origin between the user's eyes and points to what the user was looking at **the start of the gesture**"; `gripSpace` follows the pinching hand so the user can drag. The input source vanishes on release.
- With hand tracking enabled, hands occupy entries 0–1 and transient-pointer inputs appear at entries 2–3.
- Net effect: **eye gaze is revealed to the page only at the instant of user activation** — a single ray per pinch, no continuous stream, no hover data. (Developer consequence: no hover/gaze-highlight feedback is possible in WebXR content — see [kalegd's complaint in proposals#79](https://github.com/immersive-web/proposals/issues/79).)

---

## 3. Eye-tracking proposals in the immersive-web org

**Correction / negative finding:** [proposals issue **#37**](https://github.com/immersive-web/proposals/issues/37) is **"Ambisonics audio support"** (cwilso, Nov 2018) — *not* eye tracking. The rumored "#37 Eye tracking" issue does not exist. The real threads are #25 and #79.

- **[proposals #25 — "How to expose Eye Tracking?"](https://github.com/immersive-web/proposals/issues/25)** — Blair MacIntyre, **11 September 2018** (Magic Leap 1 context). Framed the core design question that still stands: expose automatically like head pose, or gate behind explicit permission, given the risk "if Bad Actor can tell where you are looking." Closed without producing a spec.

- **[webxr #1299 — "[question] Eye tracking proposal?"](https://github.com/immersive-web/webxr/issues/1299)** — JsMarq96, 29 Sept 2022; a research group asking for eye tracking as affordable eye-tracked headsets arrived. Closed (redirected to the proposals repo).

- **[proposals #79 — "Eye Tracking"](https://github.com/immersive-web/proposals/issues/79)** — **msub2, 1 November 2022** (Quest Pro launch), still **open** as of this research. Proposes building on the OpenXR eye-gaze extension (`XR_EXT_eye_gaze_interaction`), gated behind a separate permission "similar to how hand tracking is currently treated." Use cases listed: social/avatar embodiment, UX research, gaze-based interaction, **dynamic foveated rendering**. Key thread positions (from the [comments](https://api.github.com/repos/immersive-web/proposals/issues/79/comments)):
  - **cabanier (Meta)**: distinguished *gaze-pose* (a ray, less sensitive) from *eye position/orientation* (reveals IPD — a biometric); "the web has a higher privacy bar than native"; "a web API should only report the minimum what it is designed for." Published a draft spec (see expression tracking below).
  - **klausw (Google)**: cited earlier W3C discussion (Feb 2020); argued gaze should stay **UA-only**, with the UA synthesizing input/selection events rather than exposing raw eye data; flagged multi-user/shared-headset scenarios.
  - **josephrocca**: countered that motion/voice already leak identity and that a low-precision-only API might be ignored by developers.
  - **dmarcos (A-Frame)** (March 2024): pointed to Safari's shipped transient-pointer and the Interactive Regions proposal as the plausible convergence path.
  - The issue has produced **no feature repo** for raw eye tracking — that is where standardization has stalled for ~8 years: no two vendors will advocate exposing continuous gaze.

- **Privacy-preserving alternatives actually being pursued:**
  - **[proposals #86 — "Interactive Regions API"](https://github.com/immersive-web/proposals/issues/86)** (mkeblx, Sept 2023, open): pages declare interactive 3D regions; the *system* uses gaze to hit-test them and reports only interactions — gaze never reaches the page.
  - **[webxr #1420 — "Dynamic Foveation"](https://github.com/immersive-web/webxr/issues/1420)** (Ada Rose Cannon, 17 Nov 2025, open): gaze-driven foveated rendering **"without exposing gaze data to web content"**, via a reduced-capability render mode that prevents framebuffer readback (readback would otherwise leak the foveation center, i.e., gaze — the recognized side-channel).

- **privacy-and-security repo:** No dedicated "Exposing eye tracking" issue exists there ([issue search](https://github.com/immersive-web/privacy-and-security/issues) for "eye"/"gaze" returns only real-world-geometry threads, e.g. [#24 on permission tiers](https://github.com/immersive-web/privacy-and-security/issues/24) and [#9 on pose-data privacy](https://github.com/immersive-web/privacy-and-security/issues/9)). The repo's [EXPLAINER](https://github.com/immersive-web/privacy-and-security/blob/main/EXPLAINER.md) mentions eye tracking once, under user-profiling threats: combined with other sensing it "could allow inference of what the user is interested in or attracted to." The "how to expose eye tracking" discussion lives in *proposals*, not this repo — a naming trap worth recording.

- **Face/body tracking (Meta-championed, adjacent to eyes):**
  - **[proposals #87 — "Body tracking API"](https://github.com/immersive-web/proposals/issues/87)** (cabanier/Meta, Jan 2024) → graduated to a CG feature repo: [immersive-web/body-tracking](https://github.com/immersive-web/body-tracking), draft at [immersive-web.github.io/body-tracking](https://immersive-web.github.io/body-tracking/). Sample PR: [webxr-samples #178](https://github.com/immersive-web/webxr-samples/pull/178).
  - **WebXR Expression Tracking – Level 1** — cabanier's personal draft ([cabanier.github.io/webxr-face-tracking-1](https://cabanier.github.io/webxr-face-tracking-1/), [repo](https://github.com/cabanier/webxr-face-tracking-1)): exposes *facial-expression weights and eye positions* for avatars — deliberately "how much a portion of the face or an eye move," never raw positions/real-world data. Feature descriptor **`"expression-tracking"`**; explicit consent MUST at session creation; immersive sessions only. Not yet an immersive-web org repo, but back on the agenda: [administrivia #227 "WebXR Expression Tracking"](https://github.com/immersive-web/administrivia/issues/227) (alcooper/Google, Nov 2025) put it on a CG call, indicating renewed multi-vendor interest.

- **TAG:** No TAG design review exists for any eye-tracking API (nothing to review — no spec). Relevant adjacent reviews: [w3ctag/design-reviews #568 (WebXR Hand Input)](https://github.com/w3ctag/design-reviews/issues/568) — closed with issues addressed — and [#545/#403 (WebXR Device API)](https://github.com/w3ctag/design-reviews/issues/545).

---

## 4. The Hand Input module — the structural precedent an eye module would copy

Spec: [immersive-web.github.io/webxr-hand-input](https://immersive-web.github.io/webxr-hand-input/) / [W3C TR: webxr-hand-input-1](https://www.w3.org/TR/webxr-hand-input-1/) (Working Draft; editor Manish Goregaokar).

- **API shape:** `XRInputSource.hand` → `XRHand`, an ordered map of **25 `XRJointSpace`s** (wrist + 24 finger joints). Per-frame data via `XRFrame.getJointPose(joint, baseSpace)` (returns `XRJointPose` with a `radius`), and batch methods `fillPoses(spaces, baseSpace, Float32Array)` / `fillJointRadii(jointSpaces, Float32Array)`. All-or-nothing rule: a joint's native origin "may only be reported when native origins of all other `XRJointSpace`s on the same hand are being reported" (anti-fingerprinting via partial availability).
- **Feature descriptor:** `"hand-tracking"` in `requiredFeatures`/`optionalFeatures`; on Quest this also triggers the OS-level hand-tracking permission.
- **Privacy section (normative), the template for any future eye module:**
  - "Since this feature returns new sensor data, the User Agent **MUST ask for explicit consent** from the user at session creation time."
  - "Data returned from this API **MUST NOT be so specific that one can detect individual users**. If the underlying hardware returns data that is too precise, the User Agent MUST anonymize this data."
  - Immersive sessions only; `inline` MUST NOT support it.
  - Non-normative anonymization guidance: **prefer rounding over noise**; round jointly to a hand model rather than per-joint; if noising, keep noise consistent within a browsing context but vary it across contexts; anonymize in a trusted environment.

Note the exact same MUST-consent / immersive-only / anonymize language reappears verbatim in cabanier's Expression Tracking draft — it is the org's established boilerplate for biometric-adjacent sensors.

---

## 5. Why every vendor has refused raw gaze

**Academic anchor:** Kröger, Lutz & Müller, **"What Does Your Gaze Reveal About You? On the Privacy Implications of Eye Tracking"** (IFIP Summer School on Privacy and Identity Management 2019; Springer, pp. 226–241, [doi:10.1007/978-3-030-42504-3_15](https://link.springer.com/chapter/10.1007/978-3-030-42504-3_15), [open copy](https://inria.hal.science/hal-03378980/)). Findings: gaze streams can implicitly reveal **biometric identity, gender, age, ethnicity, body weight, personality traits, drug consumption, emotional state, skills, fears, interests, and sexual preferences**, and can support diagnosis of physical and mental health conditions. Later work confirms above-chance **re-identification from gaze alone** in XR (e.g., [Springer IJIS 2026](https://link.springer.com/article/10.1007/s10207-026-01231-3), [arXiv 2411.12766](https://arxiv.org/html/2411.12766v1)).

**Vendor positions:**
- **Apple:** "On visionOS, where you look stays private" — hover effects are rendered by the system **outside the app's process**; native apps never receive gaze ([WWDC24 "Create custom hover effects in visionOS"](https://developer.apple.com/videos/play/wwdc2024/10152/)). Safari's WebXR follows suit: gaze only at pinch via `transient-pointer` ([WebKit blog](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/)).
- **Meta:** [Eye Tracking Privacy Notice](https://www.meta.com/legal/quest/eye-tracking-privacy-notice/) — raw eye images processed on-device in real time and **deleted**; apps that are granted permission get only "**abstracted gaze data**," never raw images or calibration data. White paper: ["Building Eye Tracking on Meta Quest Pro Responsibly"](https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper). And even that abstracted stream is what cabanier declines to pipe into WebXR raw — his stated principle in proposals#79: the web has a higher privacy bar than native.
- **Google:** klausw's position in proposals#79 — keep gaze in the UA; synthesize events.
- **The foveation side-channel** is explicitly recognized: exposing gaze-driven foveated rendering naïvely lets content infer gaze from where quality is high; webxr #1420's whole design constraint is preventing readback so foveation can exist without a gaze leak.

Summary of the refusal logic: continuous gaze is simultaneously (a) a **biometric identifier**, (b) an **attention/interest/health/orientation inference channel**, and (c) leakable indirectly (foveation, hover). Unlike hand joints, it cannot be "rounded" into safety — coarse gaze is still attention data — so the WG's direction has been *derived-interaction APIs* (transient-pointer, interactive regions, UA-side foveation) instead of a raw-data module.

---

## 6. What a plausible "eye-tracking" module would look like (per current WG thinking)

The hand-tracking precedent shows the accepted recipe for shipping a sensitive tracker: **proposals issue → feature repo → explainer → `"<feature>"` descriptor in `requiredFeatures`/`optionalFeatures` → UA consent prompt + OS permission pass-through → normative MUST-anonymize privacy section → TAG review → ship behind the descriptor** (hand input: [TR spec](https://www.w3.org/TR/webxr-hand-input-1/), [TAG #568](https://github.com/w3ctag/design-reviews/issues/568), shipped on Quest Browser with the OS hand-tracking permission).

If the WG ever standardized eye tracking, the artifacts on record imply this shape:
- Feature descriptor **`"eye-tracking"`** (msub2's proposals#79 asks for exactly this, "similar to how hand tracking is currently treated"), mapped to the OS eye-tracking permission (Quest already has one per Meta's privacy notice).
- Data surface = a **gaze-pose ray only** (cabanier's "minimum for what it is designed for") — e.g., an `XRSpace` per frame analogous to `XRJointSpace`, never eye-ball positions (IPD = biometric), never pupil diameter; OpenXR's `XR_EXT_eye_gaze_interaction` (a single gaze pose, no per-eye data) is the cited native substrate.
- Boilerplate MUSTs copied from hand input / expression tracking: explicit consent at session creation, immersive-only, UA anonymization (temporal smoothing / precision reduction rather than noise).
- But the **live 2024–2026 trajectory is away from this** and toward gaze-*derived* primitives: `transient-pointer` (shipped, [PR #1343](https://github.com/immersive-web/webxr/pull/1343)), Interactive Regions ([proposals #86](https://github.com/immersive-web/proposals/issues/86)), readback-proof dynamic foveation ([webxr #1420](https://github.com/immersive-web/webxr/issues/1420)), and expression weights for avatars (`"expression-tracking"`, [cabanier draft](https://cabanier.github.io/webxr-face-tracking-1/)). **No `eye-tracking` feature descriptor exists in any spec or browser today**, and no eye-tracking feature repo exists in the immersive-web org — that is a verified negative finding, not an oversight in this research.

---

## Sources

- https://en.wikipedia.org/wiki/WebXR — WebVR/WebXR timeline
- https://www.w3.org/immersive-web/ — WG specs, statuses, chairs
- https://github.com/immersive-web/proposals — incubation process README
- https://immersive-web.github.io/webxr/ — WebXR Device API (targetRayMode, feature descriptors)
- https://github.com/immersive-web/webxr/pull/1343 — transient-pointer spec PR (merged 2023-10-05)
- https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/ — WebKit natural-input post
- https://github.com/immersive-web/proposals/issues/25 — "How to expose Eye Tracking?" (MacIntyre, 2018)
- https://github.com/immersive-web/proposals/issues/79 — "Eye Tracking" (msub2, 2022; main thread)
- https://github.com/immersive-web/webxr/issues/1299 — eye-tracking question (2022, closed)
- https://github.com/immersive-web/proposals/issues/37 — Ambisonics audio (NOT eye tracking; negative finding)
- https://github.com/immersive-web/proposals/issues/86 — Interactive Regions API
- https://github.com/immersive-web/webxr/issues/1420 — Dynamic Foveation without gaze exposure (2025)
- https://github.com/immersive-web/privacy-and-security/blob/main/EXPLAINER.md — threat-vector explainer (single eye-tracking mention)
- https://github.com/immersive-web/proposals/issues/87 and https://immersive-web.github.io/body-tracking/ — Body Tracking module
- https://cabanier.github.io/webxr-face-tracking-1/ — WebXR Expression Tracking – Level 1 draft
- https://github.com/immersive-web/administrivia/issues/227 — Expression Tracking on CG agenda (Nov 2025)
- https://immersive-web.github.io/webxr-hand-input/ and https://www.w3.org/TR/webxr-hand-input-1/ — Hand Input module + privacy section
- https://github.com/w3ctag/design-reviews/issues/568 — TAG review of Hand Input
- https://link.springer.com/chapter/10.1007/978-3-030-42504-3_15 — Kröger, Lutz & Müller 2019
- https://link.springer.com/article/10.1007/s10207-026-01231-3 — gaze biometrics / anonymity loss in XR
- https://www.meta.com/legal/quest/eye-tracking-privacy-notice/ — Meta abstracted-gaze policy
- https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper — Meta responsible eye tracking white paper
- https://developer.apple.com/videos/play/wwdc2024/10152/ — visionOS hover effects rendered out-of-process


---

# Appendix B — Meta Quest Pro native SDK & Quest Browser

# Meta Quest Pro Eye Tracking: Native SDK Surface vs. Meta Quest Browser (WebXR)

Research notes, 2026-07-05. All claims verified by fetching the cited page unless marked UNVERIFIED.

---

## 1. Quest Pro eye-tracking hardware, calibration, and privacy model

- **Device**: Meta Quest Pro (announced 2022-10-11, released 2022-10-25 at $1,499.99; cut to $999.99 in March 2023). It is the only Meta headset with eye-tracking hardware — "internal sensors that are used for eye and face tracking, primarily for use with avatars" ([Wikipedia](https://en.wikipedia.org/wiki/Meta_Quest_Pro)). Meta Help describes them as "inward facing sensors which enable the eye tracking feature" ([Quest Help: Eye Tracking on Meta Quest Pro](https://www.meta.com/help/quest/8107387169303764/)). Exact camera count per eye: UNVERIFIED (Meta does not publish it in the pages fetched; commonly reported as multiple IR cameras inside each eye cup).
- **Off by default, system-level opt-in**: "Off by default. You decide whether to turn it on." Enabled via **Settings > Tracking (Movement tracking) > Eye tracking**; can be paused any time from Quick Settings; all sensors disable in sleep mode ([Quest Help](https://www.meta.com/help/quest/8107387169303764/)).
- **Calibration**: optional, offered after enabling; "Calibration allows your headset to adjust the eye tracking software for a more comfortable, accurate, and higher quality viewing experience"; recalibration available any time. Calibration data stays on-device until the user deletes it (Settings) or deletes their account ([Quest Help](https://www.meta.com/help/quest/8107387169303764/); [Eye Tracking Privacy Notice](https://www.meta.com/legal/quest/eye-tracking-privacy-notice/)).
- **Per-app permission**: each app must be granted access ("you'll be asked to give the app access to your eye tracking data. You can choose not to allow access"); manageable per-app under Settings > Apps > Permissions ([Privacy Notice](https://www.meta.com/legal/quest/eye-tracking-privacy-notice/); [Quest Help](https://www.meta.com/help/quest/8107387169303764/)).
- **Data model — "abstracted gaze" only**:
  - "The raw image data is processed in real time on your headset and deleted once processing is completed. We do not collect or store raw image data from the eye tracking feature on Meta servers."
  - "Raw image data and calibration data are not shared with apps, even if you choose to allow access." Apps receive only **abstracted gaze data** (a gaze estimate), generated and overwritten in real time on-device.
  - Meta does collect some operational metrics/crash logs that can contain abstracted gaze data.
  - Sources: [Eye Tracking Privacy Notice](https://www.meta.com/legal/quest/eye-tracking-privacy-notice/); Meta's white paper ["Building Eye Tracking on Meta Quest Pro Responsibly"](https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper); developers are bound by the [Developer Data Use Policy](https://developers.meta.com/horizon/documentation/unity/move-eye-tracking/) (public privacy policy + informed consent required; "Meta reserves the right to monitor your use of the Eye Tracking API to enforce compliance with our policies").
- **Quality/latency**: Meta publishes no official accuracy/sample-rate/latency numbers in the fetched docs. Data is delivered per-app-frame: the native doc says gaze is available "immediately" after tracker creation and "callers should request a time equal to the predicted display time" of the frame (see §2.5), i.e., fresh poses at frame rate with runtime extrapolation to display time. Specific Hz/degrees figures: UNVERIFIED.

---

## 2. OpenXR extensions on Quest Pro for eyes

### 2.1 XR_EXT_eye_gaze_interaction (combined gaze, for interaction)

Verified against the spec source ([OpenXR-Docs: ext_eye_gaze_interaction.adoc](https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/ext/ext_eye_gaze_interaction.adoc); rendered at [registry.khronos.org](https://registry.khronos.org/OpenXR/specs/1.1/html/xrspec.html#XR_EXT_eye_gaze_interaction) — the registry HTML 403s automated fetches; the GitHub source is identical):

- Defines one interaction profile: **`/interaction_profiles/ext/eye_gaze_interaction`** for user path **`/user/eyes_ext`**, single input subpath **`/input/gaze_ext/pose`**. This is a **single combined (cyclopean) gaze pose**, "natively oriented with +Y up, +X to the right, and -Z forward and not gravity-aligned, similar to XR_REFERENCE_SPACE_TYPE_VIEW".
- Capability discovery: chain **`XrSystemEyeGazeInteractionPropertiesEXT`** (`supportsEyeGazeInteraction`) to `xrGetSystemProperties`.
- Binding flow: create a pose action → `xrSuggestInteractionProfileBindings` against `/user/eyes_ext/input/gaze_ext/pose` → create an action space → **`xrLocateSpace`** each frame. Chain **`XrEyeGazeSampleTimeEXT`** to the `XrSpaceLocation` to get the actual sample time ("the runtime must set `time` … to the clamped, predicted, or interpolated time").
- Quality signalling instead of a confidence float: a "nominal" (accurate) gaze sets `XR_SPACE_LOCATION_POSITION_TRACKED_BIT`; degraded ("sub-nominal") tracking clears it. Position and orientation are tracked/untracked together.
- Privacy language in the spec: eye data is sensitive; "runtimes with permission systems must clear tracking bits until application access is granted"; apps should get explicit consent before storing/transferring gaze.
- **On-device Quest Pro support**: Meta's Horizon OS runtime added `XR_EXT_eye_gaze_interaction` on-device around **OS v71 (beta)** — evidenced by Wolvic 1.7.1: "Added eye tracking support via the `XR_EXT_eye_gaze_interaction` extension on devices like the Meta Quest Pro (OS v71 beta)" ([Wolvic 1.7.1 release notes](https://wolvic.com/blog/release_1.7.1/)). Before that, Meta only offered the FB social extension, and `XR_EXT_eye_gaze_interaction` is *not* exposed by Meta's PC (Link) OpenXR runtime at all ([Meta forum: EXT eye gaze over Link](https://communityforums.atmeta.com/discussions/dev-openxr/xr-ext-eye-gaze-interaction-support-on-pc-over-link-for-quest-pro/1088475); [mbucchia's OpenXR-Eye-Trackers wiki](https://github.com/mbucchia/OpenXR-Eye-Trackers/wiki/Meta-Quest-Pro)).

### 2.2 XR_FB_eye_tracking_social (per-eye, for avatars)

Verified against [OpenXR-Docs: fb_eye_tracking_social.adoc](https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/fb/fb_eye_tracking_social.adoc):

- API: **`xrCreateEyeTrackerFB`** / `xrDestroyEyeTrackerFB` / **`xrGetEyeGazesFB`** (takes a base space + time, returns `XrEyeGazesFB`).
- **`XrEyeGazeFB`** per eye (left/right array): `isValid` (XrBool32), `gazePose` (XrPosef — position and orientation of the eye in the requested space), `gazeConfidence` (float 0–1; "0 represents no confidence in the pose returned, … 1 means maximum confidence"), plus a `time` on `XrEyeGazesFB` for when data was tracked/extrapolated.
- Purpose split, per the spec: "This extension is intended to drive animation of avatar eyes" — it applies "filtering suitable for avatar eye interaction but detrimental to other use cases"; interaction use cases should use `XR_EXT_eye_gaze_interaction` instead. So: **social = per-eye, smoothed, for rendering avatar eyes; EXT = combined gaze, for input/interaction**.
- Permission systems must return `isValid = XR_FALSE` until access is granted.

### 2.3 XR_FB_face_tracking / XR_FB_face_tracking2 (blendshapes)

Verified against [OpenXR-Docs: fb_face_tracking2.adoc](https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/fb/fb_face_tracking2.adoc):

- `XR_FB_face_tracking2` exposes **70 blendshape weights** (`XrFaceExpression2FB`), including eight eye-related ones: `XR_FACE_EXPRESSION2_EYES_LOOK_UP/DOWN/LEFT/RIGHT_L/R` and `EYES_CLOSED_L/R` — eye rotation "as a linear mapping from angle to weight". Confidence is reported for upper-face and lower-face regions. Supports **visual** and **audio-driven** data sources selected at tracker creation (`XrFaceTrackerCreateInfo2FB`). Note: the look-up/down/left/right blendshapes are a second, coarse route to gaze direction, gated by the *face*-tracking permission, not the eye one.
- `XR_FB_face_tracking` (v1) is the earlier visual-only variant that face_tracking2 supersedes; Meta's docs steer new code to v2 ([Meta native face tracking doc](https://developer.oculus.com/documentation/native/android/move-face-tracking/)). (v1 blendshape count: 63 — UNVERIFIED, not re-checked.)

### 2.4 Android permissions

Verified via Meta's native Movement SDK docs ([eye tracking](https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/), [face tracking](https://developer.oculus.com/documentation/native/android/move-face-tracking/)):

```xml
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-feature   android:name="oculus.software.eye_tracking" android:required="true" />
  <uses-permission android:name="com.oculus.permission.EYE_TRACKING" />
  <uses-feature   android:name="oculus.software.face_tracking" android:required="true" />
  <uses-permission android:name="com.oculus.permission.FACE_TRACKING" />
</manifest>
```

- Both are **"dangerous"-level runtime permissions** — the app must call `requestPermissions()` and the user sees the system dialog; eye and face permissions are granted independently (denying `EYE_TRACKING` disables even the eye-look blendshapes in face tracking).

### 2.5 Meta's native Movement SDK "Eye Tracking" doc — the prescribed call flow

Source: [Eye Tracking in Movement SDK for OpenXR](https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/). The live page is a JS app that returns a shell to plain fetchers; full text verified via the Wayback Machine copy of the same URL (`web.archive.org/web/2024id_/…/move-eye-tracking/`). Key verbatim content:

- **Extension wrapped**: `XR_FB_eye_tracking_social` — "introduces an extension to enable social applications distinct from the existing `XR_EXT_eye_gaze_interaction` extension which is meant for enabling interaction with eye gaze. The `XR_FB_eye_tracking_social` extension provides you with the gaze direction of each of the eyes along with their respective positions."
- **Confidence is currently a placeholder**: "the confidence value of each of the eye gaze is also output as a float with value in range [0, 1], **although, currently, it is fixed to 0.5**." (Notable: the per-eye `gazeConfidence` on Quest Pro is not yet a real signal.)
- **Smoothing**: "Because social applications rely on fixating the gaze on a point/person in space, the gaze output from both eyes is temporally smoothed and **necessarily converges in front of the user**." (Directly relevant to vergence-therapy use: the runtime forces convergence.)
- **Device support**: "the API is supported on Meta Quest Pro, but is not supported on Meta Quest 2 and older devices which do not have those sensors."
- **Permission**: declare `com.oculus.permission.EYE_TRACKING` + `<uses-feature android:name="oculus.software.eye_tracking">`; it "is a 'runtime' permission, so the app must explicitly ask the user to grant permission" (sample `checkSelfPermission`/`requestPermissions` Activity code given). "**Important:** In order for `xrCreateEyeTrackerFB` function calls to succeed, apps must request the `com.oculus.permission.EYE_TRACKING` permission in their manifest, and a user must grant this permission."
- **Call flow**: resolve `PFN_xrCreateEyeTrackerFB` / `PFN_xrDestroyEyeTrackerFB` / `PFN_xrGetEyeGazesFB` via `xrGetInstanceProcAddr` → `xrCreateEyeTrackerFB(session, createInfo, &eyeTracker)` (handle is unique per process, not shareable) → per frame, fill `XrEyeGazesInfoFB{XR_TYPE_EYE_GAZES_INFO_FB}` with `baseSpace` (e.g. stage space) and a requested time — "Callers should request a time equal to the predicted display time" — then `xrGetEyeGazesFB(eyeTracker, &gazesInfo, &eyeGazes)` → `xrDestroyEyeTrackerFB` on shutdown.
- **Returned struct**, verbatim:

  ```c
  typedef struct XrEyeGazesFB {
      XrStructureType    type;
      void* XR_MAY_ALIAS next;
      XrEyeGazeFB        gaze[XR_EYE_INDEX_COUNT_FB];
      XrTime             time;
  } XrEyeGazesFB;
  ```

  "an array of gaze pose and confidence per eye and return timestamps"; "Index 0 of the `gaze` array represents the user's left eye and index 1 represents the right eye." Usage pattern: check `eyeGazes.gaze[eye].isValid`, then read `eyeGazes.gaze[eye].gazePose.orientation` (and position) and `eyeGazes.gaze[eye].gazeConfidence`.
- **Policy requirements stated on the page**: comply with the Oculus SDK License Agreement and Developer Data Use Policy; post a publicly accessible privacy policy covering Eye Tracking API data; obtain user consent before accessing abstracted gaze data; "Meta reserves the right to monitor your use of the Eye Tracking API to enforce compliance with our policies."

---

## 3. Unity/Unreal Movement SDK surface (the data shape apps actually get)

- Unity: **`OVREyeGaze`** MonoBehaviour "retrieves eye pose data from the OVRPlugin in tracking space" and drives a transform per eye from "actual human eye movements" — per-eye pose updated each frame, with a confidence threshold property; requires `com.oculus.permission.EYE_TRACKING` ("If you do not setup the necessary eye tracking permissions, tracking will not occur"). Quest Pro is the only supported headset. ([Meta: Eye Tracking for Movement SDK for Unity](https://developers.meta.com/horizon/documentation/unity/move-eye-tracking/); sample code in [oculus-samples/Unity-Movement](https://github.com/oculus-samples/Unity-Movement))
- Unity's cross-vendor **XR Gaze Interactor** wants the OpenXR `XR_EXT_eye_gaze_interaction` binding; because Quest Pro historically lacked it, Unity ships a **Meta Gaze Adapter** sample that fakes the EyeGaze device from Meta's OVR data ([XRI Meta Gaze Adapter docs](https://docs.unity3d.com/Packages/com.unity.xr.interaction.toolkit@2.5/manual/samples-meta-gaze-adapter.html)) — evidence that the native shape apps really consume is "per-eye gaze pose + (placeholder) confidence, per frame" from the FB social path.
- Working minimal example (research use): [Quest Pro Gaze Tracking Unity (Univ. of Glasgow GitLab)](https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity) — OpenXR Plugin + XRI 2.6.3, modifies `OculusEyeGazeInputAdapter` to move a sphere with gaze; purely on-device, no network streaming ([README](https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity/-/blob/main/README.md?ref_type=heads)).

---

## 4. Meta Quest Browser: WebXR support matrix — no eye tracking

- **Engine**: Chromium-based (Blink + V8); UA string carries a Chrome token (e.g. `OculusBrowser/40.x … Chrome/138.x VR Safari/537.36`); from Browser 144 the major version matches Chromium ([Meta Browser Specs](https://developers.meta.com/horizon/documentation/web/browser-specs/)).
- **Supported WebXR features** (all documented by Meta): `immersive-vr` and `immersive-ar` (passthrough), **hand tracking** (WebXR Hand Input, 25 joints/hand), anchors + persistent anchors, plane detection, mesh/Scene, hit testing, Depth API, WebXR Layers, up to 90/120 Hz ([WebXR overview](https://developers.meta.com/horizon/documentation/web/webxr-overview/); [WebXR Hands](https://developers.meta.com/horizon/documentation/web/webxr-hands/); [Mixed Reality Support in Browser](https://developers.meta.com/horizon/documentation/web/webxr-mixed-reality/); [Depth/hit-testing coverage](https://www.uploadvr.com/quest-browser-depth-api-webxr-hit-testing-instant-placement/)).
- **Eye tracking: absent.** Neither eye tracking nor face tracking appears anywhere in Meta's web documentation or the [Browser release notes](https://developers.meta.com/horizon/release-notes/web) (checked through Browser 146.0, Apr 2026, whose only experimental XR items are WebGPU and WebXR depth projection). Quest-Pro-specific browser features: none found; the browser exposes the same WebXR surface on Quest Pro as on Quest 2/3 (experimental **body tracking** has been mentioned in release-notes archives — UNVERIFIED which version; eye tracking never has).
- **No chrome://flags-style eye-tracking experiment found.** Searches of release notes, Meta forums, and developer blogs turned up no first-party flag or origin trial for gaze in Quest Browser. UNVERIFIED as a negative, but there is no public trace.
- **Why not — the standards-body record**: there is no WebXR eye-tracking spec for Meta to implement. The proposal ([immersive-web/proposals#79](https://github.com/immersive-web/proposals/issues/79), opened Nov 2022 citing Quest Pro) sits open. At the Immersive Web WG March 2024 F2F, Apple's ada: "unlikely that gaze tracking is going to be exposed, it is not currently exposed on AVP even to native apps… very privacy invasive"; bajones noted Mozilla "did not want to expose gaze vectors"; the recommended pattern is transient-pointer-style select events rather than raw gaze; Meta's cabanier explored accessibility-tree alternatives rather than exposing gaze ([W3C minutes 2024-03-26](https://www.w3.org/2024/03/26-immersive-web-minutes.html)). Meta's own face-tracking sketch ([cabanier/webxr-face-tracking-1](https://github.com/cabanier/webxr-face-tracking-1)) requires permission and says "sensitive values such as eye position must be rounded" — never shipped. No explicit Meta statement "we will not ship gaze in Quest Browser" was found (UNVERIFIED); the observable position is: proposal stalled on privacy, nothing implemented.

---

## 5. Ways developers HAVE gotten Quest Pro gaze into non-native contexts

### 5.1 Sideloaded native app streaming gaze over the network (the practical route)

- **ALXR** ([korejan/ALXR fork of ALVR](https://docs.vrcft.io/docs/v4.0/hardware/quest-pro)): a sideloadable OpenXR client APK (`alxr-client-quest.apk`, installed via SideQuest from "Unknown Sources") that reads Quest Pro eye/face data on-device and streams it off-headset; the basis of the original VRCFaceTracking Quest Pro pipeline ([VRCFT Quest Pro docs](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro)).
- **ALVR**: the mainline streamer now has an "Eye and face tracking → VRCFaceTracking" setting; the headset client captures the FB extension data and the PC side hands it to the **VRCFT ALVR module**; works wireless or USB (`questProIP = 127.0.0.1`) ([VRCFT ALVR page](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alvr); [alvr-org/VRCFT-ALVR](https://github.com/alvr-org/VRCFT-ALVR)).
- **Virtual Desktop**: Streaming tab → "forward tracking data to PC"; also exposes `XR_EXT_eye_gaze_interaction` to PC OpenXR apps via its VDXR runtime ([VRCFT Virtual Desktop page](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/virtual-desktop); [OpenXR-Eye-Trackers wiki](https://github.com/mbucchia/OpenXR-Eye-Trackers/wiki/Meta-Quest-Pro)). **Steam Link** likewise forwards Quest Pro face/eye data.
- **Quest Link (official)**: only `XR_FB_eye_tracking_social`, and only with Developer Mode; the community **[regzo2/VRCFaceTracking-QuestProOpenXR](https://github.com/regzo2/VRCFaceTracking-QuestProOpenXR)** module consumes it over Link/AirLink.
- **PC → browser**: once gaze is on a PC (ALVR/VD/VRCFT), it is plain OSC/UDP; bridging OSC to a web page over WebSocket is routine ([automata/osc-web](https://github.com/automata/osc-web), [osc-websocket-example](https://github.com/avantcontra/osc-websocket-example)). No turnkey "Quest Pro gaze → browser page" repo was found (UNVERIFIED that one exists) — every real pipeline found is (sideloaded APK or streamer) → PC → OSC, with the web hop left as an exercise.
- **Same-device variant**: a sideloaded Unity/OpenXR service holding `com.oculus.permission.EYE_TRACKING` could run a WebSocket server on `localhost` that a Quest Browser page connects to (localhost is a secure context on Quest). Conceptually straightforward; **no published example found** (UNVERIFIED). Research toolkits stream Quest Pro gaze off-device via **Lab Streaming Layer** instead: [EDIA toolbox](https://edia-toolbox.github.io/) (Quest Pro among supported headsets, LSL output at native sampling rate).

### 5.2 Wolvic — the one browser that actually uses Quest Pro gaze

- Wolvic (Igalia; open-source successor to Firefox Reality, handed over by Mozilla in 2022) runs on Quest with two engines: legacy **Gecko** and a newer **Chromium** backend ([Igalia/wolvic](https://github.com/Igalia/wolvic); [UploadVR on the Chromium switch](https://www.uploadvr.com/wolvic-switching-to-chromium/)).
- **Eye-tracking support shipped**: v1.7.0/1.7.1 (Gecko) and Chromium v1.0, implemented in Wolvic's **OpenXR backend** via `XR_EXT_eye_gaze_interaction`; tested on Pico 4E and Magic Leap 2, then **Meta Quest Pro on Horizon OS v71 beta** ([Igalia blog: "A New Way to Browse: Eye Tracking Comes to Wolvic!"](https://blogs.igalia.com/svillar/post/wolvic-eye-tracking/); [Wolvic 1.7.1 release notes](https://wolvic.com/blog/release_1.7.1/)).
- **Crucial limitation**: gaze drives the **browser pointer (chrome UI) only** — "eye tracking doesn't provide a virtual controller — just a pointer". It is *not* exposed to WebXR page content; the blog explicitly flags unresolved web-facing privacy work ("Wolvic has not yet implemented mitigations" for fingerprinting-style risks). So even the one XR browser with the extension wired up stops short of handing gaze to pages.
- **What patching a Chromium XR browser would involve**: Chromium's WebXR/OpenXR bridge lives in **`device/vr/openxr`** ("translates WebXR requests into OpenXR API calls" — [README](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/openxr/README.md)); extensions are added via the **`OpenXrExtensionHelper` / `OpenXrExtensionMethods`** pattern, with `OpenXrPlatformHelper` assembling the enabled-extension list per session, and `OpenXrDevice → OpenXrRenderLoop → OpenXrApiWrapper` owning the `XrSession` ([device/vr README](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/README.md); [openxr_api_wrapper.cc](https://github.com/chromium/chromium/blob/main/device/vr/openxr/openxr_api_wrapper.cc)). Adding `XR_EXT_eye_gaze_interaction` there is mechanical; the hard part is that **there is no WebXR API shape to surface it into** — you'd have to invent a nonstandard input source or expose gaze as an extra `XRInputSource`, i.e., a fork, not a flag flip.

### 5.3 Bottom line for a WebXR app (Vision Home context)

No Quest browser — Meta's or Wolvic's — delivers gaze to page JavaScript today, and the W3C record suggests none will soon. The only working architectures are: (a) a sideloaded native OpenXR app with the `EYE_TRACKING` permission streaming to the page via localhost/LAN WebSocket (no public prior art found, but all components are proven), or (b) headset→PC streamers (ALVR/Virtual Desktop/Steam Link) with a PC-side OSC→WebSocket bridge. Note also that even natively, Quest Pro's per-eye social gaze is temporally smoothed, forced to converge, and reports a fixed 0.5 confidence — limits that matter for clinical vergence measurement.

---

## 6. Product status caveat

- Quest Pro production reportedly halted July 2023; **officially discontinued September 2024** alongside the Quest 3S announcement; **Meta sales ended January 2025** ([Wikipedia](https://en.wikipedia.org/wiki/Meta_Quest_Pro); [Road to VR](https://roadtovr.com/meta-discontinues-quest-pro/); [UploadVR](https://www.uploadvr.com/quest-pro-officially-discontinued/)).
- It still receives Horizon OS software updates (features shipping to Quest Pro through late 2025 per [Meta release notes](https://www.meta.com/help/quest/172903867975450/)); indeed on-device `XR_EXT_eye_gaze_interaction` support only arrived in v71 beta, *after* discontinuation. No published end-of-support date (UNVERIFIED). Implication: it remains the only Meta consumer headset with eye tracking, on a shrinking installed base — any gaze-dependent design targets legacy hardware (or non-Meta headsets; Apple Vision Pro exposes gaze to no one, not even native apps).

---

## Sources

- https://www.meta.com/legal/quest/eye-tracking-privacy-notice/ — Eye Tracking Privacy Notice (raw vs. abstracted gaze, on-device processing)
- https://www.meta.com/help/quest/8107387169303764/ — Quest Help: enabling/calibrating eye tracking, per-app permissions
- https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper — Meta white paper, "Building Eye Tracking on Meta Quest Pro Responsibly"
- https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/ — Meta native Movement SDK "Eye Tracking" (XR_FB_eye_tracking_social wrapper, manifest/permission, xrCreateEyeTrackerFB/xrGetEyeGazesFB flow, XrEyeGazesFB struct, fixed-0.5 confidence, predicted-display-time sampling; full text recovered via web.archive.org — live page requires JS)
- https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/ext/ext_eye_gaze_interaction.adoc — XR_EXT_eye_gaze_interaction spec source (registry HTML: https://registry.khronos.org/OpenXR/specs/1.1/html/xrspec.html#XR_EXT_eye_gaze_interaction)
- https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/fb/fb_eye_tracking_social.adoc — XR_FB_eye_tracking_social spec source
- https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/sources/chapters/extensions/fb/fb_face_tracking2.adoc — XR_FB_face_tracking2 spec source
- https://developer.oculus.com/documentation/native/android/move-face-tracking/ — Movement SDK face tracking (permission strings, manifest)
- https://developers.meta.com/horizon/documentation/unity/move-eye-tracking/ — OVREyeGaze / Unity eye tracking
- https://docs.unity3d.com/Packages/com.unity.xr.interaction.toolkit@2.5/manual/samples-meta-gaze-adapter.html — Unity Meta Gaze Adapter (EXT binding gap on Quest Pro)
- https://github.com/oculus-samples/Unity-Movement — Meta's body/eye/face Unity samples
- https://developers.meta.com/horizon/documentation/web/browser-specs/ — Quest Browser is Chromium-based
- https://developers.meta.com/horizon/documentation/web/webxr-overview/ — Quest Browser WebXR overview
- https://developers.meta.com/horizon/documentation/web/webxr-hands/ — WebXR hand tracking in Quest Browser
- https://developers.meta.com/horizon/documentation/web/webxr-mixed-reality/ — passthrough/anchors/planes in Quest Browser
- https://developers.meta.com/horizon/release-notes/web — Quest Browser release notes (no eye tracking through 146.0)
- https://github.com/immersive-web/proposals/issues/79 — WebXR Eye Tracking proposal (open, stalled)
- https://www.w3.org/2024/03/26-immersive-web-minutes.html — Immersive Web WG minutes: vendors decline to expose gaze
- https://github.com/cabanier/webxr-face-tracking-1 — Meta engineer's unshipped WebXR face-tracking sketch
- https://blogs.igalia.com/svillar/post/wolvic-eye-tracking/ — Wolvic eye tracking implementation (EXT extension, pointer-only)
- https://wolvic.com/blog/release_1.7.1/ — Wolvic 1.7.1: Quest Pro eye tracking on Horizon OS v71 beta
- https://github.com/Igalia/wolvic — Wolvic repo; https://www.uploadvr.com/wolvic-switching-to-chromium/ — engine switch
- https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/openxr/README.md — Chromium OpenXR backend structure
- https://github.com/chromium/chromium/blob/main/device/vr/openxr/openxr_api_wrapper.cc — Chromium OpenXR session wrapper
- https://communityforums.atmeta.com/discussions/dev-openxr/xr-ext-eye-gaze-interaction-support-on-pc-over-link-for-quest-pro/1088475 — Meta forum: EXT gaze not over Link, social-only
- https://github.com/mbucchia/OpenXR-Eye-Trackers/wiki/Meta-Quest-Pro — PC-side EXT-gaze shim for Quest Pro (deprecated 2025: runtimes now native)
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro — VRCFaceTracking Quest Pro pipelines
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alvr — ALVR eye/face streaming setup
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/virtual-desktop — Virtual Desktop tracking forwarding
- https://github.com/regzo2/VRCFaceTracking-QuestProOpenXR — Quest Pro Link module (FB social extension)
- https://github.com/alvr-org/VRCFT-ALVR — ALVR's VRCFT module
- https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity/-/blob/main/README.md?ref_type=heads — minimal Unity/OpenXR Quest Pro gaze demo
- https://edia-toolbox.github.io/ — research toolbox streaming Quest Pro gaze via Lab Streaming Layer
- https://github.com/automata/osc-web — OSC↔WebSocket browser bridge
- https://en.wikipedia.org/wiki/Meta_Quest_Pro — hardware, dates, discontinuation
- https://roadtovr.com/meta-discontinues-quest-pro/ and https://www.uploadvr.com/quest-pro-officially-discontinued/ — discontinuation reporting


---

# Appendix C — Prior attempts, polyfill mechanics, bridging architectures

# Eye Tracking on the Web Platform & WebXR — Prior Art and Extension Mechanics

Research notes, 2026-07-05. Everything below was checked against live pages/repos unless marked UNVERIFIED. Negative findings are stated explicitly.

---

## 1. Web-platform (non-XR) eye tracking prior art

### 1.1 WebGazer.js (Brown University) — the webcam precedent
- Self-calibrating webcam gaze estimation, 100% client-side JS; trains a ridge-regression mapping from eye-patch features to screen coordinates using the user's own clicks/cursor movements as ground truth. No video leaves the browser; requires webcam consent. ([project page](https://webgazer.cs.brown.edu/), [repo](https://github.com/brownhci/WebGazer), [Brown press release, 2016](https://www.brown.edu/news/2016-06-01/eyetracker))
- Accuracy is screen-plane, coarse (degrees, not arcminutes) — good for attention regions, not fixation-grade work.
- Modern successor: **WEBEYETRACK** (arXiv, 2025) — browser eye tracking with on-device few-shot personalization, framed explicitly as replacing EyeLink/Tobii hardware for scalable studies ([arXiv 2508.19544](https://arxiv.org/pdf/2508.19544)).

### 1.2 Desktop eye tracker → browser bridges (the localhost-WebSocket pattern)
This is the dominant architecture for getting real (IR) eye tracker data into a web page:
- **TobiiWeb** — C++ WebSocket server reading Tobii EyeX gaze, plus a JS client library for local pages ([repo](https://github.com/Mirco-Nani/TobiiWeb)).
- **rezreal/Tobii-EyeX-Web-Socket-Server** — same pattern, Tobii EyeX SDK → WebSocket ([repo](https://github.com/rezreal/Tobii-EyeX-Web-Socket-Server)).
- **Tobii Accessibility Bridge** — C#/.NET bridge publishing screen gaze coordinates at `ws://127.0.0.1:8765` for consumption by web apps ([Medium writeup](https://medium.com/@jmfloreszazo/accessible-reading-with-tobii-affordable-technology-for-inclusivity-aec97cb5d8d6)).
- **Eyestream** (JOSS, 2019) — open WebSocket middleware serializing Gazepoint GP3 HD events for browser/other clients ([paper PDF](https://www.theoj.org/joss-papers/joss.01620/10.21105.joss.01620.pdf)).
- Newer variant: **WebGazeTrack** (ECSEE 2025) — a Chrome extension that talks to a Tobii Pro Fusion **directly over WebUSB**, skipping the local server entirely ([ACM DL](https://dl.acm.org/doi/10.1145/3723010.3723024)).
- Tobii itself never shipped a maintained public browser plugin/gaze web API; the ecosystem is third-party bridges. (Negative finding; their old EyeX-era forum thread on "eye tracking code for web browser" points people at SDK bridges — [Tobii dev forum](https://developer.tobii.com/community/forums/topic/tobii-eye-tracking-code-for-web-browser/).)

### 1.3 EyeGestures
- **NativeSensors/EyeGestures** — open-source webcam gaze tracking; Python and JS (**EyeGesturesLite** runs in-browser); V4 unified on a Rust engine shared across web and desktop builds ([repo](https://github.com/NativeSensors/EyeGestures), [lite](https://github.com/NativeSensors/EyeGesturesLite), [site](https://eyegestures.com/)).

### 1.4 MediaPipe Iris / FaceMesh in-browser (fallback tier)
- TensorFlow.js `face-landmarks-detection` runs MediaPipe FaceMesh (468 landmarks) + Iris (10 extra iris/pupil landmarks, 478 total) in-browser via WASM/XNNPACK, ~3 MB of weights, real-time on mobile ([TF blog, 2020](https://blog.tensorflow.org/2020/11/iris-landmark-tracking-in-browser-with-MediaPipe-and-TensorFlowJS.html), [Google Research blog](https://research.google/blog/mediapipe-iris-real-time-iris-tracking-depth-estimation/)).
- Important caveat, stated by Google: iris tracking **does not infer gaze point**; gaze estimation requires a learned mapping layered on top (what WebGazer/WEBEYETRACK do).
- Irrelevant inside an HMD (no webcam view of the eyes), but it is the standard "no special hardware" web fallback.

---

## 2. WebXR-specific attempts

### 2.1 The standards proposal: immersive-web/proposals#79 (open, unresolved)
Filed by msub2 on 2022-11-01, prompted by Quest Pro; proposes exposing OpenXR `XR_EXT_eye_gaze_interaction` behind a separate permission like hand tracking ([issue](https://github.com/immersive-web/proposals/issues/79)). Comment history (verified via GitHub API):
- **klausw (Google)**, day one: privacy objection — prefers UA-only consumption of eye data, not exposing raw gaze to apps.
- **cabanier (Meta)** splits the problem into (a) eye-gaze pose ("similar privacy to controller input") and (b) eye position/expressions (more sensitive, needs rounding). States web needs a higher bar than native apps.
- **cabanier, 2022-11-30**: posts a draft spec, `webxr-face-tracking-1` (see 2.2).
- **dmarcos (A-Frame), 2024-03-20**: notes Safari/Vision Pro shipped `transient-pointer` as the gaze-limiting answer; references his **interactive-regions** proposal ([proposals#86](https://github.com/immersive-web/proposals/issues/86)) for UA-mediated gaze hover.
- **kalegd, 2024-11-09**: transient pointers can't drive hover-in/hover-out UI feedback.
- **Outcome as of mid-2026: no spec, no browser implementation of continuous WebXR eye gaze. The issue is still an open discussion.**

### 2.2 Meta's draft: WebXR Expression Tracking (`webxr-face-tracking-1`)
- Repo now lives under the immersive-web org ([immersive-web/webxr-face-tracking-1](https://github.com/immersive-web/webxr-face-tracking-1); Rik Cabanier's original at [cabanier/webxr-face-tracking-1](https://github.com/cabanier/webxr-face-tracking-1)).
- API shape (from README): an `XRExpression` enum of ~60 facial action weights per frame — including `eyes_look_left_left`, `eyes_look_up_right`, `eyes_closed_*` — i.e., **coarse eye direction as expression weights, deliberately not a gaze ray**. Explicit non-goals: "give precise information where the user is looking".
- Never shipped in any browser (no chromestatus entry, no Quest Browser flag found — negative, UNVERIFIED only in the sense that Meta could have an internal build).

### 2.3 The only shipped eye-gaze-derived WebXR input: `transient-pointer` (Apple Vision Pro)
- Safari 17.4 / visionOS 1.1 added an input source with `targetRayMode: "transient-pointer"`: it exists **only for the duration of a pinch**; `targetRaySpace` is the gaze ray at pinch start (origin between the eyes), `gripSpace` follows the pinching hand. No continuous gaze, by design ([WebKit blog — written by Ada Rose Cannon](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/), [Road to VR](https://www.roadtovr.com/apple-vision-pro-webxr-transient-pointer-pinch-input/)).
- It was merged into the **core WebXR spec** (`targetRayMode` value in `index.bs`; "Transient intent addition", [immersive-web/webxr#1343](https://github.com/immersive-web/webxr/issues/1343)); WebXR enabled by default in visionOS 2 ([UploadVR](https://www.uploadvr.com/visionos-2-apple-vision-pro-webxr/)).
- **three.js**: zero occurrences of `transient-pointer` in the codebase (verified via GitHub code search) — it needs no special support because these are ordinary input sources firing `selectstart/select/selectend`. Gotcha: with hand tracking on, transient inputs appear at `inputSources` indices 2–3, breaking examples that only wire indices 0–1 (WebKit blog calls this out). "handy-work" — no transient-pointer-specific support found (UNVERIFIED / likely N/A: it's a hand-pose-recognition library).
- Notable production use: *The Escape Artist* targeting gaze-and-pinch ([UploadVR](https://www.uploadvr.com/the-escape-artist-apple-vision-pro-webxr/)).
- **The research hack built on it — iTrace (arXiv, 2025)**: harvests AVP gaze **click-by-click** — each select event yields one gaze sample — driven by manual pinch, dwell, or an 8BitDo controller mashing at 14.22 clicks/s to densify sampling; client-server heatmap pipeline; ~91% precision claimed. This is the state of the art for "eye tracking data out of a WebXR page on shipped hardware" ([arXiv 2508.12268](https://arxiv.org/pdf/2508.12268)).

### 2.4 GitHub repos claiming WebXR eye tracking
- **Negative finding: no repo was found that polyfills or proposes a concrete `XREyeTracker`-style WebXR API.** Searches for "webxr eye tracking", "XREyeTracker", "webxr gaze" across GitHub surfaced only:
  - **RichardMeng1/custom-hand-gaze-webxr** — "eye tracking on Quest Pro" lab (Three.js + Node WebSocket relay on :3008 for injecting external hand-joint frames, 301-byte binary frames at 30 fps). Its `src/eye-tracking.js` (verified by reading the source) just scans `session.inputSources` for `targetRayMode === 'gaze'` and extracts the pose matrix. Per the WebXR spec, `'gaze'` is *head*-gaze semantics, and there is no evidence Quest Browser ever surfaces an eye-driven `gaze` input source — so whether this ever received true eye data is **UNVERIFIED and doubtful** ([repo](https://github.com/RichardMeng1/custom-hand-gaze-webxr)).
  - **mbucchia/OpenXR-Eye-Trackers** (archived) — an OpenXR **API layer** (native, PC) exposing Quest Pro/PSVR2/Omnicept/etc. eye trackers as `XR_EXT_eye_gaze_interaction`; relevant as the native-side shim pattern, not web ([repo](https://github.com/mbucchia/OpenXR-Eye-Trackers)).
  - Mozilla's old `webxr-polyfill` had a **face_tracking** example (ARKit face anchors via the iOS WebXR Viewer) — adjacent precedent of a vendor app exposing face data to experimental WebXR, long inactive ([file](https://github.com/mozilla/webxr-polyfill/blob/master/examples/face_tracking/index.html)).

### 2.5 Headset browsers
- **Meta Quest Browser**: no WebXR eye tracking, no flag found; Meta's own draft (2.2) unshipped. Eye/face data on Horizon OS is native-app-only via Meta's OpenXR extensions with per-app permission ([Meta eye tracking white paper](https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper), [Movement SDK docs](https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/)). **Negative.**
- **Wolvic (Igalia)**: implemented `XR_EXT_eye_gaze_interaction` — but **only to drive the browser's own pointer** (gaze moves cursor, hand/controller clicks), on Pico 4E and Magic Leap 2; Gecko backend v1.7.0, Chromium backend v1.0, OpenXR backend only. Explicitly **not exposed to web content**; privacy mitigations "unimplemented at launch" ([Igalia blog](https://blogs.igalia.com/svillar/post/wolvic-eye-tracking/), [v1.7.0 release](https://github.com/Igalia/wolvic/releases/tag/v1.7.0), scroll-interaction bug [#1572](https://github.com/Igalia/wolvic/issues/1572)).
- **PICO 4 Pro / 4E**: eye tracking in the native Unity/OpenXR SDK ([PICO dev docs](https://developer.picoxr.com/document/unity/eye-tracking/)); no evidence any PICO browser exposes it to web content. **Negative.**
- **Vive Pro Eye / Focus 3**: SRanipal / `XR_HTC_eye_tracker` native only ([VIVE OpenXR docs](https://developer.vive.com/resources/openxr/unity/tutorials/face-data/getting-the-data-of-eye-tracker/)); no browser exposure found. **Negative.**

### 2.6 Chromium and chromestatus — verified negatives
- **Chromium source**: `device/vr/openxr/` directory listing (GitHub mirror, checked 2026-07-05) contains `openxr_hand_tracker.cc`, vendor dirs `fb/`, `msft/`, `android/`, and a pluggable `openxr_extension_handler_factories.cc` — **no file matching eye/gaze/face**. GitHub code search across `chromium/chromium` for `XR_EXT_eye_gaze_interaction` and `eye_gaze`: **0 hits** (control query `XR_EXT_hand_tracking`: 4 hits, so the search works). Chromium's OpenXR backend does not enable eye gaze anywhere.
- **chromestatus.com**: entries exist for WebXR hand input, plane detection, raw camera access, front-facing camera, etc. — **no eye tracking entry** ([chromestatus search results, e.g. hand input](https://chromestatus.com/feature/6290425179275264)).

### 2.7 Academic bridging architectures (how researchers actually got HMD gaze into experiments)
Concrete patterns found; **none instrument WebXR-in-headset directly with continuous gaze** (negative finding — no paper found running a WebXR page on Quest Pro/Vive Pro Eye with live eye data in the page):
1. **Native app, no browser** — the dominant pattern: Unity + SRanipal / Meta OpenXR extensions (e.g., Quest Pro signal-quality study, 78 participants, [arXiv 2403.07210](https://arxiv.org/abs/2403.07210); Vive Pro Eye clinical usability, [PMC7914806](https://pmc.ncbi.nlm.nih.gov/articles/PMC7914806/)).
2. **PCVR streaming bridge** — ALVR/ALXR stream Quest Pro eye+face over the VR streaming protocol to a PC module (VRCFaceTracking), where any local consumer (incl. a WebSocket→browser hop) can read it ([VRCFT ALVR module](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alvr), [ALVR issue #1846](https://github.com/alvr-org/ALVR/issues/1846)).
3. **WebSocket-synchronized stimulus platforms** — VIVA Stimuli: publisher/WebSocket-server/subscriber + ArUco alignment to unify wearable and screen trackers ([arXiv 2604.19397](https://arxiv.org/html/2604.19397)).
4. **Click-sampling on shipped WebXR** — iTrace on AVP (2.3).

---

## 3. How to structure a "Quest Pro eye tracking extension for WebXR" — mechanics and feasibility

### Option A — JS shim / polyfill layer (viable for API surface; has no data source on-device)
- Precedent mechanics: `webxr-polyfill` replaces/installs `navigator.xr` with its own `XRSystem`/`XRSession`/`XRFrame` class graph before app code runs ([immersive-web/webxr-polyfill](https://github.com/immersive-web/webxr-polyfill)). Meta's **IWER** goes further: it "polyfills **or overrides** existing WebXR APIs", installing an emulated runtime over `navigator.xr` even where native WebXR exists ([IWER](https://github.com/meta-quest/immersive-web-emulation-runtime), [Meta blog](https://developers.meta.com/horizon/blog/immersive-web-emulation-runtime-iwer-webxr-meta-quest-developer/)). The IWE browser extension injects IWER via a content script ([immersive-web-emulator](https://github.com/meta-quest/immersive-web-emulator/)).
- Patchability: `navigator.xr` and `XRSession.prototype`/`XRFrame.prototype` members are ordinary configurable Web IDL properties in Chromium, so a first-party page (Quest Browser has **no extension support**, so it must be page-included script) can wrap the native session and add e.g. `frame.getEyePose(refSpace)`. UNVERIFIED on-device, but IWER's full-surface override on Chromium is strong evidence.
- **The fatal gap**: a shim adds API shape, not data. On Quest Browser there is nothing to feed it — which forces Option B or C.

### Option B — companion native app streaming OpenXR gaze (DEAD on standalone Quest)
- **Verified blocker**: VRCFaceTracking docs — "There is currently no way for VRCFT to simultaneously extract data from the headset and send eye and face tracking to the Quest version of VRChat, so the following solutions are only for PCVR" ([VRCFT Quest Pro page](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro)). Eye/face data is only reachable from inside a **foreground** OpenXR app holding the permissioned session; Horizon OS offers no third-party background OpenXR sessions, overlays, or tracking services. Every existing bridge (Quest Link, Virtual Desktop, ALVR, ALXR, Steam Link) works because the *streaming client is the foreground app* and consumption happens on the PC.
- Therefore a native companion app and Quest Browser **cannot run concurrently** — the coordinate-space alignment question (aligning the native app's OpenXR space with the page's `XRReferenceSpace`) never even arises on-device. On a PCVR setup it would be solvable (both spaces come from the same runtime/compositor stage space), but that scenario doesn't include the Quest's own browser.
- Latency, for completeness: localhost WebSocket hops measure ~1–5 ms (estimate; negligible vs. the 13.9 ms frame at 72 Hz) — the pattern is fine where concurrency exists (desktop, 1.2 above).

### Option C — patch an open-source browser (Wolvic Chromium): the only real path to continuous gaze in a page
- Igalia maintains the fork: [Igalia/wolvic](https://github.com/Igalia/wolvic) + [Igalia/wolvic-chromium](https://github.com/Igalia/wolvic-chromium) (repo names verified via org listing). Wolvic **already initializes `XR_EXT_eye_gaze_interaction`** in its native layer for pointer control (2.5), so the OpenXR side is proven; the work is plumbing it to web content.
- Rough shape of the Chromium-side change (based on the verified `device/vr/openxr` layout): add an `openxr_eye_tracker.cc` modeled on `openxr_hand_tracker.cc`, register it in `openxr_extension_handler_factories.cc`, extend the XR mojom + Blink `modules/xr` with either (a) an auxiliary `XRInputSource` carrying the gaze `targetRaySpace` (cheapest — rides existing input plumbing; cf. the primary/auxiliary split in [webxr#1358](https://github.com/immersive-web/webxr/issues/1358)) or (b) a `frame.getEyePose()`-style method, plus a `"eye-tracking"` session feature/permission. Effort comparable to the hand-input module. Caveat: Wolvic targets Pico/Lynx/Snapdragon Spaces builds; a Horizon OS store build with the eye-tracking permission is its own problem (Wolvic on Quest sideload UNVERIFIED for eye-tracking permission grant).
- **What prior projects actually chose**: desktop research chose Option-B-style local WebSocket bridges (TobiiWeb, Eyestream); AVP research chose the shipped transient-pointer + click-sampling hack (iTrace); Wolvic chose browser-internal consumption without web exposure. **No one has shipped continuous eye gaze to WebXR content on any device — negative finding.**

---

## 4. WebXR emulators — eye tracking simulation

- **Meta Immersive Web Emulator / IWER**: emulates headset, controllers (binary+analog), hands with pinch, MR modules (planes/meshes/anchors/hit-test), Synthetic Environment Module, DevUI. **No eye tracking simulation** — not in the feature matrix or docs ([README feature table](https://github.com/meta-quest/immersive-web-emulator/), [IWER docs](https://meta-quest.github.io/immersive-web-emulation-runtime/)). Negative.
- **Mozilla WebXR-emulator-extension**: inactive/archived; headset+controller emulation only, no eye tracking ([repo](https://github.com/MozillaReality/WebXR-emulator-extension)). Negative.
- Consequence: even for *emulated* development of an eye-gaze WebXR API, you'd extend IWER (it's MIT-licensed TypeScript and architecturally the right host — its `XRDevice` interface is where a synthetic gaze source would plug in).

## 5. Adjacent W3C/WICG work

- **Pointer Events**: `pointerType` is `"mouse" | "pen" | "touch"` (+ empty string); **no `"gaze"` value exists and no formal proposal to add one was found** ([spec](https://www.w3.org/submissions/pointer-events/)). Desktop gaze systems (Tobii Windows Control, etc.) inject OS-level mouse events instead, invisible to the page. Negative.
- **WCAG 2.5.x** acknowledges eye-gaze systems as pointer *hardware* but assumes OS mediation ([Understanding SC 2.5.1](https://www.w3.org/WAI/WCAG22/Understanding/pointer-gestures.html)).
- **interactive-regions** ([immersive-web/proposals#86](https://github.com/immersive-web/proposals/issues/86), dmarcos): declare gaze-hoverable regions that the UA highlights privately — the privacy-preserving alternative direction to raw gaze exposure.
- **MediaPipe iris in-browser** (see 1.4) is the only fully-standard-web fallback, and it cannot see the eyes inside an HMD.

## 6. Bottom line for a "Quest Pro WebXR eye tracking extension"

1. **Nothing shipped, anywhere**, exposes continuous eye gaze to web content — the entire shipped surface is Vision Pro's pinch-gated `transient-pointer` ray.
2. On standalone Quest, **Option B (companion app) is architecturally impossible** (no background OpenXR data access — verified via VRCFT), and **Option A (shim)** has no data to serve.
3. The only technically real path is **Option C: a patched Wolvic-Chromium** (eye-gaze already works in Wolvic's native layer; the Chromium `device/vr/openxr` extension-handler pattern is the insertion point) — at the cost of asking patients to install a custom sideloaded browser.
4. If pinch-moment gaze samples are clinically sufficient, the **iTrace pattern** (one gaze ray per select event) is the only approach that works on shipped browsers today — and on Quest Pro not even that exists, since Quest Browser derives no input from the eyes.

## Sources

- https://webgazer.cs.brown.edu/ and https://github.com/brownhci/WebGazer
- https://www.brown.edu/news/2016-06-01/eyetracker
- https://arxiv.org/pdf/2508.19544 (WEBEYETRACK)
- https://github.com/Mirco-Nani/TobiiWeb ; https://github.com/rezreal/Tobii-EyeX-Web-Socket-Server
- https://medium.com/@jmfloreszazo/accessible-reading-with-tobii-affordable-technology-for-inclusivity-aec97cb5d8d6
- https://www.theoj.org/joss-papers/joss.01620/10.21105.joss.01620.pdf (Eyestream)
- https://dl.acm.org/doi/10.1145/3723010.3723024 (WebGazeTrack, WebUSB)
- https://github.com/NativeSensors/EyeGestures ; https://github.com/NativeSensors/EyeGesturesLite
- https://blog.tensorflow.org/2020/11/iris-landmark-tracking-in-browser-with-MediaPipe-and-TensorFlowJS.html ; https://research.google/blog/mediapipe-iris-real-time-iris-tracking-depth-estimation/
- https://github.com/immersive-web/proposals/issues/79 (+ comments via GitHub API) ; https://github.com/immersive-web/proposals/issues/86
- https://github.com/immersive-web/webxr-face-tracking-1 ; https://github.com/cabanier/webxr-face-tracking-1 (README read directly)
- https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/
- https://www.roadtovr.com/apple-vision-pro-webxr-transient-pointer-pinch-input/ ; https://www.uploadvr.com/visionos-2-apple-vision-pro-webxr/ ; https://www.uploadvr.com/the-escape-artist-apple-vision-pro-webxr/
- https://github.com/immersive-web/webxr/issues/1343 ; https://github.com/immersive-web/webxr/issues/1358
- https://arxiv.org/abs/2508.12268 (iTrace) ; https://arxiv.org/abs/2403.07210 (Quest Pro signal quality)
- https://github.com/RichardMeng1/custom-hand-gaze-webxr (README + `src/eye-tracking.js` read directly)
- https://github.com/mbucchia/OpenXR-Eye-Trackers
- https://blogs.igalia.com/svillar/post/wolvic-eye-tracking/ ; https://github.com/Igalia/wolvic/releases/tag/v1.7.0 ; https://github.com/Igalia/wolvic/issues/1572 ; https://github.com/Igalia/wolvic-chromium
- https://developer.picoxr.com/document/unity/eye-tracking/ ; https://developer.vive.com/resources/openxr/unity/tutorials/face-data/getting-the-data-of-eye-tracker/
- Chromium mirror: https://github.com/chromium/chromium/tree/main/device/vr/openxr (directory listing + code search, 2026-07-05)
- https://chromestatus.com/feature/6290425179275264 (hand input — control; no eye entry exists)
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro ; https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alvr ; https://github.com/alvr-org/ALVR/issues/1846
- https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper ; https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/
- https://github.com/immersive-web/webxr-polyfill ; https://github.com/meta-quest/immersive-web-emulation-runtime ; https://github.com/meta-quest/immersive-web-emulator/ ; https://github.com/MozillaReality/WebXR-emulator-extension
- https://www.w3.org/submissions/pointer-events/ ; https://www.w3.org/WAI/WCAG22/Understanding/pointer-gestures.html
- https://arxiv.org/html/2604.19397 (VIVA Stimuli) ; https://pmc.ncbi.nlm.nih.gov/articles/PMC7914806/ (Vive Pro Eye clinical)
- https://github.com/mozilla/webxr-polyfill/blob/master/examples/face_tracking/index.html


---

# Appendix D — Cabanier's WebXR Expression Tracking draft

# WebXR Face/Expression Tracking (Cabanier draft) — Research Notes

## 0. Naming gotcha (important)

The archived URL `cabanier.github.io/webxr-face-tracking-1/` does **not** contain a spec titled "WebXR Face Tracking". By the 2023-05-26 snapshot the document is titled **"WebXR Expression Tracking - Level 1"**, *Unofficial Proposal Draft, 13 December 2022*, with "This version: `https://cabanier.github.io/webxr-expression-tracking-1/`". It started life as "face tracking" (first commit 2022-11-29, "First pass at face tracking spec") and was renamed on 2022-12-13 (commit "replace face with expression") after Google's Alex Cooper (alcooper91) filed repo issue #1 *"Suggest changing feature string"* — arguing "face tracking" should be reserved for a future lower-level API exposing face position or a full face mesh, while this proposal only exposes expression weights. Cabanier: "That's reasonable. I'll replace `face` with `expression`." The repo/URL slug kept the old `webxr-face-tracking-1` name.

- Editor: **Rik Cabanier (Meta)**. Copyright 2022 W3C.
- Abstract: "The WebXR Expression Tracking module expands the WebXR Device API with the functionality to track expressions."
- Repo (now transferred): https://github.com/immersive-web/webxr-face-tracking-1 — total content history is just 4 commits, all by Cabanier, 2022-11-29 to 2022-12-13.
- The old `cabanier.github.io/webxr-face-tracking-1/` URL is now 404 (repo transferred); the spec is live at **https://immersive-web.github.io/webxr-face-tracking-1/** (HTTP 200).

## 1. Who Rik Cabanier is / context

- Rik Cabanier is a browser engineer at **Meta (Reality Labs)** working on the Meta Quest Browser's WebXR implementation; formerly Adobe/Magic Leap. He is a listed editor of the **WebXR Device API** itself ("Brandon Jones; Manish Goregaokar; Rik Cabanier. WebXR Device API" — cited in this very draft's references) and editor/lead of WebXR Layers, WebXR AR Module work, hand-input contributions, and the sibling **WebXR Body Tracking** proposal (immersive-web/proposals#87, `immersive-web/body-tracking`).
- Context: the **Meta Quest Pro** (Oct 2022) shipped inward-facing cameras giving native apps eye tracking (`XR_EXT_eye_gaze_interaction`) and face tracking (`XR_FB_face_tracking`). Cabanier, in immersive-web/proposals#79 (2022-11-08): "Meta's Quest Pro supports eye and face tracking and we want to find a privacy preserving way to expose this on the web. We need consensus in the group that this is a desired feature… We likely need separate repos for eye and face tracking." Three weeks later (2022-11-30) he posted this draft as the concrete proposal.

## 2. Complete API shape

The entire API surface is one enum, one interface, and one partial interface. There are **no dictionaries, no events, no XRSession additions, no init dict** beyond the standard WebXR feature-descriptor mechanism.

### Initialization / feature descriptor

Spec §2, quoted: "If an application wants to get expressions during an immersive session, the session MUST be requested with an appropriate feature descriptor. The string **`"expression-tracking"`** is introduced by this module as a new valid feature descriptor for face expressions. The `"expression-tracking"` feature descriptor should only be granted for an XRSession when its XR device has sensor data to support reporting of expressions." (I.e. `navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['expression-tracking'] })`.)

### The enum — `XRExpression` (63 values, order is normative)

"An expression MUST be one of the XRExpression types. A user agent MAY support a subset of XRExpression types and this subset is allowed to change during an XRSession." Full WebIDL:

```webidl
enum XRExpression {
  "brow_lowerer_left", "brow_lowerer_right",
  "cheek_puff_left", "cheek_puff_right",
  "cheek_raiser_left", "cheek_raiser_right",
  "cheek_suck_left", "cheek_suck_right",
  "chin_raiser_bottom", "chin_raiser_top",
  "dimpler_left", "dimpler_right",
  "eyes_closed_left", "eyes_closed_right",
  "eyes_look_down_left", "eyes_look_down_right",
  "eyes_look_left_left", "eyes_look_left_right",
  "eyes_look_right_left", "eyes_look_right_right",
  "eyes_look_up_left", "eyes_look_up_right",
  "inner_brow_raiser_left", "inner_brow_raiser_right",
  "jaw_drop", "jaw_sideways_left", "jaw_sideways_right", "jaw_thrust",
  "lid_tightener_left", "lid_tightener_right",
  "lip_corner_depressor_left", "lip_corner_depressor_right",
  "lip_corner_puller_left", "lip_corner_puller_right",
  "lip_funneler_left_bottom", "lip_funneler_left_top",
  "lip_funneler_right_bottom", "lip_funneler_right_top",
  "lip_pressor_left", "lip_pressor_right",
  "lip_pucker_left", "lip_pucker_right",
  "lip_stretcher_left", "lip_stretcher_right",
  "lip_suck_left_bottom", "lip_suck_left_top",
  "lip_suck_right_bottom", "lip_suck_right_top",
  "lip_tightener_left", "lip_tightener_right",
  "lips_toward",
  "lower_lip_depressor_left", "lower_lip_depressor_right",
  "mouth_left", "mouth_right",
  "nose_wrinkler_left", "nose_wrinkler_right",
  "outer_brow_raiser_left", "outer_brow_raiser_right",
  "upper_lid_raiser_left", "upper_lid_raiser_right",
  "upper_lip_raiser_left", "upper_lip_raiser_right"
};
```

Naming convention: `<muscle/action>_<side>`, where the *eye-gaze* entries are doubled per axis and per eye — `eyes_look_left_left` = "left eye looking left", `eyes_look_left_right` = "right eye looking left", etc. Spec §3.2 shows a rendered example image for **every** value plus "neutral" (`media/*.png`, one avatar face per blendshape).

### `XRExpressions` (the per-frame map) and `XRFrame` hook

```webidl
interface XRExpressions {
    iterable<XRExpression, float>;
    readonly attribute unsigned long size;
    float get(XRExpression key);
};

partial interface XRFrame {
    readonly attribute XRExpressions? expressions;
};
```

- Semantics (§3.3, near-verbatim): each `XRExpressions` object has a **`[[expressions]]` internal slot**, "an ordered map of pairs with the key of type XRExpression and the value of type float. **Each XRExpression MUST have a value between 0 and 1 with 0 being undected [sic] (or rest pose) and 1 the maximum expression.**" Ordering of the map follows the enum's "list of expressions".
- "`[[expressions]]` MAY change over the course of a session but MUST stay the same during the XRFrame." (Weights are frame-stable; the *supported subset* may change mid-session.)
- The map-like iteration ("value pairs to iterate over") yields (XRExpression, float) pairs in enum order.
- "If the user agent does not support or can [sic] report an expression defined, it MUST NOT be reported." (Unsupported blendshapes are absent from the map, not zero.)
- Query pattern per frame: inside `session.requestAnimationFrame((t, frame) => …)`, read `frame.expressions` (nullable — null when tracking unavailable) and `frame.expressions.get("eyes_look_up_right")` etc. There is no per-frame method call with a space argument (unlike hand tracking's `getJointPose`) — expressions are space-free scalars, which is itself part of the privacy design (no positions).

## 3. The "W3C conformant algorithms" section

The anchor `#w3c-conformant-algorithms` resolves to the **Conformance → "Conformant Algorithms"** subsection, and it is **standard Bikeshed conformance boilerplate, not spec-specific algorithms**. Its full content (structure verbatim):

- **Conformance / Document conventions**: RFC 2119 keywords (MUST, SHOULD, MAY…) govern normative text; all text normative except examples/notes; examples marked `class="example"`, notes with "Note".
- **Conformant Algorithms**: two paragraphs, quoted:
  1. "Requirements phrased in the imperative as part of algorithms (such as 'strip any leading space characters' or 'return false and abort these steps') are to be interpreted with the meaning of the key word ('must', 'should', 'may', etc) used in introducing the algorithm."
  2. "Conformance requirements phrased as algorithms or specific steps can be implemented in any manner, so long as the end result is equivalent. In particular, the algorithms defined in this specification are intended to be easy to understand and are not intended to be performant. Implementers are encouraged to optimize."

**Key finding:** the draft defines **no explicit named algorithms at all** — no "request the expression-tracking feature" steps, no permission algorithm, no "populate expressions for frame" algorithm. It hooks into the WebXR Device API framework purely by *reference*: it reuses WebXR's **feature descriptor** mechanism (§2, three references to `immersive-web.github.io/webxr/#feature-descriptor`), WebXR's **explicit consent** definition (§5 links `webxr/#explicit-consent`), WebXR's **XRFrame/XRSession/xr device** concepts, and the map semantics of WHATWG Infra ("ordered map") and WebIDL ("value pairs to iterate over"). All behavior is prose MUSTs on the internal slot rather than numbered algorithm steps — consistent with its "first pass" (two-week-old, single-editor) maturity.

## 4. Privacy & Security Considerations (§5)

Near-verbatim content:

- "The WebXR Expression Tracking API is a powerful feature that carries significant privacy risks. Since this feature returns new sensor data, the User Agent **MUST ask for explicit consent from the user at session creation time**." (Links WebXR's explicit-consent definition.)
- "Data returned from this API **MUST NOT be so specific that one can detect individual users**. If the underlying hardware returns data that is too precise, the User Agent **MUST anonymize this data** before revealing it."
- "This API MUST only be supported in XRSessions created with XRSessionMode of `"immersive-vr"` or `"immersive-ar"`. **`"inline"` sessions MUST not support this API.**"
- Anonymization guidelines (a note-style list):
  - "Noising is discouraged in favour of rounding."
  - "If the UA uses rounding, each expression must not be rounded independently." (anti-fingerprinting of the rounding lattice)
  - "If noising, the noised data must not reveal any information over time:" — each new WebXR session in the *same browsing context* must reuse the **same** noise (so data can't be de-noised by opening multiple sessions); each new *browsing context* must use a **different** noise vector; the noise seed must not be predictable.
  - "Anonymization must be done in a trusted environment."
- The companion README adds the design-level mitigations: the API "will NOT: allow rendering of the user's actual face; give precise information where the user is looking; allow virtual interaction with the user's face (ie Makeup, hats, etc)" and "sensitive values such as eye position must be rounded". Expressions "don't report actual positions or other real world data."

## 5. Relationship to OpenXR `XR_FB_face_tracking` — VERIFIED 1:1

The README says only "This API is inspired by the OpenXR face extensions" (the spec body never mentions OpenXR). I verified against the Khronos OpenXR registry (`xr.xml`, KhronosGroup/OpenXR-Docs): `XrFaceExpressionFB` defines exactly **63 expression values** (plus `COUNT`/`SET_DEFAULT` meta-values), and the draft's 63 enum strings are a **complete, exact 1:1 rename** of them — `XR_FACE_EXPRESSION_BROW_LOWERER_L_FB` → `"brow_lowerer_left"`, `…LIP_FUNNELER_LB_FB` → `"lip_funneler_left_bottom"`, `…CHIN_RAISER_B_FB` → `"chin_raiser_bottom"`, `…JAW_SIDEWAYS_LEFT_FB` → `"jaw_sideways_left"`, `…LIPS_TOWARD_FB` → `"lips_toward"`, and all ten `EYES_LOOK_{DOWN,LEFT,RIGHT,UP}_{L,R}` / `EYES_CLOSED_{L,R}` values. Nothing added, nothing dropped. (OpenXR's weights are likewise 0..1 floats delivered as a per-frame array in enum order — the draft's ordered map mirrors that array.) OpenXR later added `XR_FB_face_tracking2` with a second, larger set (`XR_FACE_EXPRESSION_SET2_…`, adds tongue etc.); the draft predates that and matches v1 only. XR_FB_face_tracking: https://registry.khronos.org/OpenXR/specs/1.0/html/xrspec.html#XR_FB_face_tracking

## 6. What happened to the proposal (timeline)

- **2022-11-01** — immersive-web/proposals **#79 "Eye Tracking"** opened by msub2 (still open as of research date; 20 comments), proposing gaze via `XR_EXT_eye_gaze_interaction`, hand-tracking-style permission. klausw (Google) immediately raised the group's long-standing privacy concerns (referencing the Feb 2020 F2F) and pushed UA-mediated alternatives (UA synthesizes input events; UA-side foveation). Cabanier's reply distinguished **two kinds of eye tracking**: gaze-pose (à la `XR_EXT_eye_gaze_interaction` — "unsure how private… doesn't reveal different information than controllers or hands") vs eye position/orientation ("much more sensitive (ie return the user's unique IPD)… do we really need the *exact* orientation… can we apply generous rounding?"). https://github.com/immersive-web/proposals/issues/79
- **2022-11-30** — Cabanier in #79: "I wrote down a very basic spec on how **eye and face tracking** can be implemented: https://cabanier.github.io/webxr-face-tracking-1/". I.e. this one draft was his answer to *both* the face- and eye-tracking asks.
- **2022-12-13** — renamed face→expression (repo issue #1); last substantive commit ever. Repo issue #2 (hybridherbst) asked for head pose for phone AR; Cabanier deferred that to a separate body-tracking-style spec ("Body would contain the person's physical characteristics so we have to be very careful").
- **2022-12-15** — Cabanier published **`facetracking_demo`** (github.com/cabanier/facetracking_demo): a three.js avatar demo whose code consumes the real API — `frame.expressions.get("eyes_look_up_right")` etc., driving avatar eyeball bone rotations from the gaze blendshape deltas and facial morph targets from the rest. This is working proof that **a prototype implementation of `XRFrame.expressions` existed in a Meta Quest Browser build in Dec 2022**. Whether that build was ever publicly released behind a user-settable flag: **UNVERIFIED** — I found no Quest Browser release note, flag name, or public documentation of it shipping; the demo's `if (!frame.expressions) { …random weights fallback… }` suggests it was written to degrade on ordinary browsers.
- **2023** — proposal stalls; no further commits, no dedicated agenda item found in the Apr 2023 F2F minutes. At **TPAC 2023** (Sept 12) eye tracking came up via Vision Pro input: Dino (Apple): "who's actually going to ship gaze tracking on the web?", noting Meta hadn't exposed eye tracking; Ada: continuous gaze wouldn't be exposed "for obvious privacy reasons"; group reused the `gaze`/transient input abstraction instead. https://www.w3.org/2023/09/12-immersive-web-minutes.html
- **2024-01** — Apple ships **transient-pointer** in visionOS Safari: gaze ray exposed *only at pinch time* — the UA-mediated compromise. dmarcos (A-Frame) revived #79 (March 2024) asking for gaze hover; at the **March 2024 F2F** (Meta Bellevue) Ada (Apple) was firmly against raw gaze ("eyes are windows to the soul, and that's exactly why we don't want to expose them"; gaze "not currently exposed on AVP even to native apps"), bajones noted Mozilla's historical opposition to exposing gaze vectors, and the group concluded it was "unlikely to implement a gaze tracking api". https://www.w3.org/2024/03/26-immersive-web-minutes.html
- **Why it didn't advance (synthesis):** (a) two-implementer privacy opposition — Apple and (historically) Mozilla opposed raw gaze, and expression weights include gaze-proxy blendshapes; (b) Apple's transient-pointer showed a UA-mediated alternative for the interaction use case; (c) only Quest Pro-class hardware could feed it, and Quest 3/3S dropped face cameras (Meta's fallback is audio-driven estimation); (d) it never got a CG repo in 2022-23, remaining a personal unofficial draft.
- **REVIVAL, late 2025:** repo issue #3 (toji, 2025-11-13) tagged it for the **November 2025 F2F** (Meta Menlo Park, Nov 20-21). The Nov 21 minutes show the discussion (agenda item "WebXR Expression Tracking", immersive-web/administrivia#227): alcooper flagged it "to feel pulse of room; proposal originally by rick. already openxr extensions to do this"; ada's "gut instinct - don't love this; you could get persona, and do same thing" (i.e. Apple's Persona system achieves the avatar use case UA-side); bajones asked whether Apple exposes facial tracking natively; ada noted AVP eating/mouth-occlusion issues; outcome: "**Seems like general consensus that there is appetite for this. If bajones implements, cabanier will as well. ada: Will make a repo for this.**" https://www.w3.org/2025/11/21-immersive-web-minutes.html
- **2025-12-23** — repo transferred to the org as **`immersive-web/webxr-face-tracking-1`** (issue #4 "initial repository setup as IWCG" by himorin, W3C staff; PR #5 fixing bikeshed HTML, Feb 2026). So as of now it is an adopted Immersive Web CG incubation, content still Cabanier's Dec 2022 text, spec live at immersive-web.github.io/webxr-face-tracking-1.

### Sibling eye-tracking draft: NONE EXISTS

Checked thoroughly: no `webxr-eye-tracking`, `webxr-eye-tracking-1`, `webxr-eyes`, or similar repo under github.com/cabanier (full repo listing) or the immersive-web org; all candidate `cabanier.github.io/webxr-eye*` URLs 404; Wayback CDX index of everything ever archived under `cabanier.github.io/*` contains **no eye-tracking spec URL** — only `webxr-face-tracking-1` and `webxr-body-tracking`. Despite Cabanier's #79 remark that "we likely need a separate repos for eye and face tracking", the separate eye repo was never created. **The expression-tracking draft is the only eye-tracking spec Cabanier ever published**, and its position is explicit: eye data is delivered *only* as coarse 0-1 blendshapes, never as gaze rays or eye poses.

## 7. Eyes vs face in this draft

- §1: "This API exposes the expressions of the user's face **and the position of their eyes**" — but "position" here means the ten `eyes_look_*` + two `eyes_closed_*` + lid blendshape weights, not spatial poses. README: "The expressions report how much a portion of the face or an eye move. They don't report actual positions"; explicitly will NOT "give precise information where the user is looking".
- Eye-related blendshapes (14 of 63): `eyes_closed_left/right`, `eyes_look_{down,left,right,up}_{left,right}` (per-eye, per-direction — a quantized gaze proxy: gaze direction ≈ (look_right − look_left, look_up − look_down) per eye, exactly how Cabanier's own demo animates avatar eyeballs), plus `lid_tightener_left/right` and `upper_lid_raiser_left/right`.
- "For instance, if the device's eye tracking is functional and the user looks left, it will return that both eyes are looking left" (README). Note vergence is technically recoverable (independent per-eye left/right weights) — relevant if you were hoping to use this for vergence measurement: at 0-1 blendshape granularity with mandated rounding, it is a *coarse* vergence signal at best, and the spec's anonymization language ("must not… detect individual users", IPD called out as sensitive in #79) is aimed squarely at preventing the precise per-eye geometry a clinical app would want.

## Sources

- Archived spec (primary): https://web.archive.org/web/20230526064854/https://cabanier.github.io/webxr-face-tracking-1/ (full text retrieved)
- Live spec (post-transfer): https://immersive-web.github.io/webxr-face-tracking-1/
- Repo + README (goals/non-goals, IDL): https://github.com/immersive-web/webxr-face-tracking-1 ; https://raw.githubusercontent.com/immersive-web/webxr-face-tracking-1/main/README.md
- Repo issues #1-#5: https://github.com/immersive-web/webxr-face-tracking-1/issues?q=is%3Aissue
- Eye Tracking proposal thread: https://github.com/immersive-web/proposals/issues/79
- Cabanier's prototype demo consuming `frame.expressions`: https://github.com/cabanier/facetracking_demo (src/face-api.ts, src/index.ts)
- OpenXR registry (enum verification): https://raw.githubusercontent.com/KhronosGroup/OpenXR-Docs/main/specification/registry/xr.xml ; https://registry.khronos.org/OpenXR/specs/1.0/html/xrspec.html#XR_FB_face_tracking
- W3C minutes: TPAC 2023 Day 2 https://www.w3.org/2023/09/12-immersive-web-minutes.html ; March 2024 F2F Day 2 https://www.w3.org/2024/03/26-immersive-web-minutes.html ; Nov 2025 F2F Day 2 https://www.w3.org/2025/11/21-immersive-web-minutes.html ; April 2023 F2F (no face/eye item) https://www.w3.org/2023/04/25-immersive-web-minutes.html
- Related: body tracking proposal https://github.com/immersive-web/proposals/issues/87 ; Apple transient-pointer https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/ ; interactive-regions https://github.com/immersive-web/proposals/issues/86
- UNVERIFIED items: public Quest Browser flag for `expression-tracking` (prototype build evidenced by the demo, Dec 2022, but no public flag/release-note found); administrivia#227 contents (not fetched directly, cited from Nov 2025 minutes).


---

# Appendix E — Apple Vision Pro

# Apple Vision Pro Eye Tracking: Platform Architecture, Native App Access, and Safari/WebXR Exposure

Research notes for a WebXR eye-tracking extension design — Vision Pro as the privacy-first counterpoint to Meta Quest Pro. All claims verified against fetched primary sources unless marked UNVERIFIED.

---

## 1. visionOS eye-tracking architecture: gaze is a system input, never an app input

- visionOS's primary input model is **"look and pinch"**: the system continuously eye-tracks (LED + infrared-camera rig projecting invisible light patterns onto each eye — Apple Legal's own description) to know what UI element the user is looking at, and a hand pinch acts as the "click". ([Apple Legal: Eyes, Hands & Privacy](https://www.apple.com/legal/privacy/data/en/eyes-hands/))
- **Apps never receive the gaze stream.** Gaze is consumed at the system/compositor level; the app process is only told *which element* was targeted, and only *at the moment of a gesture*. From WWDC23 "Design for spatial input": eye intention is "very sensitive information"; **"the hover effect happens out of your app's process, so you will only get the information of which element is focused when there is an interaction on the element triggered by a gesture"** — exactly where someone is looking "is never delivered to the app's process". ([WWDC23 session 10073: Design for spatial input](https://developer.apple.com/videos/play/wwdc2023/10073/))
- **Hover effects are rendered out-of-process**: the system compositor draws the highlight on the focused element itself, so the user gets gaze feedback while the app remains blind. Developers opt elements in declaratively:
  - SwiftUI: `.hoverEffect(...)` modifier ([WWDC23: Meet SwiftUI for spatial computing](https://developer.apple.com/videos/play/wwdc2023/10109/))
  - UIKit: hover styles on views (`UIHoverStyle` / `hoverStyle`) ([WWDC23: Meet UIKit for spatial computing](https://developer.apple.com/videos/play/wwdc2023/111215/))
  - RealityKit: `HoverEffectComponent` on entities ([WWDC23: Build spatial experiences with RealityKit](https://developer.apple.com/videos/play/wwdc2023/10080/)) — exact API-name attributions here are from developer documentation knowledge; the out-of-process rendering claim itself is verified via the WWDC23 session above.
- Safari on visionOS applies the same trick to ordinary web pages: CSS hover/interactive regions get system-rendered highlights without JS-visible `mousemove`/hover events for gaze. (Consistent with Apple's statement below that eye input is withheld from *websites*, not just apps.)

## 2. What a pinch actually delivers to native apps

- On pinch, SwiftUI/RealityKit deliver spatial events (`SpatialEventCollection`, `SpatialTapGesture`, `targetedToEntity(...)`) carrying the hit-tested element/entity and, in unbounded (Full Space) contexts, a **one-shot gaze ray at interaction start**: Unity's PolySpatial docs (which mirror `SpatialEventCollection`) document `startInteractionRayOrigin` / `startInteractionRayDirection` as "the ray origin/direction based on the user's eye gaze… only available when the input occurs", while the continuously-updated property during the drag is `devicePosition` — the **pinch (hand) position, not the eyes**. ([Unity PolySpatial Input docs](https://docs.unity3d.com/Packages/com.unity.polyspatial.visionos@0.4/manual/PolySpatialInput.html), [Apple Dev Forums: "How to track gaze?"](https://developer.apple.com/forums/thread/756703))
- Model: **gaze is revealed only on user activation, as a single ray frozen at gesture start; subsequent motion of the interaction comes from the hand.** This is identical in shape to what Safari exposes to WebXR (§4) — the web behavior is a faithful projection of the native input model.

## 3. Does ANY entitlement expose continuous gaze? No.

- **visionOS Enterprise APIs (WWDC24, visionOS 2)** — the maximum-privilege tier, requiring managed entitlements + license file, in-house/ABM distribution only — comprise exactly six capabilities: main camera access (`com.apple.developer.arkit.main-camera-access.allow`), passthrough in screen capture, spatial barcode/QR scanning, Neural Engine access, object-tracking parameter adjustment, and increased compute headroom. **Eye/gaze data is absent from the list — there is no gaze entitlement at any tier** (verified against the full session transcript). ([WWDC24 session 10139: Introducing enterprise APIs for visionOS](https://developer.apple.com/videos/play/wwdc2024/10139/), [Building spatial experiences for business apps with enterprise APIs](https://developer.apple.com/documentation/visionOS/building-spatial-experiences-for-business-apps-with-enterprise-apis/))
- **ARKit on visionOS** (`ARKitSession` + `DataProvider`s): providers include `WorldTrackingProvider`, `HandTrackingProvider` (permission-gated, full hand-skeleton joints), `PlaneDetectionProvider`, `SceneReconstructionProvider`, `ImageTrackingProvider`. **There is no EyeTrackingProvider or equivalent.** Hands yes, eyes no. ([WWDC23: Meet ARKit for spatial computing](https://developer.apple.com/videos/play/wwdc2023/10082/), [WWDC24: Create enhanced spatial computing experiences with ARKit](https://developer.apple.com/videos/play/wwdc2024/10100/))
- **Side channels / research workarounds:**
  - **GAZEploit** (ACM CCS'24; Wang, Zhan, Shan, Dai, Panoff, Wang): the Persona virtual avatar mirrored the user's real eye movements, so anyone receiving the avatar video (video call, streaming, malicious site) could run gaze estimation on the *rendered eyes* and reconstruct gaze-typed keystrokes — messages, passwords, URLs, passcodes — with **>80% keystroke-inference accuracy across 30 participants**; 15+ top App Store apps were found exposed. Apple reproduced it, assigned **CVE-2024-40865**, and patched in **visionOS 1.3** (Persona eyes suppressed while the virtual keyboard is active). This is the canonical demonstration that gaze leaks through *outputs* even when the input API is sealed. ([arXiv:2409.08122](https://arxiv.org/abs/2409.08122), [ACM DL](https://dl.acm.org/doi/10.1145/3658644.3690285), [project site](https://sites.google.com/view/Gazeploit/); CVE/patch details per project site and press — arXiv abstract itself omits the CVE number)
  - Hover-effect side channels (an app timing/observing its own hover-highlighted content) are precluded by design: the highlight is composited out-of-process, invisible to the app's render loop. UNVERIFIED: no published attack recovering continuous gaze from hover effects on visionOS was found.
  - No jailbreak-based gaze extraction for Vision Pro was found in the public literature as of this research. UNVERIFIED (absence of evidence).

## 4. Safari on visionOS + WebXR: the `transient-pointer` model

### Timeline
- **visionOS 1.0–1.1 / Safari 17.4**: WebXR present but **behind a feature flag** (Settings → Safari → Advanced → Feature Flags); Safari 17.4 added the new natural-input mode. ([WebKit blog: Introducing Natural Input for WebXR in Apple Vision Pro](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/), [AppleInsider how-to](https://appleinsider.com/inside/apple-vision-pro/tips/how-to-enable-webxr-support-on-apple-vision-pro))
- **visionOS 2 / Safari 18 (WWDC24, shipped Sept 2024)**: **WebXR on by default** — `immersive-vr` sessions, **hand tracking as a permission-prompted optional feature**, and `transient-pointer` input all supported without flags. ([WebKit blog: WWDC24 / Safari 18 beta](https://webkit.org/blog/15443/news-from-wwdc24-webkit-in-safari-18-beta/), [UploadVR](https://www.uploadvr.com/visionos-2-apple-vision-pro-webxr/), [Road to VR](https://www.roadtovr.com/visionos-2-webxr-support-vision-pro/))
- **visionOS 26 / Safari 26 (WWDC25)**: WebXR gains **WebGPU rendering** (was WebGL-only); adjacent spatial-web features: HTML `<model>` element (USDZ) by default, spatial/immersive video in `<video>`, Web Backdrop custom environments (preview), and system-level **"Look to Scroll"** (eyes-only scrolling — again a *system* gaze feature that surfaces nothing to page JS). **No gaze-exposure change to WebXR.** ([WebKit blog: WWDC25 / Safari 26 beta](https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/), [WWDC25: What's new for the spatial web](https://developer.apple.com/videos/play/wwdc2025/237/), [WWDC25: What's new in visionOS 26](https://developer.apple.com/videos/play/wwdc2025/317/))

### `transient-pointer` deep dive (the one gaze signal the web gets)
Verified against the WebKit post itself:

- In an immersive session, `session.inputSources` is **empty until the user pinches**. On pinch: a new `XRInputSource` with `targetRayMode: "transient-pointer"` appears; the session fires `inputsourceschange`, then `selectstart`.
- **`targetRaySpace`**: origin between the user's eyes, initially pointing **where the user was looking at gesture start**. Thereafter it is **"updated with the movement of their hand rather than their eyes — a movement of the hand to the left will move that ray to the left as well."** So: one gaze sample per pinch, then hand-relative steering (which is what makes drag interactions work).
- **`gripSpace`**: live position of the pinching fingers — for hand-anchored manipulation (switches, pick-up).
- On release: `select`, `selectend`, then `inputsourceschange` removing the source. The input source exists **only for the duration of the pinch**.
- With hand tracking granted, two persistent `tracked-pointer` hand inputs occupy indices 0–1 (joint data, no select events); transient-pointer inputs appear at indices 2–3 — a known trap for libraries that only watch inputs 0/1.
- ([WebKit blog 15162](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/))

### Spec change
- Apple upstreamed the mode: **immersive-web/webxr PR #1343 "Transient intent addition"** by Ada Rose Cannon (Apple), **merged 2023-10-05**, adding the `transient-pointer` enum to `XRTargetRayMode` — defined for inputs that "don't correspond to physical devices but capture momentary user intent from the operating system", explicitly citing eye-tracking, assistive tech, and BCIs as sources. The PR discussion records the privacy stance verbatim: before engagement, "websites and apps do not know what the user is looking at"; a "gaze-glow" system-rendered-highlight idea (hover effects for WebXR content, via a layers API) was discussed and deferred. ([PR #1343](https://github.com/immersive-web/webxr/pull/1343), [WebXR spec](https://www.w3.org/TR/webxr/), [MDN: targetRayMode](https://developer.mozilla.org/en-US/docs/Web/API/XRInputSource/targetRayMode))

### Library support
- **three.js**: works largely unmodified — mrdoob confirmed the WebXR dragging example ran on Vision Pro with no changes ([tweet](https://x.com/mrdoob/status/1770612966809014650)); the WebKit post notes some examples needed updates where they hard-coded inputs 0/1 (hand-tracking inputs displace transient pointers to 2/3). ([WebKit blog 15162](https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/))
- **pmndrs/xr** (react-three/xr) tracked transient-pointer support explicitly. ([pmndrs/xr issue #312](https://github.com/pmndrs/xr/issues/312))
- Relevant to this repo: vision-home's "only control is the WebXR `select` event" rule is exactly the interaction subset transient-pointer guarantees.

## 5. Accessibility gaze features: system pointers, nothing for web JS

- **iOS 18 / iPadOS 18 "Eye Tracking"** (front-camera-based) drives an on-screen pointer with **Dwell Control** (hold gaze → tap; gaze at screen edges → scroll, including web pages). All processing is on-device. ([Apple Support: Control iPhone with the movement of your eyes](https://support.apple.com/guide/iphone/control-iphone-with-the-movement-of-your-eyes-iph66057d0f6/ios), [AppleInsider](https://appleinsider.com/articles/24/06/13/eye-tracking-lets-you-navigate-ios-18-without-touching-your-iphone))
- **What web content sees**: when a dwell "tap" fires, the page receives ordinary synthesized pointer/click events at the pointer location — indistinguishable from a touch. The continuously-moving gaze pointer itself is a system overlay. **No raw gaze stream reaches Pointer Events or any web API.** The dwell-generated events are functionally activation events, same philosophy as transient-pointer: gaze surfaces only as a discrete, user-committed action. (Event-synthesis specifics are UNVERIFIED at the spec level — no Apple documentation describes AssistiveTouch/Eye Tracking pointer→DOM event mapping — but the absence of any gaze-exposing web API is verifiable: none exists in WebKit feature lists or specs.)
- visionOS likewise has Dwell Control and "Eye Input" accessibility settings; same containment applies. ([Apple Support: Vision Pro privacy/security guide](https://support.apple.com/guide/apple-vision-pro/use-built-in-privacy-and-security-protections-tan9ae59af9/visionos))

## 6. Apple's public privacy rationale

- **Apple Legal, "Eyes, Hands & Privacy"** (canonical statement, quoted exactly): **"Your eye input is not shared with apps, websites, or Apple."** Eye/hand enrollment measurements "do not leave the device, and Apple does not have access to them." Hands, by contrast, are permission-gated: "An app must request your permission to access your hand structure and movements." ([apple.com/legal/privacy/data/en/eyes-hands](https://www.apple.com/legal/privacy/data/en/eyes-hands/))
- **Apple Vision Pro Privacy Overview** (white paper): "Where you look is not shared with apps because the content we look at, and how long we look at it, may reveal our thought process. visionOS processes eye movements at the system level, and doesn't share where you are looking, or your eye input, with apps or websites before you engage with content"; hover effects "are rendered on-device by visionOS and are not shared with the app you are using." ([PDF](https://www.apple.com/privacy/docs/Apple_Vision_Pro_Privacy_Overview.pdf) — document exists at this URL but exceeded fetch limits; quotes corroborated via search-indexed excerpts and [Intego's analysis](https://www.intego.com/mac-security-blog/apple-vision-pros-security-and-privacy-how-good-is-it-really/))
- The stated reasoning is notable for a therapy-app context: Apple treats gaze as **thought-adjacent data** ("may reveal our thought process"), which is why no consent prompt can unlock it — it is architecturally withheld, not policy-withheld.

## 7. Implications for a home vision-therapy web app (vision-home)

- **On Vision Pro, the only gaze signal a web page can ever receive is one ray per pinch** — the `transient-pointer` `targetRaySpace` at `selectstart`, frozen to gaze at gesture onset and hand-steered thereafter. There is no permission, entitlement, flag, or enterprise tier that changes this, native or web.
- **Feasible on Vision Pro**: confirm-at-gaze interactions — "look at the bead and pinch" yields a genuine gaze ray at the moment of confirmation, which can be hit-tested against the target (a real, if sparse, fixation-accuracy datum). This matches vision-home's existing confirm-only design exactly.
- **Not feasible on Vision Pro**: smooth-pursuit gain, fixation stability, saccade latency, vergence angle from binocular gaze, or any continuous per-eye metric. Note the pinch ray is a single **cyclopean** ray (origin between the eyes) — there is no per-eye component, so even per-pinch it carries no vergence information.
- **Contrast with Meta Quest Pro**: Quest Pro exposes continuous, permission-gated eye tracking to native apps (Movement SDK) and gaze research is done there; any WebXR eye-tracking extension for the project's clinical metrics will be Quest-Pro-native or a future Quest-browser WebXR extension — Vision Pro should be scoped as "confirm-only, one gaze sample per select", i.e. the same tier vision-home already targets.
- **Design guidance the platform enforces**: treat each `select` as {timestamp, gaze ray, target hit/miss}; batch these as the session's only gaze measurements; do not attempt polling-rate workarounds (none exist, and GAZEploit-style output side channels are patched surface, not API).

---

## Sources

**Apple primary**
- https://www.apple.com/legal/privacy/data/en/eyes-hands/ — Apple Legal: Eyes, Hands & Privacy (fetched)
- https://www.apple.com/privacy/docs/Apple_Vision_Pro_Privacy_Overview.pdf — Vision Pro Privacy Overview white paper (URL live; content via excerpts)
- https://developer.apple.com/videos/play/wwdc2023/10073/ — WWDC23: Design for spatial input
- https://developer.apple.com/videos/play/wwdc2023/10082/ — WWDC23: Meet ARKit for spatial computing
- https://developer.apple.com/videos/play/wwdc2023/10109/ — WWDC23: Meet SwiftUI for spatial computing
- https://developer.apple.com/videos/play/wwdc2023/111215/ — WWDC23: Meet UIKit for spatial computing
- https://developer.apple.com/videos/play/wwdc2024/10139/ — WWDC24: Introducing enterprise APIs for visionOS (fetched; six APIs, no gaze)
- https://developer.apple.com/videos/play/wwdc2024/10100/ — WWDC24: Create enhanced spatial computing experiences with ARKit
- https://developer.apple.com/videos/play/wwdc2025/237/ — WWDC25: What's new for the spatial web
- https://developer.apple.com/videos/play/wwdc2025/317/ — WWDC25: What's new in visionOS 26
- https://developer.apple.com/documentation/visionOS/building-spatial-experiences-for-business-apps-with-enterprise-apis/ — Enterprise APIs docs
- https://support.apple.com/guide/apple-vision-pro/use-built-in-privacy-and-security-protections-tan9ae59af9/visionos — Vision Pro privacy/security guide
- https://support.apple.com/guide/iphone/control-iphone-with-the-movement-of-your-eyes-iph66057d0f6/ios — iOS Eye Tracking accessibility
- https://developer.apple.com/forums/thread/756703 — Apple Dev Forums: "How to track gaze?"

**WebKit / spec**
- https://webkit.org/blog/15162/introducing-natural-input-for-webxr-in-apple-vision-pro/ — transient-pointer deep dive (fetched)
- https://webkit.org/blog/15443/news-from-wwdc24-webkit-in-safari-18-beta/ — Safari 18: WebXR default-on, hand tracking
- https://webkit.org/blog/16993/news-from-wwdc25-web-technology-coming-this-fall-in-safari-26-beta/ — Safari 26: WebGPU in WebXR
- https://github.com/immersive-web/webxr/pull/1343 — spec PR "Transient intent addition" (fetched; merged 2023-10-05)
- https://www.w3.org/TR/webxr/ — WebXR Device API
- https://developer.mozilla.org/en-US/docs/Web/API/XRInputSource/targetRayMode — MDN targetRayMode

**Research / third-party**
- https://arxiv.org/abs/2409.08122 — GAZEploit paper (fetched)
- https://dl.acm.org/doi/10.1145/3658644.3690285 — GAZEploit at ACM CCS'24
- https://sites.google.com/view/Gazeploit/ — GAZEploit project site (CVE-2024-40865, visionOS 1.3 patch)
- https://docs.unity3d.com/Packages/com.unity.polyspatial.visionos@0.4/manual/PolySpatialInput.html — PolySpatial input (mirrors SpatialEventCollection)
- https://www.uploadvr.com/visionos-2-apple-vision-pro-webxr/ — visionOS 2 WebXR default-on
- https://www.roadtovr.com/visionos-2-webxr-support-vision-pro/ — same
- https://appleinsider.com/inside/apple-vision-pro/tips/how-to-enable-webxr-support-on-apple-vision-pro — visionOS 1 flag procedure
- https://x.com/mrdoob/status/1770612966809014650 — three.js on Vision Pro
- https://github.com/pmndrs/xr/issues/312 — pmndrs/xr transient-pointer support
- https://www.intego.com/mac-security-blog/apple-vision-pros-security-and-privacy-how-good-is-it-really/ — corroborating privacy-overview quotes
- https://appleinsider.com/articles/24/06/13/eye-tracking-lets-you-navigate-ios-18-without-touching-your-iphone — iOS 18 Eye Tracking


---

# Appendix F — OpenXR as a standard; eye extensions across vendors

# OpenXR as a Standard — the Native-Side Counterpart of WebXR

Research notes for a Quest-Pro-oriented eye-tracking extension proposal for WebXR. `XR_EXT_eye_gaze_interaction`, `XR_FB_eye_tracking_social`, and `XR_FB_face_tracking2` are covered in depth elsewhere; here they appear only as reference points.

---

## 1. OpenXR itself: governance, versions, runtimes, conformance

**Governance.** OpenXR is a royalty-free open standard developed by a Working Group under the **Khronos Group** consortium (the body behind Vulkan, OpenGL, glTF). Members contributing to the spec include Meta, Microsoft, HTC, Valve, Varjo, NVIDIA, Qualcomm, Acer and others; the WG is currently chaired by Alfredo Muniz (XEED) ([Khronos OpenXR](https://www.khronos.org/openxr/), [OpenXR 1.1 press release](https://www.khronos.org/news/press/khronos-releases-openxr-1.1-to-further-streamline-cross-platform-xr-development)).

**OpenXR 1.0** shipped in **July 2019**; **OpenXR 1.1** shipped **April 15, 2024**. 1.1's whole purpose was consolidation — folding widely-shipped extensions into core to reduce fragmentation:

- Local Floor reference space (from `XR_EXT_local_floor`)
- **Stereo with Foveated Inset** view configuration (from `XR_VARJO_quad_views`) — note: core OpenXR 1.1 already contains a *foveated-rendering-shaped* view configuration (`XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO_WITH_FOVEATED_INSET`)
- Grip Surface pose (from `XR_EXT_palm_pose`)
- `XrUuid` (from `XR_EXT_uuid`), `xrLocateSpaces` (from `XR_KHR_locate_spaces`)
- 13 new interaction profiles promoted from vendor extensions, plus standard component identifiers (`trigger_curl`, `trigger_slide`, `stylus`, `thumb_resting_surfaces`)

The WG also committed to a more regular release cadence ([press release](https://www.khronos.org/news/press/khronos-releases-openxr-1.1-to-further-streamline-cross-platform-xr-development), [Voices of VR #1385](https://voicesofvr.com/1385-openxr-1-1-release-promotes-extensions-into-core-marks-yearly-release-cycle-for-prominent-xr-industry-open-standard/)). Notably, **eye gaze did not make the 1.1 core cut** — it remains `XR_EXT_eye_gaze_interaction`.

**Runtimes** (the OS-side implementations an app's OpenXR loader binds to):

| Runtime | Notes |
|---|---|
| **Meta Horizon OS runtime** (Quest 2/3/Pro) | Conformant since 2020 (first as "Oculus Quest runtime"); ships the FB/META extension families ([Khronos conformant-implementations press release](https://www.khronos.org/news/press/multiple-conformant-openxr-implementations-ship-bringing-to-life-the-dream-of-portable-xr-applications)) |
| **SteamVR** (Valve) | Desktop runtime; OpenXR support since 2020; extension exposure is partly per-driver |
| **Windows Mixed Reality** (Microsoft) | **Deprecated and removed**: WMR platform components removed starting Windows 11 24H2; 23H2-and-earlier support ends Nov 1, 2026. OpenXR itself is unaffected — only the WMR runtime target died ([Frontier forums summary](https://forums.frontier.co.uk/threads/beware-wmr-support-will-be-gone-with-the-upcoming-windows-11-update-24h2.628407/), [Microsoft Q&A](https://learn.microsoft.com/en-us/answers/questions/5520635/is-microsoft-working-to-correct-the-problem-of-win)). A Microsoft engineer's unofficial "Oasis" driver revives WMR headsets under SteamVR ([windowsforum](https://windowsforum.com/threads/oasis-driver-reviving-windows-mixed-reality-with-native-steamvr-openxr.379293/)) |
| **Monado** (open source, freedesktop.org) | Cross-platform (Linux/Windows/Android) open-source runtime; the reference for experimentation ([monado.dev](https://monado.dev/)) |
| **VDXR** (Virtual Desktop) | Guy Godin's standalone PC runtime for Quest-over-WiFi streaming; notable for exposing tracking extensions the official Meta PC runtime doesn't (see §7) |
| **PICO (ByteDance)** | Conformant on Neo 3 / PICO 4 since 2022 ([Khronos 1.1 press release](https://www.khronos.org/news/press/khronos-releases-openxr-1.1-to-further-streamline-cross-platform-xr-development)) |
| **HTC Vive** (Focus 3/XR Elite, Vive Cosmos PC runtime) | Ships the HTC extension family |
| Others | Varjo, Magic Leap 2, Android XR (Google/Samsung), Snapdragon Spaces |

**Conformance program.** Khronos runs an **Adopters Program**: any implementer (member or not) submits results from the open-source **Conformance Test Suite** ([KhronosGroup/OpenXR-CTS](https://github.com/KhronosGroup/OpenXR-CTS), Apache-2.0) for WG review; approval grants trademark use and coverage under the Khronos IP framework, with conformant products on the public registry ([Adopters Program blog](https://www.khronos.org/blog/openxr-adopters-programs-launched-and-conformance-tests-open-sourced), [CTS usage guide](https://registry.khronos.org/OpenXR/conformance/cts_usage.html)). This is a governance feature WebXR entirely lacks — WebXR has web-platform-tests but no trademark/conformance gate.

---

## 2. The extension mechanism as a standardization model

Naming tiers, per the [OpenXR WG Extension Processes](https://registry.khronos.org/OpenXR/specs/1.0/extprocess.html) and [style guide](https://registry.khronos.org/OpenXR/specs/1.0/styleguide.html):

- **`XR_KHR_*`** — Khronos-ratified; formal WG vote + IP ratification; strongest portability expectation.
- **`XR_EXT_*`** — multi-vendor: designed/supported by two or more registered authors but *not* Khronos-ratified. `XR_EXT_eye_gaze_interaction` sits here — cross-vendor, but a full tier below KHR/core.
- **`XR_<VENDOR>_*`** — single-author vendor extensions: `FB` (Facebook/legacy Meta), `META` (newer Meta), `HTC`, `ML` (Magic Leap), `VARJO`, `BD` (ByteDance/PICO), `ANDROID` (Google Android XR), `MSFT`, `VALVE`, etc.
- **`*X` suffix on the author ID** (e.g. `EXTX`, `KHX`) — experimental/provisional; e.g. `XR_EXTX_overlay` is in the registry today. The registry XML also shows an `EXTX1` (`XR_EXTX1_spatial_discovery_bounds`) — versioned-experimental.

**Promotion pipeline** (explicit in the extension-process doc): a vendor ships `XR_FB_foo` on its own runtime → brings it to the WG → if several vendors agree they respec it as `XR_EXT_foo` → if the WG wants it API-wide it becomes `XR_KHR_foo` or core in the next minor version. OpenXR 1.1 is this pipeline running at full speed (5 extensions + 13 interaction profiles promoted at once).

**Mechanics an app sees:**
- `xrEnumerateInstanceExtensionProperties(NULL, ...)` — enumerate what the runtime offers (name + version), *before* creating an instance.
- `xrCreateInstance` with `XrInstanceCreateInfo::enabledExtensionNames` — extensions are **opt-in at instance creation**; a runtime that doesn't support a requested extension fails with `XR_ERROR_EXTENSION_NOT_PRESENT`. Functionality not enabled simply doesn't exist for that instance.
- System-level capability is then queried per-extension via `xrGetSystemProperties` chained structs (e.g. `XrSystemEyeGazeInteractionPropertiesEXT.supportsEyeGazeInteraction`).

**The parallel to draw for our WebXR extension proposal.** WebXR already mimics this shape, deliberately:
- `navigator.xr.requestSession(mode, { requiredFeatures, optionalFeatures })` **is** `enabledExtensionNames` — features are opt-in strings requested at session creation, and a missing `requiredFeature` fails session creation the way `XR_ERROR_EXTENSION_NOT_PRESENT` fails `xrCreateInstance`.
- WebXR *modules* (hand-input, layers, hit-test, anchors, depth-sensing) are the EXT/KHR tier: specs incubated in the Immersive Web CG (~vendor extension stage), moved to the WG and REC-track (~EXT→KHR promotion).
- The main asymmetry: WebXR has **no equivalent of `xrEnumerateInstanceExtensionProperties`** — deliberately, for fingerprinting reasons. You can't enumerate features; you can only ask and be refused (`isSessionSupported` + feature negotiation). A gaze proposal must live with ask-don't-enumerate.

---

## 3. The OpenXR input model, and why eye gaze is an *interaction profile*

**The model.** OpenXR input is fully action-based:
1. App declares **actions** ("teleport", "aim_pose") grouped in **action sets**.
2. App offers **suggested bindings** per **interaction profile** (`xrSuggestInteractionProfileBindings`) — a profile is a path like `/interaction_profiles/oculus/touch_controller` naming a device *shape* with defined input component paths (`/user/hand/left/input/trigger/value`, …).
3. The **runtime** — not the app — resolves which physical device fills which profile, and may rebind/remap; the app reads abstract action state via `xrSyncActions`/`xrGetActionState*`.

**Eye gaze in that model.** `XR_EXT_eye_gaze_interaction` adds an interaction profile, `/interaction_profiles/ext/eye_gaze_interaction`, valid only for the new top-level user path **`/user/eyes_ext`**, with a single input: `.../input/gaze_ext/pose`. The app binds a *pose action* to it and locates the resulting action space each frame ([XR_EXT_eye_gaze_interaction man page](https://registry.khronos.org/OpenXR/specs/1.0/man/html/XR_EXT_eye_gaze_interaction.html)). Why a profile rather than a data API:
- It reuses the permission/mediation chokepoint: the runtime decides whether/when the app's gaze action is active, can require OS-level permission (Quest's `com.oculus.permission.EYE_TRACKING`), and can filter/degrade.
- It exposes exactly one combined gaze pose — no per-eye vectors, no pupilometry, no raw samples — a deliberately minimized "aiming" signal. (Contrast `XR_FB_eye_tracking_social`, which is an explicit `XrEyeTrackerFB` handle + `xrGetEyeGazesFB` data API for avatar eyes, per-eye, with confidence — covered elsewhere.)
- Latency metadata comes via a chained struct (`XrEyeGazeSampleTimeEXT`), keeping the profile shape intact.

**The WebXR contrast — and convergence.** WebXR's `XRInputSource` model is *runtime-mediated in the same way*: sources appear in `session.inputSources`, each with `targetRayMode` (`gaze` | `tracked-pointer` | `screen` | `transient-pointer`), a `targetRaySpace`, and — key — **`XRInputSource.profiles`: an array of interaction-profile-shaped strings** ("meta-quest-touch-pro", falling back to "generic-trigger-squeeze-thumbstick"). WebXR input sources are essentially interaction profiles already; an eye-gaze input source with a `profiles` entry like `"generic-eye-gaze"` would be the direct translation of `/interaction_profiles/ext/eye_gaze_interaction`. Caution: WebXR's existing `targetRayMode: "gaze"` means **head** gaze (no separate tracking mechanism), and visionOS Safari's `transient-pointer` uses eye gaze *only at pinch time, one frozen ray per pinch* — both are precedents for gaze-shaped input without continuous eye data.

**Registry check (negative finding, verified 2026-07-05).** The [immersive-web/webxr-input-profiles](https://github.com/immersive-web/webxr-input-profiles) registry — the conformance list for `XRInputSource.profiles` strings — contains **no eye-gaze profile of any kind**. Vendor folders: `generic, google, hp, htc, logitech, magicleap, meta, microsoft, oculus, pico, samsung, valve, yvr`; the `generic` folder holds only `generic-button`, `generic-hand*`, `generic-touchpad`, `generic-touchscreen`, `generic-trigger*` variants. The registry [README](https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/registry/README.md)'s "gaze" input category refers to head gaze. A new WebXR eye-gaze capability would therefore also need to mint the first eye profile in this registry — a concrete, tractable deliverable for a proposal.

---

## 4. Complete landscape of eye/gaze-related OpenXR extensions

Verified against the registry source of truth (`specification/registry/xr.xml` in [KhronosGroup/OpenXR-Docs](https://github.com/KhronosGroup/OpenXR-Docs), fetched 2026-07-05). Quest Pro relevance flagged.

**Gaze-pose extensions:**
- **`XR_EXT_eye_gaze_interaction`** (brief — covered elsewhere): the cross-vendor combined-gaze interaction profile. Supported by Meta Horizon OS (**Quest Pro**), Varjo, PICO, Magic Leap 2, Vive, VDXR, Monado, Android XR. The one thing every eye-tracking runtime agrees on.
- **`XR_FB_eye_tracking_social`** (brief — covered elsewhere): per-eye gaze poses + confidence for avatars; **Quest Pro**'s data-API path.
- **`XR_ANDROID_eye_tracking`** (Google, Android XR): full per-eye tracker API — `XrEyeTrackerANDROID` handle, per-eye state (gazing/shut/invalid), coarse vs fine tracking modes. Interesting datapoint: Google's own docs still route *interaction* through `XR_EXT_eye_gaze_interaction` and reserve this API for richer data ([Android XR OpenXR docs](https://developer.android.com/develop/xr/openxr/extensions/XR_ANDROID_eye_tracking)) — i.e. Google independently reproduced the Meta two-tier split (interaction profile for aiming, vendor data API for the rest). Not Quest-relevant, but strong evidence the two-tier pattern is the industry consensus a WebXR design should mirror.
- **Magic Leap**: there is **no `XR_ML_eye_tracker` extension — negative finding**. ML2 exposes gaze via `XR_EXT_eye_gaze_interaction`; the ML-specific piece is **`XR_ML_user_calibration`** (eye-calibration status events: NONE/COARSE/FINE) plus **`XR_ML_facial_expression`** (blendshapes incl. eye-related: eyes_closed, lid_tightener, upper_lid_raiser per side).
- **PICO/ByteDance**: **no registered BD eye-tracking extension** in xr.xml (registered BD family covers body tracking, controllers, spatial sensing, `XR_BD_facial_simulation` — audio-driven face sim). PICO 4 Pro/Enterprise gaze is exposed through `XR_EXT_eye_gaze_interaction`; community docs also describe unregistered proprietary `XR_PICO_eye_tracking` / `XR_PICO_eye_tracker` extensions shipped in Pico OS but never registered with Khronos ([crx's Pico wiki](https://pico.crx.moe/docs/pico-openxr/eye-tracking), [PICO developer docs](https://developer.picoxr.com/document/unity/eye-tracking/)) — UNVERIFIED beyond community documentation, and an instructive example of the vendor tier operating *outside* the registry.

**Eye-adjacent face/expression extensions:**
- **`XR_HTC_facial_tracking`**: two trackers (eye + lip); the eye tracker is **blendshape-based** — 14 eye expressions (`LEFT/RIGHT_BLINK, _WIDE, _SQUEEZE, _DOWN, _UP, _IN, _OUT`) rather than gaze rays. Vive Focus 3 / XR Elite eye-tracker add-ons. Not Quest-relevant.
- **`XR_FB_face_tracking` / `XR_FB_face_tracking2`** (brief — covered elsewhere): FACS blendshapes incl. `EYES_LOOK_{DOWN,UP,LEFT,RIGHT}_{L,R}` — i.e. **gaze direction leaks through face blendshapes**; a WebXR face-tracking proposal can't be treated as gaze-free. **Quest Pro.**
- **`XR_META_face_tracking_visemes`** (META): audio-driven visemes add-on to face tracking2. Quest, gaze-irrelevant but shows the FB→META prefix generation change.
- **`XR_ML_facial_expression`**, **`XR_BD_facial_simulation`**, **`XR_ANDROID_face_tracking`**: the Magic Leap / PICO / Android XR counterparts.

**Foveation extensions:**
- **`XR_FB_foveation`** + **`XR_FB_foveation_configuration`** + **`XR_FB_foveation_vulkan`**: Quest fixed foveated rendering — profile objects (`XrFoveationProfileFB`) applied to swapchains; supports `XR_FOVEATION_DYNAMIC_LEVEL_ENABLED_FB` (perf-driven, not gaze-driven). **Quest (all).**
- **`XR_META_foveation_eye_tracked`**: see §5. **Quest Pro.**
- **`XR_VARJO_foveated_rendering`**: gaze-driven rendering on Varjo headsets — used with `XR_VARJO_quad_views` (two extra high-res inset views that follow gaze); adds `XR_REFERENCE_SPACE_TYPE_COMBINED_EYE_VARJO` (a *reference space that follows the user's combined gaze*, app-visible) and `XrViewLocateFoveatedRenderingVARJO`. Quad views was promoted into OpenXR 1.1 core as the foveated-inset view configuration ([Varjo OpenXR docs](https://developer.varjo.com/docs/openxr/eye-tracking), [Varjo blog](https://varjo.com/blog/dynamic-foveated-variable-shader-rate-with-openxr-toolkit-and-aero-a-k-a-foveated-rendering)). Varjo gaze data itself: `XR_EXT_eye_gaze_interaction`, plus a preview `XR_VARJO_eye_tracking_analytics` in Varjo Base 4.10 — **not present in the Khronos registry xr.xml** (vendor-shipped, unregistered).
- **`XR_HTC_foveation`**: fixed/dynamic foveation modes on Vive standalone.

---

## 5. `XR_META_foveation_eye_tracked` — "gaze used but never exposed"

Meta's eye-tracked foveated rendering (ETFR) extension for **Quest Pro**, layered on the `XR_FB_foveation` framework: the app creates a foveation profile with `XrFoveationEyeTrackedProfileCreateInfoMETA`, and the **runtime/compositor moves the high-resolution foveal region to follow the user's gaze**. The app gets `XrFoveationEyeTrackedStateMETA` (center + a validity bit, `XR_FOVEATION_EYE_TRACKED_STATE_VALID_BIT_META`) for its fragment-density maps — it configures the *effect* of gaze but never receives a gaze ray usable for inference beyond the coarse foveal center. Vulkan-only on Quest ([Meta ETFR docs](https://developers.meta.com/horizon/documentation/unreal/unreal-eye-tracked-foveated-rendering/), [Meta blog](https://developers.meta.com/horizon/blog/save-gpu-with-eye-tracked-foveated-rendering/)).

**Why this matters for the WebXR proposal:** it is the OpenXR-level proof that *gaze-consuming* and *gaze-exposing* capabilities can be separate API surfaces with separate permission weights. WebXR discussions propose exactly this split — e.g. eye-tracked dynamic foveation applied by the UA/compositor with no gaze reaching JS (raised in [immersive-web/proposals#79](https://github.com/immersive-web/proposals/issues/79) and the older [#25](https://github.com/immersive-web/proposals/issues/25); WebXR Layers already has app-set `fixedFoveation`, and engines like Babylon have asked for a gaze-driven center: [BabylonJS#8920](https://github.com/BabylonJS/Babylon.js/issues/8920)). A privacy-tiered WebXR design can cite `XR_META_foveation_eye_tracked` vs `XR_EXT_eye_gaze_interaction` vs `XR_FB_eye_tracking_social` as a shipped three-tier precedent: gaze-never-exposed → single mediated interaction pose → per-eye data with confidence. One caveat worth a footnote: foveation itself is a gaze side-channel — timing/rendering attacks can partially reconstruct gaze from foveated output (EyeSpy, [arXiv 2605.27939](https://arxiv.org/pdf/2605.27939)) — so "never exposed" is an approximation, not an absolute.

---

## 6. WebXR implementations sit directly on OpenXR

- **Chromium**: WebXR's device layer is `device/vr/openxr` — `OpenXrDevice` → `OpenXrRenderLoop` → `OpenXrApiWrapper`, with an `OpenXrExtensionHelper` and per-extension wrapper classes organized by vendor prefix (`XR_EXT_`/`XR_KHR_` in the main directory, vendor extensions in subfolders — e.g. an existing `OpenXrHandTrackerFb` wraps an FB extension for WebXR hand input). Supported platforms: **Windows (D3D) and Android (GLES)** ([device/vr/openxr README](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/openxr/README.md)). The README's own guidance for new input: add an interaction profile to the profile map (preferred) or wrap a vendor extension — i.e. **the exact two implementation routes an eye-gaze input source would take**. (File-level layout covered by another agent.)
- **Meta Quest Browser** is Chromium-based on Horizon OS, sitting on the same runtime that already ships `XR_EXT_eye_gaze_interaction`, `XR_FB_eye_tracking_social`, and `XR_META_foveation_eye_tracked`.
- **Wolvic** (Igalia's open-source successor to Firefox Reality; Gecko flavor + newer Chromium flavor) **uses OpenXR by default on all devices** — Meta, PICO, Huawei, Magic Leap 2 share one OpenXR backend ([Wolvic roadmap/wiki](https://github.com/Igalia/wolvic/wiki/Roadmap), [Igalia/wolvic](https://github.com/Igalia/wolvic)). As an open-source browser already running on Quest Pro hardware, Wolvic is the lowest-friction place to prototype a WebXR eye-gaze bridge without building Chromium.
- **The general point for the proposal:** on Quest Pro, the eye-tracking capability, its permission prompt, its calibration UX, and its conformance-tested runtime implementation **all already exist below the browser**. Adding WebXR eye gaze is not "build eye tracking"; it is "enable one already-shipped OpenXR extension at `xrCreateInstance`, bind one action to `/user/eyes_ext/input/gaze_ext/pose`, and surface it across the Blink boundary as an `XRInputSource` (or new module) with a permission gate."

---

## 7. A real-gaze WebXR testbed on PC, today

**Does desktop Chrome WebXR use OpenXR? Yes.** Chromium added OpenXR as the **default** WebXR backend in **Chromium/Chrome 81** (spring 2020), replacing the vendor-specific WMR/Oculus/OpenVR backends, which were subsequently removed — today `device/vr` contains only the OpenXR backend for Windows/Android ([Chrome hardware support page](https://m-blix.github.io/immersiveweb.dev/chrome-support.html), [device/vr tree](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/), [Igalia testing write-up](https://abhijeetk.github.io/Testing-WebXR-on-Windows/)). The prompt's "~M85" is approximately right for the legacy-backend removal; the OpenXR-by-default switch was **M81** (exact removal milestone of the last legacy backend: UNVERIFIED). Chrome on Windows talks to whatever the system OpenXR runtime is — SteamVR, VDXR, Varjo, Monado.

**The gaze-capable runtime chain already exists:**
- **Quest Pro → Virtual Desktop → VDXR**: VDXR (v1.30+) forwards Quest Pro eye and face tracking to PC and **exposes `XR_EXT_eye_gaze_interaction` to PC OpenXR apps** — explicitly noted as something the official Meta PC (Link) runtime does *not* expose ([mixed-news](https://mixed-news.com/en/virtual-desktop-update-enables-quest-hand-tracking-on-pc-via-vdxr/), [UploadVR](https://www.uploadvr.com/virtual-desktop-now-supports-quest-pro-tongue-tracking/), [Meta forum confirming Link's gap](https://communityforums.atmeta.com/discussions/dev-openxr/xr-ext-eye-gaze-interaction-support-on-pc-over-link-for-quest-pro/1088475)).
- **Monado** implements `XR_EXT_eye_gaze_interaction` (see `OXR_EXTENSION_SUPPORT_EXT_eye_gaze_interaction` in [oxr_extension_support.h](https://monado.pages.freedesktop.org/monado/oxr__extension__support_8h_source.html) and the [changelog](https://monado.pages.freedesktop.org/monado/_c_h_a_n_g_e_l_o_g.html)) — and being open source, it can also *synthesize* gaze (mouse-driven fake eye tracker) for CI-able testing without hardware.
- **Varjo's runtime** fully implements `XR_EXT_eye_gaze_interaction` ([Varjo docs](https://developer.varjo.com/docs/openxr/eye-tracking)); mbucchia's (archived) [OpenXR-Eye-Trackers API layer](https://github.com/mbucchia/OpenXR-Eye-Trackers) similarly retrofitted the EXT onto Quest Pro/PSVR2/Omnicept — API *layers* are another OpenXR mechanism (insertable extension shims) with no WebXR equivalent.

**Assessment:** the missing link is exactly one: **Chromium's `device/vr/openxr` has no code that enables `XR_EXT_eye_gaze_interaction` or creates a gaze input source.** Patch Chromium to (a) add the extension to its requested-extension list, (b) create an `/user/eyes_ext` action + action space, (c) surface it as an extra `XRInputSource` (e.g. `targetRayMode` TBD, `profiles: ["ext-eye-gaze-interaction", "generic-eye-gaze"]`) behind an `optionalFeatures: ["eye-tracking"]` gate — and a Quest Pro over VDXR (or a Varjo/Monado setup) gives **real gaze in real WebXR content on desktop today**. Nobody appears to have done this: **no chromestatus entry and no active crbug for WebXR eye tracking was found (negative finding)**; the standardization discussion lives in [immersive-web/proposals#79](https://github.com/immersive-web/proposals/issues/79) ("Eye Tracking", opened post-Quest-Pro, proposing exactly the browse-OpenXR-bridge with a hand-tracking-style separate permission) and its predecessors [#25](https://github.com/immersive-web/proposals/issues/25) / #70 — none has graduated to a spec draft. (Claim that #79 proposes a separate permission: from issue discussion summaries; exact wording UNVERIFIED against the full thread.)

---

## Sources

- https://www.khronos.org/openxr/
- https://www.khronos.org/news/press/khronos-releases-openxr-1.1-to-further-streamline-cross-platform-xr-development
- https://voicesofvr.com/1385-openxr-1-1-release-promotes-extensions-into-core-marks-yearly-release-cycle-for-prominent-xr-industry-open-standard/
- https://registry.khronos.org/OpenXR/specs/1.0/extprocess.html
- https://registry.khronos.org/OpenXR/specs/1.0/styleguide.html
- https://registry.khronos.org/OpenXR/specs/1.1/html/xrspec.html
- https://registry.khronos.org/OpenXR/specs/1.0/man/html/XR_EXT_eye_gaze_interaction.html
- https://github.com/KhronosGroup/OpenXR-Docs (specification/registry/xr.xml — extension list verified directly)
- https://github.com/KhronosGroup/OpenXR-CTS
- https://www.khronos.org/blog/openxr-adopters-program-launched-and-conformance-tests-open-sourced
- https://registry.khronos.org/OpenXR/conformance/cts_usage.html
- https://www.khronos.org/news/press/multiple-conformant-openxr-implementations-ship-bringing-to-life-the-dream-of-portable-xr-applications
- https://developers.meta.com/horizon/documentation/unreal/unreal-eye-tracked-foveated-rendering/
- https://developers.meta.com/horizon/blog/save-gpu-with-eye-tracked-foveated-rendering/
- https://developer.varjo.com/docs/openxr/eye-tracking
- https://varjo.com/blog/dynamic-foveated-variable-shader-rate-with-openxr-toolkit-and-aero-a-k-a-foveated-rendering
- https://developer.android.com/develop/xr/openxr/extensions/XR_ANDROID_eye_tracking
- https://developer.picoxr.com/document/unity/eye-tracking/
- https://pico.crx.moe/docs/pico-openxr/eye-tracking
- https://github.com/immersive-web/webxr-input-profiles (+ registry contents via GitHub API — verified no eye profile)
- https://github.com/immersive-web/webxr-input-profiles/blob/main/packages/registry/README.md
- https://github.com/immersive-web/proposals/issues/79
- https://github.com/immersive-web/proposals/issues/25
- https://github.com/BabylonJS/Babylon.js/issues/8920
- https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/openxr/README.md
- https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/
- https://m-blix.github.io/immersiveweb.dev/chrome-support.html
- https://abhijeetk.github.io/Testing-WebXR-on-Windows/
- https://github.com/Igalia/wolvic
- https://github.com/Igalia/wolvic/wiki/Roadmap
- https://monado.dev/
- https://monado.pages.freedesktop.org/monado/oxr__extension__support_8h_source.html
- https://monado.pages.freedesktop.org/monado/_c_h_a_n_g_e_l_o_g.html
- https://mixed-news.com/en/virtual-desktop-update-enables-quest-hand-tracking-on-pc-via-vdxr/
- https://www.uploadvr.com/virtual-desktop-now-supports-quest-pro-tongue-tracking/
- https://communityforums.atmeta.com/discussions/dev-openxr/xr-ext-eye-gaze-interaction-support-on-pc-over-link-for-quest-pro/1088475
- https://github.com/mbucchia/OpenXR-Eye-Trackers
- https://forums.frontier.co.uk/threads/beware-wmr-support-will-be-gone-with-the-upcoming-windows-11-update-24h2.628407/
- https://windowsforum.com/threads/oasis-driver-reviving-windows-mixed-reality-with-native-steamvr-openxr.379293/
- https://arxiv.org/pdf/2605.27939 (EyeSpy — foveation as gaze side-channel)


---

# Appendix G — Tobii & the Quest-Pro-as-research-instrument scene

# RESEARCH: Tobii landscape & Quest Pro as an eye-tracking research instrument

Researched 2026-07-05. Web sources fetched/searched directly; Reddit thread recovered in full via the Pullpush archive API (reddit.com and its mirrors block direct fetches).

---

## TOPIC A — Tobii and XR eye tracking

### A1. Is Quest Pro's eye tracking Tobii? — **No public evidence; almost certainly not (in-house)**

- **Negative finding:** Extensive searching (Tobii press releases on corporate.tobii.com / news.cision.com, UploadVR, RoadToVR, mixed-news, Swedish-language queries) found **no announcement, press release, or credible report of a Meta–Tobii agreement in 2022 or since**. The remembered "2022 Meta-Tobii press reports" appear to be a conflation with Tobii's **Sony PSVR2** deal, which followed exactly that news arc in 2022: "in negotiation" (Feb 2022) → deal confirmed (July 2022), expected to be ">10% of Tobii's 2022 revenue" ([UploadVR: Tobii 'In Negotiation' To Supply PSVR2](https://www.uploadvr.com/tobii-psvr2-eye-tracking/), [UploadVR: PSVR 2 Will Use Tobii, Company Confirms](https://www.uploadvr.com/psvr-2-will-use-tobii-eye-tracking-company-confirms/)). If a genuine 2022 Meta-Tobii press item exists, it did not surface in any search — mark the premise **UNVERIFIED**.
- Tobii's own ["device integrations" page](https://www.tobii.com/products/integration/xr-headsets/device-integrations) lists Play For Dream MR, Pimax Crystal, PlayStation VR2, and HTC Vive Pro Eye — **no Meta device**. Tobii publicly claims every design win it can; the omission is meaningful.
- Meta's eye tracking has a documented **in-house lineage**: Facebook/Oculus acquired Danish eye-tracking startup **The Eye Tribe** in December 2016 ([TechCrunch](https://techcrunch.com/2016/12/28/the-eye-tribe-oculus/), [Bloomberg](https://www.bloomberg.com/news/articles/2016-12-28/facebook-acquires-eye-tribe-for-oculus-eye-tracking-software)). Quest Pro's eye/face tracking uses five internal IR sensors exposed only through Meta's own OpenXR extensions ([Meta Quest Pro — Wikipedia](https://en.wikipedia.org/wiki/Meta_Quest_Pro), [Meta help page](https://www.meta.com/help/quest/8107387169303764/)).
- **Bottom line:** whose silicon/algorithms are in Quest Pro has never been formally attributed by either company; the public record points to Meta in-house (Reality Labs + The Eye Tribe heritage), and Tobii's involvement is **unconfirmed and unlikely**.

### A2. Which XR devices carry Tobii

| Device | Tobii? | Notes / source |
|---|---|---|
| PlayStation VR2 (2023) | **Yes, confirmed** | Deal confirmed July 2022; foveated rendering ([UploadVR](https://www.uploadvr.com/psvr-2-will-use-tobii-eye-tracking-company-confirms/)) |
| HTC Vive Pro Eye (2019) | **Yes, confirmed** | Announced CES 2019 ([UploadVR](https://www.uploadvr.com/vive-pro-eye-tobii/), [Tobii page](https://www.tobii.com/products/integration/xr-headsets/device-integrations/htc-vive-pro-eye)) |
| HTC Vive Focus 3 Eye Tracker (add-on, 2022) | UNVERIFIED | HTC aftermarket accessory ([RoadToVR](https://www.roadtovr.com/htc-facial-eye-trackers-vive-focus-3/)); Tobii involvement widely assumed but not confirmed in any source found |
| Pico Neo 2 Eye / Neo 3 Pro Eye | **Yes** | [Tobii's Pico Neo 3 Pro Eye page](https://www.tobii.com/products/integration/xr-headsets/device-integrations/pico-neo-3-pro-eye); Neo 3 Pro Eye is one of only two Ocumen-supported devices |
| HP Reverb G2 Omnicept Edition | **Yes** | "Tobii Spotlight" foveation + pupillometry ([UploadVR interview](https://www.uploadvr.com/hp-tobii-reverb-omnicept-interviews/)) |
| Pimax Crystal | **Yes** | Listed on [Tobii device-integrations](https://www.tobii.com/products/integration/xr-headsets/device-integrations) |
| Play For Dream MR | **Yes** | Listed on Tobii device-integrations; Ocumen-supported |
| Varjo (VR-3/XR-3/XR-4) | **No — in-house** | Varjo develops its own ~200 Hz eye tracking ([WorldViz headset guide](https://www.worldviz.com/post/2021-vr-headset-choices-for-vr-labs)) |
| Meta Quest Pro | **No public attribution** | See A1 |
| Apple Vision Pro | **No — in-house** | (For completeness; Apple never attributes) UNVERIFIED beyond absence of claims |
| (Future) | Tobii + Prophesee partnership for event-camera-based next-gen XR eye tracking ([RoadToVR](https://roadtovr.com/new-tobii-partnership-paves-the-way-for-next-gen-eye-tracking-tech-in-xr-headsets/)) |

### A3. Tobii's developer API surface (prior art for API shape)

**Tier 1 — Tobii XR SDK (Unity, interaction-grade, free):**
- Core call `TobiiXR.GetEyeTrackingData(...)` returns a combined (cyclopean) signal: `GazeRay` (origin + normalized direction + validity), `ConvergenceDistance` (meters) + `ConvergenceDistanceIsValid`, and blink flags — deliberately **no per-eye raw data** at this tier. ([Tobii XR Devzone](https://developer.tobii.com/xr/develop/unity/))
- Ships **G2OM** (Gaze-2-Object-Mapping), a machine-learned gaze-target-selection layer — Tobii's answer to "raw gaze rays are too noisy for direct UI hit-testing" ([G2OM page](https://developer.tobii.com/xr/solutions/tobii-g2om/)).
- Tobii's SDK license also splits **"Interactive Use" vs "Analytical Use"** — storing/analyzing gaze (vs just reacting to it) requires a separate license ([Tobii SDK license](https://www.tobii.com/products/integration/tobii-sdk-license)). UNVERIFIED exact current terms.

**Tier 2 — Tobii Ocumen (research/medical-grade, paid license):**
- Unlocks `TobiiXR.Advanced`: `TobiiXR_AdvancedEyeTrackingData` with `SystemTimestamp`/`DeviceTimestamp` (µs), per-eye `Left`/`Right` of type `TobiiXR_AdvancedPerEyeData` — per-eye `GazeRay`, `IsBlinking`, `PupilDiameter` (mm, "only reliable to measure relative changes"), `PositionGuide` (normalized pupil-vs-optical-axis position), each with validity flags; plus combined `GazeRay` + `ConvergenceDistance` ([Ocumen Advanced API docs](https://developer.tobii.com/xr/ocumen/ocumen-advanced-signals/unity/advanced-api/)).
- Positioning: "raw signals straight from the eye tracker at the lowest possible latency", for "medical diagnosis, academic research, game testing"; **commercial license by contacting Tobii**; supported only on Pico Neo 3 Pro Eye and Play For Dream MR ([Ocumen overview](https://developer.tobii.com/xr/ocumen/overview/), [Tobii Ocumen product page](https://www.tobii.com/products/software/data-analysis-tools/tobii-ocumen)).
- **Key structural takeaway:** the industry leader itself tiers gaze into *interaction gaze* (combined ray + convergence, free, filtered, selection-oriented) vs *research gaze* (per-eye, pupillometry, dual timestamps, unfiltered, license-gated). This mirrors — and legitimizes — any provider design that separates the two.

**Tier 3 — Tobii Pro SDK (screen-based research trackers, free):**
- Bindings: **Python (`tobii_research` pip package), MATLAB/Octave, C, .NET**; Windows/Linux/macOS ([Pro SDK docs](https://developer.tobiipro.com/tobiiprosdk.html), [platforms page](https://developer.tobiipro.com/tobiiprosdk/platform-and-language.html)).
- Streaming model: subscribe to gaze-data callbacks; every sample carries **both a device timestamp (tracker clock) and system timestamp (host clock), in microseconds, with automatic real-time clock synchronization** ([timestamps doc](https://developer.tobiipro.com/commonconcepts/timestamp-and-timing.html)).
- Calibration is a first-class API: `ScreenBasedCalibration`, `enter_calibration_mode()`, normalized 0–1 screen coordinates, per-point collect/compute-and-apply, with the ability to subscribe to gaze during calibration for validation ([calibration doc](https://developer.tobiipro.com/commonconcepts/calibration.html), [Python example](https://developer.tobiipro.com/tobii.research/python/reference/1.7.2.7-alpha-g369155c3/calibration_8py-example.html)).

**Tobii and the web/browser:** **Negative finding — Tobii has never shipped a browser gaze API.** Nothing in the Web platform surfaces Tobii data; Tobii Aware (Windows attention/presence feature) and the old EyeX consumer stack are OS-level only. Community bridges filled the gap — see A4.

### A4. Bridging screen-based Tobii trackers into web pages (prior art for a bridge-provider pattern)

- **[Mirco-Nani/TobiiWeb](https://github.com/Mirco-Nani/TobiiWeb)** — a C++ **local WebSocket server** feeding Tobii EyeX gaze (x,y floats, top-left-origin pixel coords) to local webpages via a small JS client library with a gaze callback. The canonical shape: native SDK process → localhost WebSocket → browser JS.
- **[jspsych/tobii-integration](https://github.com/jspsych/tobii-integration)** (npm: [`@jspsych/extension-tobii`](https://www.npmjs.com/package/@jspsych/extension-tobii)) — official jsPsych extension: browser timeline ↔ **Python WebSocket server (port 8080)** wrapping the Tobii Pro SDK; provides real-time gaze streaming, **calibration/validation control from the browser**, time synchronization, coordinate utilities, and data export. Directly analogous prior art for a "bridge provider" that a web experiment discovers and drives.
- **[Titta](https://github.com/dcnieho/Titta)** ([Python version](https://github.com/dcnieho/Titta_python), [Marcus Nyström's repo](https://github.com/marcus-nystrom/Titta)) — MATLAB/PsychToolbox and Python/PsychoPy interface to Tobii Pro SDK trackers (Spark, Fusion, etc.), with calibration/validation UI and buffered raw streams. Not browser-based, but the de facto academic wrapper; paper: [Niehorster, Andersson & Nyström, Behav Res Methods 2020](https://link.springer.com/article/10.3758/s13428-020-01358-8).
- EyeX-class hardware measured at accuracy <0.6°, precision <0.25°, latency <50 ms, ~55 Hz — "sufficient for some classes of research" ([Gibaldi et al., Behav Res Methods 2017](https://link.springer.com/article/10.3758/s13428-016-0762-9)) — useful calibration for what "consumer interaction tracker" quality means.

---

## TOPIC B — The Reddit thread and Quest Pro as a research eye tracker

### B1. The thread itself

[r/QuestPro: "Using the Quest Pro for eye-tracking research"](https://www.reddit.com/r/QuestPro/comments/1fk0ng9/using_the_quest_pro_for_eyetracking_research/) — posted by u/Working-Wrangler-674, 2024-09-18, score 5. Recovered in full via Pullpush (7 substantive comments; reddit.com blocks direct fetch).

**OP asks:** "I want to use Meta Quest Pro as a tool to create an eye-tracking dataset for U.I/U.X research purposes… observe their eye-gazing. Is it possible… is there any software which can help me create a dataset?"

**All substantive answers (it is a thin thread — no sampling rates, no calibration-validity discussion, no benchmarks were cited):**
- **u/Rave-TZ:** "Unity and meta's SDK. Check out **VStreamer Live** as they make good use of it." (VStreamer Live is a Quest VTuber-streaming app that consumes Quest Pro face/eye tracking — cited as an existence proof, not a research tool. UNVERIFIED beyond the thread.)
- **u/itanite:** Yes it's possible, but "I don't think the software to do this is commercially available, so you may need to write some of your own… feasible for a developer or small team." Also suggests the **PC OpenXR route**: "the OpenXR side of things on the PC side may be a quick shortcut… a lot more 'open' software that could probably be easily modified"; developing on the Quest itself "will probably be more difficult/expensive."
- **u/Dinevir:** "Doable. Use Unity… track and record eye movement… integrate a web browser inside your Unity project" for flat-UI stimuli. Notes he has used **commercial, pricey heat-map libraries**; for pure screen work recommends the **Tobii Eye Tracker** ("it has heatmaps onboard").
- **u/nascasho** (ex-UX-research industry): for websites/app mockups, skip the Quest Pro entirely — a **screen-based Tobii Eye Tracker** gives "much better data and more accurate… much less work than what you're looking to do with the QPro"; mentions Tobii's real-time gaze overlay + screen recording.
- **OP's conclusion:** "the Tobii eye-tracking solutions would be better for this purpose."

**Verdict of the thread:** for 2D UI/UX research, the community steered OP *away* from Quest Pro toward screen-based Tobii; Quest Pro research use = roll-your-own Unity/OpenXR logging.

### B2. Tools/repos in and around the thread (the thread named none directly; the surrounding ecosystem)

- **[Clept0/Unity_QuestPro_EyeTrackingRecorder](https://github.com/Clept0/Unity_QuestPro_EyeTrackingRecorder)** — Unity tool that records and analyzes eye movement on Quest headsets (the "write your own recorder" pattern made concrete).
- **[Andrew Ramsay — quest-pro-gaze-tracking-unity](https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity)** (University of Glasgow GitLab) — Unity gaze-tracking project for Quest Pro research use.
- **[benaclejames/VRCFaceTracking](https://github.com/benaclejames/VRCFaceTracking)** — OSC app bridging eye/face tracking hardware to VRChat avatars; the Quest Pro module ([docs](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro)) turns headset eye/face data into OSC on the PC. An [RFC exists for a standardized raw-tracking OSC interface](https://github.com/benaclejames/VRCFaceTracking/issues/128) covering ALXR/ALVR/VRCFTQuestPro sources.
- **[ALXR module for VRCFaceTracking](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alxr)** — ALXR (OpenXR fork of ALVR) streams Quest Pro eye/face tracking from the standalone headset to a PC client.
- **[WorldViz SightLab VR Pro / Vizard](https://www.worldviz.com/post/harnessing-the-full-spectrum-of-meta-quest-pros-tracking-capabilities-with-vizard-and-sightlab-vr-pro)** — commercial Python research platform with turnkey Quest Pro gaze recording/heatmaps (the "commercial and pretty pricey" category Dinevir alluded to).
- **[Meta Movement SDK eye tracking docs (Unity `OVREyeGaze`)](https://developers.meta.com/horizon/documentation/unity/move-eye-tracking/)** and [OpenXR native equivalent](https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/) — the "Unity and Meta's SDK" answer.
- GitHub topic hub: [meta-quest-pro](https://github.com/topics/meta-quest-pro).

### B3. Academic benchmarks of the Quest Pro eye tracker

- **Wei, Bloemers & Rovira, "A Preliminary Study of the Eye Tracker in the Meta Quest Pro", ACM IMX 2023** ([DOI](https://doi.org/10.1145/3573381.3596467)): headset at 90 Hz; over a ~15° visual field, **accuracy 1.652° head-free (worse — 2.162° — head-restrained), precision 0.699° SD / 0.849° RMS**.
- **Aziz, Lohr, Friedman & Komogortsev (Texas State), "Evaluation of Eye Tracking Signal Quality for Virtual Reality Applications: A Case Study in the Meta Quest Pro"** ([arXiv 2403.07210](https://arxiv.org/html/2403.07210v1)): sampling "**up to 90 Hz**"; **median accuracy ~1.08°** (95th-pct ~2.67°), median precision 0.66–1.08°; 9-point calibration; accuracy degrades in the periphery; **headset slippage badly degrades accuracy (23% failure-to-acquire under slippage)**; "high sample-to-sample instability may necessitate real-time filtering". Data accessed via Meta's public Unity eye-tracking API (cyclopean ray from binocular average).
- **Weidner et al., "A Comparative Study of VR Headsets Regarding Eye Tracking" (IEEE VRW 2024)** — cross-headset comparison including Quest Pro ([PDF](https://florianweidner.de/content/paper/VRW2024-unveilingvariations.pdf)).
- **Validation vs gold-standard tracker + mocap:** [MDPI Information 17(2):143, 2026](https://www.mdpi.com/2078-2489/17/2/143).
- Aggregated topic page ([EmergentMind](https://www.emergentmind.com/topics/meta-quest-pro-eye-tracker)) additionally cites: 93% saccade-detection accuracy (Bukenberger et al. 2025), gaze-biometric EER 1.67% (Raju et al. 2024).
- **Consensus verdict:** Quest Pro delivers ~**1–2° accuracy, sub-1° typical precision, at up to 90 Hz** (gaze is served per rendered frame; Meta publishes no sample-rate spec) — adequate for fixation/dwell/AOI and coarse vergence work, **not** a replacement for 250–1000 Hz research trackers for saccade dynamics or microsaccades. Slippage and per-user variability are the recurring caveats. Meta itself improved accuracy in the v55 firmware ([UploadVR](https://www.uploadvr.com/meta-improved-quest-pro-eye-tracking-accuracy/)).

### B4. How researchers actually export gaze from Quest Pro

1. **On-device Unity logging (dominant pattern):** Unity + Meta XR SDK / Movement SDK `OVREyeGaze` (or the `XR_EXT_eye_gaze_interaction` / `XR_FB_eye_tracking_social` OpenXR extensions natively), sample per frame (≤90 Hz), write CSV/JSON on the headset. Examples: [Clept0 recorder](https://github.com/Clept0/Unity_QuestPro_EyeTrackingRecorder), [Glasgow Unity project](https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity). Requires the user-facing eye-tracking permission; raw eye images are never exposed — Meta's privacy design processes images on-device and exposes only abstracted gaze ([Meta white paper "Building Eye Tracking on Meta Quest Pro Responsibly"](https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper)).
2. **PC streaming via ALXR/ALVR:** run [ALXR](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alxr) on the headset, receive eye/face streams on a PC client — decouples logging from the on-device app.
3. **OSC via VRCFaceTracking:** [VRCFT + Quest Pro module](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro) republishes eye/face parameters as OSC; built for VRChat avatars but repurposable as a generic local data tap ([raw-data OSC RFC](https://github.com/benaclejames/VRCFaceTracking/issues/128)).
4. **Commercial research platforms:** [WorldViz Vizard + SightLab VR Pro](https://www.worldviz.com/post/harnessing-the-full-spectrum-of-meta-quest-pros-tracking-capabilities-with-vizard-and-sightlab-vr-pro) (Python scripting, recording, heatmaps); BIOPAC sells packaged [VR eye-tracking lab systems](https://www.biopac.com/product/vr-eye-tracking-lab/) (Tobii-based headsets).
5. **What does NOT exist:** no Meta first-party gaze recorder/export tool, and **no browser/WebXR access to Quest Pro gaze** — consistent with this project's premise that WebXR exposes no gaze data on any platform.

---

## Sources

- https://www.uploadvr.com/tobii-psvr2-eye-tracking/
- https://www.uploadvr.com/psvr-2-will-use-tobii-eye-tracking-company-confirms/
- https://www.tobii.com/products/integration/xr-headsets/device-integrations
- https://www.tobii.com/products/integration/xr-headsets/device-integrations/htc-vive-pro-eye
- https://www.tobii.com/products/integration/xr-headsets/device-integrations/pico-neo-3-pro-eye
- https://www.uploadvr.com/vive-pro-eye-tobii/
- https://www.roadtovr.com/htc-facial-eye-trackers-vive-focus-3/
- https://www.uploadvr.com/hp-tobii-reverb-omnicept-interviews/
- https://roadtovr.com/new-tobii-partnership-paves-the-way-for-next-gen-eye-tracking-tech-in-xr-headsets/
- https://techcrunch.com/2016/12/28/the-eye-tribe-oculus/
- https://www.bloomberg.com/news/articles/2016-12-28/facebook-acquires-eye-tribe-for-oculus-eye-tracking-software
- https://en.wikipedia.org/wiki/Meta_Quest_Pro
- https://www.meta.com/help/quest/8107387169303764/
- https://developer.tobii.com/xr/ocumen/overview/
- https://developer.tobii.com/xr/ocumen/ocumen-advanced-signals/unity/advanced-api/
- https://www.tobii.com/products/software/data-analysis-tools/tobii-ocumen
- https://developer.tobii.com/xr/solutions/tobii-g2om/
- https://www.tobii.com/products/integration/tobii-sdk-license
- https://developer.tobiipro.com/tobiiprosdk.html
- https://developer.tobiipro.com/commonconcepts/timestamp-and-timing.html
- https://developer.tobiipro.com/commonconcepts/calibration.html
- https://github.com/Mirco-Nani/TobiiWeb
- https://github.com/jspsych/tobii-integration
- https://github.com/dcnieho/Titta / https://github.com/dcnieho/Titta_python
- https://link.springer.com/article/10.3758/s13428-020-01358-8
- https://link.springer.com/article/10.3758/s13428-016-0762-9
- https://www.reddit.com/r/QuestPro/comments/1fk0ng9/using_the_quest_pro_for_eyetracking_research/ (content via api.pullpush.io)
- https://doi.org/10.1145/3573381.3596467
- https://arxiv.org/html/2403.07210v1
- https://florianweidner.de/content/paper/VRW2024-unveilingvariations.pdf
- https://www.mdpi.com/2078-2489/17/2/143
- https://www.emergentmind.com/topics/meta-quest-pro-eye-tracker
- https://www.uploadvr.com/meta-improved-quest-pro-eye-tracking-accuracy/
- https://github.com/Clept0/Unity_QuestPro_EyeTrackingRecorder
- https://git.dcs.gla.ac.uk/adr/quest-pro-gaze-tracking-unity
- https://github.com/benaclejames/VRCFaceTracking / https://github.com/benaclejames/VRCFaceTracking/issues/128
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro / https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro/alxr
- https://developers.meta.com/horizon/documentation/unity/move-eye-tracking/
- https://www.worldviz.com/post/harnessing-the-full-spectrum-of-meta-quest-pros-tracking-capabilities-with-vizard-and-sightlab-vr-pro
- https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper
- https://www.biopac.com/product/vr-eye-tracking-lab/


---

# Appendix H — Distributing a native Quest eye-tracking app

# Distributing a native Quest (Horizon OS) eye-tracking app to a small patient cohort — research notes (July 2026)

## 1. The Meta Horizon Store today (post-App-Lab)

- **August 2024: App Lab was merged into the Meta Horizon Store.** All previously launched App Lab apps — and even those "under development and review" — became publicly searchable in the main store; App Lab no longer exists as a separate section. ([UploadVR: Quest's App Lab Is No More](https://www.uploadvr.com/quest-app-lab-merged-into-meta-horizon-store/), [Meta dev blog: Get Your App Ready for the Meta Horizon Store](https://developers.meta.com/horizon/blog/get-apps-ready-app-lab-meta-horizon-store-meta-quest-developers/))
- **Quality bar:** submissions must meet "basic technical, content, and privacy requirements" (technical review, VRCs, no malware, privacy compliance) but are **no longer rejected on subjective taste/quality grounds** — i.e. the old curated-store gate is gone; the bar is essentially the old App Lab bar. ([UploadVR: Early Access replaces App Lab](https://www.uploadvr.com/meta-horizon-store-app-lab-replaced-by-early-access/))
- **"Early Access" replaced App Lab's positioning:** a label a developer can opt into telling customers the app isn't finalized; reviews are tagged "Early Access review". It's a label, not a separate review track. ([UploadVR](https://www.uploadvr.com/meta-horizon-store-app-lab-replaced-by-early-access/))
- **Developer account requirements:** register a developer organization; **organization verification is mandatory** — for an individual, "Admin Verification" with a government-issued ID ("typically completed within minutes"); for a company, business documents (~48h). "Failing to verify will prevent the organization from publishing, updating apps, or submitting Data Use Checkup recertification." Account security verification requires 2 of: SMS-capable phone, credit/debit card, 2FA app. ([Verify your organization](https://developers.meta.com/horizon/resources/publish-organization-verification/), [Device Setup](https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/))
- **Fees:** no developer-account or submission fee appears anywhere in Meta's docs (unlike Apple/Google); Meta's cut is 30% of paid sales only. **UNVERIFIED as an absolute** (docs are silent rather than explicit), but widely treated as free. ([Financial FAQ](https://developers.meta.com/horizon/faqs/financial-faq/), [Submitting your app](https://developers.meta.com/horizon/resources/publish-submit/))

## 2. Release channels — the likely pilot path (details verified)

Source: [Release Channels](https://developers.meta.com/horizon/resources/publish-release-channels/), [Add users to a release channel](https://developers.meta.com/horizon/resources/publish-release-channels-add-users/), [Meta blog: Using Release Channels to Their Fullest](https://developers.meta.com/horizon/blog/using-release-channels-to-their-fullest/).

- Every app on the developer dashboard gets invite-only **ALPHA, BETA, RC** channels plus the store (production) channel. Channels start empty — not even the developer is in them.
- **Tester limits: 200 per channel by default, expandable to 2,500 on request.** Caveat: requesting the higher limit is permanent per-app and **forces all future Data Use Checkups for that app into manual review**; with a provisional DUC, the raise doesn't take effect until the DUC is manually approved. For a small patient cohort, stay under 200 and avoid this.
- **Invite mechanics:** (a) add tester email addresses (tester gets a confirmation email and stays "pending" until they accept — the email must match their Meta account); (b) **Release Channel invite URLs** — share a subscription link, with automatic approval or per-person manual approval of joiners. Manual-approval URLs fit a clinician-gated patient cohort well.
- **No store review for channel builds:** "Alpha and Beta builds do not require Meta store review before testers can access them" — builds only need to pass automated packaging/upload checks. Review happens only when submitting to the store channel.
- **Works for an unpublished app:** channels function before the app is ever published/approved on the store; this was the classic pre-App-Lab "private beta" path and still is. Testers install the build from their Library like a normal app and get channel updates automatically.
- Testers must be 18+ Meta-account holders and each needs a Quest Pro for your eye-tracking use case (obviously). Patients do **not** need developer accounts or Developer Mode for this path — that's its key advantage over sideloading.

## 3. Sideloading

- **Developer Mode requires the headset owner to be a registered, verified Meta developer**: join/create a developer organization, pass account verification (2 of: phone, card, 2FA), then toggle Developer Mode in the Meta Horizon phone app and accept USB debugging. ([Enable developer mode](https://developers.meta.com/horizon/documentation/android-apps/enable-developer-mode/), [Device Setup](https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/))
- **SideQuest post-merger:** still exists and still works the same way — it's an ADB front-end for Developer-Mode headsets ("Install APK file from folder"; apps appear under Library → Unknown Sources). The App Lab merger removed its role as a *discovery* layer for App Lab links but not its sideloading role. ([UploadVR sideloading guide](https://www.uploadvr.com/sideloading-quest-how-to/))
- **Realism for patients:** a non-technical patient would have to create a Meta developer org (or be added to yours), verify, enable Developer Mode, connect via USB and trust the PC. This is a support burden and arguably against the spirit of developer tooling for end-user distribution. **Release channels are strictly better for patients**; keep sideloading for your own devices and maybe one friendly clinician.

## 4. Enterprise / clinic route

- **Meta Quest for Business was rebranded to Meta Horizon Managed Services (MHMS) on Feb 26, 2025**; new headsets can no longer be enrolled in third-party MDM without a paid MHMS subscription. ([vr-expert](https://vrx.vr-expert.com/meta-horizon-replacing-the-mdm-meta-for-business/), [design4real cost analysis](https://design4real.de/en/vr-new-device-management/))
- **Cost: ~$179.99 per device per year** to Meta for the managed license (third-party MDMs like ManageXR/ArborXR are additional). ([design4real](https://design4real.de/en/vr-new-device-management/), [Meta for Work](https://forwork.meta.com/meta-horizon-managed-solutions/))
- **Private APK deployment is supported**: admins push private apps via Device Manager by APK upload/link or a dedicated business release channel — no store review. ([Meta Horizon Managed Solutions](https://forwork.meta.com/meta-horizon-managed-solutions/), [kognita MHMS guide](https://kognita.eu/easily-manage-a-fleet-of-quest-3-headsets-with-mhms/))
- **Quest Pro is supported** by MHMS (listed alongside Quest 2/3/3S). ([Unbound XR](https://unboundxr.eu/meta-horizon-solutions), [ManageXR supported devices](https://www.managexr.com/supported-devices/meta))
- Fit: right for **clinic-owned loaner headsets** (this is exactly how Luminopia scales via ManageXR — see §6); wrong for patient-owned personal headsets (per-device cost, work-account provisioning wipes the consumer profile).

## 5. Eye tracking requirements

Sources: [Eye Tracking in Movement SDK (native)](https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/), [Data Use Checkup](https://developers.meta.com/horizon/resources/publish-data-use/), [Data Handling Questions](https://developers.meta.com/horizon/resources/data-handling-questions/), [Meta eye-tracking white paper](https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper), [Eye Tracking Privacy Notice](https://www.meta.com/legal/quest/eye-tracking-privacy-notice/).

- **Technical gate:** declare `com.oculus.permission.EYE_TRACKING` in the manifest **and** request it at runtime; the user must also have device-level eye tracking enabled. Without the runtime grant, `xrCreateEyeTrackerFB` fails.
- **Policy gate (Meta's stated requirements for any app using the Eye Tracking API):** a publicly available privacy policy "that clearly explains your collection, use, retention, and processing of data through the Eye Tracking API"; **informed consent** — "clear and comprehensive information about, and consents to, your access to and use of abstracted gaze data prior to collection"; compliance with the Developer Data Use Policy (eye-tracking data is expressly covered "user data" with prohibited practices); Meta reserves the right to monitor use.
- **DUC:** the Data Use Checkup's *platform-feature list* (achievements, avatars, etc.) does **not** list eye tracking, but apps must answer **data handling questions** (initial + annual) covering data types collected — eye-tracking data is one of the disclosed App Privacy data types users see on the store listing. DUC timing: provisional access during development; full DUC review happens **at store submission** and annually thereafter.
- **DUC for release channels vs store:** provisional DUC covers development/testing distribution; nothing in the docs requires an approved DUC before alpha/beta channel distribution at the default 200-tester limit (raising to 2,500 is what triggers mandatory manual DUC review). **Partially UNVERIFIED** — the docs don't state an explicit "no DUC needed for channels" rule; treat as: fill in the DUC honestly early, expect real scrutiny only at store submission or limit raise.
- **Sideloaded dev builds:** eye tracking works with **no Meta approval at all** — the manifest declaration plus the user's runtime grant is sufficient; the OS permission toggle (Settings → Apps → Permissions → Eye Tracking) applies to Unknown Sources apps the same as store apps. Real-world proof: the sideloaded VRCFaceTracking Quest Pro companion app consumes eye/face tracking. ([VRCFaceTracking Quest Pro docs](https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro), [Quest permission help page](https://www.meta.com/help/quest/337925588963509/))
- Presumably the same applies to release-channel builds (they're the same APK, permission granted by the tester at runtime) — consistent with the "no store review for alpha/beta" rule. **UNVERIFIED as an explicit Meta statement.**

## 6. Health/medical app policy and prior art

- **Horizon Store content guidelines restrict medical claims**: content making "health-related claims... diagnosis, mitigation, cure, or treatment of a disease or medical condition; or claims that the devices, content, or software are medical devices" is restricted (allowed exceptions for clearly educational/documentary/scientific content). A store listing for a "vision therapy" app must word its description carefully — "training/exercise routine prescribed by your eye-care professional" rather than "treats convergence insufficiency". ([Content Guidelines](https://developers.meta.com/horizon/policy/content-guidelines/), [App policies](https://developers.meta.com/horizon/policy/app-policies/))
- **Precedent — health apps do ship on the store:** XRHealth has multiple listed Quest store apps (e.g. [XRHealth Connect](https://www.meta.com/experiences/xrhealth-connect-by-foretell-reality/7027913133988459/), [XRHealth Mental Health Space](https://www.meta.com/experiences/xrhealth-mental-health-space/4649810625070223/)), with regulatory positioning handled on their own site ([XRHealth regulatory info](https://www.xr.health/us/regulatory-information/)).
- **Luminopia** (FDA-authorized prescription amblyopia therapy): prescription-only, fulfilled through a partner pharmacy (CoAssist) with 30-day prescriptions; on the device side they scale headset fleets via **ManageXR MDM** — the enterprise route, not the consumer store. ([Luminopia patients page](https://www.luminopia.com/parents-and-patients), [ManageXR customer story](https://www.managexr.com/customer-stories/luminopia-scales-fda-approved-vr-eye-treatment-in-healthcare))
- **Vivid Vision (directly relevant vergence-therapy prior art):**
  - Two products: **Vivid Vision Clinical** (in-office, PC-VR headsets in the clinic) and **Vivid Vision Home** (patient's own headset), only available through an eye-care provider who customizes settings and schedules re-evaluations. ([seevividly.com home setup](https://www.seevividly.com/home/set_up), [provider description](https://www.eyesontherapy.com/professionals/healthcare-providers/vivid-vision-for-amblyopia-and-strabismus.html))
  - **Home distribution mechanism on Quest: the app is NOT findable on the store.** The patient's provider issues a welcome email; the patient logs into their Vivid Vision account to get a **Meta Store redeem code** and "enter[s] this code in the Meta Horizon app on your mobile device to download Vivid Vision Home". I.e. a hidden/keys-only store app plus provider-issued activation code inside the app for clinical configuration. ([Vivid Vision support: can't find app on store](https://seevividly.zendesk.com/hc/en-us/articles/360042786034-I-am-unable-to-locate-the-Vivid-Vision-Home-app-on-the-Oculus-store-to-download-Is-there-a-link-to-the-app-anywhere), [setup flow](https://www.seevividly.com/home/set_up))
  - They also shipped a **pre-installed dedicated headset** with DPVR (P1) to sidestep store distribution entirely, and on Viveport for PC. ([DPVR partnership](https://www.dpvr.com/en/vivid-vision-uses-dpvr-vr-headsets-for-treating-lazy-eye/), [Viveport listing](https://www.viveport.com/apps/8fbb44bf-2aa0-4536-b19c-83987ce57be0))
  - Takeaway: the established model for a clinician-gated home vision-therapy app on Quest is **store-reviewed app + gated distribution (redeem codes / unlisted) + provider activation code in-app** — with release channels being today's lighter-weight equivalent for a pilot. (Note: developers can generate promo/redeem keys from the dashboard for store apps; whether a *fully unlisted* keys-only listing is still offered post-merger is **UNVERIFIED** — the 2024 merger made "released" App Lab apps searchable.)

## 7. WebXR vs native: the PWA option (and its ceiling)

- Meta actively supports **packaging WebXR apps as PWAs and submitting them to the Horizon Store**: package with Bubblewrap into an APK using **Trusted Web Activity**; "users can download PWAs from the Horizon Store just like any other app"; same store policies/VRCs apply; Digital Goods API even enables store IAP. ([PWA overview](https://developers.meta.com/horizon/documentation/web/pwa-overview/), [WebXR PWAs](https://developers.meta.com/horizon/documentation/web/pwa-webxr/), [Submitting your PWA](https://developers.meta.com/horizon/documentation/web/pwa-submit-app/), [UploadVR: WebXR store apps get IAP](https://www.uploadvr.com/webxr-apps-on-quest-meta-horizon-store-can-now-use-in-app-payments/))
- **A PWA is the browser runtime in a wrapper**: it "share[s] the same web rendering engine" as the Quest Browser and is limited to web APIs (WebXR, WebRTC, IndexedDB, Digital Goods...). It gets **no native SDK capabilities — no eye tracking** — because WebXR on Quest exposes no gaze data. Confirmed by the PWA docs describing capabilities purely as browser APIs; no eye-tracking web API exists on the platform. ([PWA overview](https://developers.meta.com/horizon/documentation/web/pwa-overview/))
- **Implication for this project:** the existing vision-home WebXR app could be store-packaged as a PWA for discoverability/installability, but the eye-tracking clinical app must be native (or Unity/Unreal/OpenXR) — the asymmetry is real and permanent under current platform rules.

## Recommended reading of the landscape for this project

1. **Pilot (small patient cohort, patient-owned Quest Pros):** create verified developer org (free, ID check) → create app on dashboard → complete DUC/data-handling honestly (eye-tracking data, privacy policy URL, consent flow) → upload APK to **ALPHA channel** (no store review) → invite patients by email or a manual-approval channel URL (≤200). Patients install from Library; no developer accounts needed.
2. **Clinic-owned loaners:** MHMS at ~$180/device/year with private-APK push (Luminopia's model via ManageXR).
3. **Scale/home:** store submission with Early Access label if desired; medical-claims-safe listing copy; Vivid Vision's redeem-code + provider-activation-code pattern is the proven gating model.
4. **Sideloading:** dev-only; eye tracking works without any Meta approval on Developer Mode devices, but it is unrealistic for patients.

## Sources

- https://www.uploadvr.com/quest-app-lab-merged-into-meta-horizon-store/
- https://www.uploadvr.com/meta-horizon-store-app-lab-replaced-by-early-access/
- https://developers.meta.com/horizon/blog/get-apps-ready-app-lab-meta-horizon-store-meta-quest-developers/
- https://developers.meta.com/horizon/resources/publish-release-channels/
- https://developers.meta.com/horizon/resources/publish-release-channels-add-users/
- https://developers.meta.com/horizon/blog/using-release-channels-to-their-fullest/
- https://developers.meta.com/horizon/resources/publish-organization-verification/
- https://developers.meta.com/horizon/documentation/android-apps/enable-developer-mode/
- https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/
- https://www.uploadvr.com/sideloading-quest-how-to/
- https://vrx.vr-expert.com/meta-horizon-replacing-the-mdm-meta-for-business/
- https://design4real.de/en/vr-new-device-management/
- https://forwork.meta.com/meta-horizon-managed-solutions/
- https://www.managexr.com/supported-devices/meta
- https://developers.meta.com/horizon/documentation/native/android/move-eye-tracking/
- https://developers.meta.com/horizon/resources/publish-data-use/
- https://developers.meta.com/horizon/resources/data-handling-questions/
- https://securecdn.oculus.com/sr/meta-quest-pro-eye-tracking-white-paper
- https://www.meta.com/legal/quest/eye-tracking-privacy-notice/
- https://www.meta.com/help/quest/337925588963509/
- https://docs.vrcft.io/docs/hardware/vr/meta/quest-pro
- https://developers.meta.com/horizon/policy/content-guidelines/
- https://developers.meta.com/horizon/policy/app-policies/
- https://www.luminopia.com/parents-and-patients
- https://www.managexr.com/customer-stories/luminopia-scales-fda-approved-vr-eye-treatment-in-healthcare
- https://www.xr.health/us/regulatory-information/
- https://www.meta.com/experiences/xrhealth-connect-by-foretell-reality/7027913133988459/
- https://www.seevividly.com/home/set_up
- https://seevividly.zendesk.com/hc/en-us/articles/360042786034-I-am-unable-to-locate-the-Vivid-Vision-Home-app-on-the-Oculus-store-to-download-Is-there-a-link-to-the-app-anywhere
- https://www.dpvr.com/en/vivid-vision-uses-dpvr-vr-headsets-for-treating-lazy-eye/
- https://www.viveport.com/apps/8fbb44bf-2aa0-4536-b19c-83987ce57be0
- https://developers.meta.com/horizon/documentation/web/pwa-overview/
- https://developers.meta.com/horizon/documentation/web/pwa-submit-app/
- https://www.uploadvr.com/webxr-apps-on-quest-meta-horizon-store-can-now-use-in-app-payments/
- https://developers.meta.com/horizon/faqs/financial-faq/
