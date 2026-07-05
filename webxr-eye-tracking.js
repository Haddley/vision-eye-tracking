// WebXR Eye Tracking extension (Quest Pro profile) - a JS shim that adds an "eye-tracking"
// feature to WebXR the way a browser would, modeled on OpenXR XR_EXT_eye_gaze_interaction
// (the extension the Quest Pro runtime actually implements) mapped into WebXR idiom (the
// Hand Input module's per-frame-query style). See RESEARCH.md for the full design rationale.
//
// No shipping headset browser exposes eye gaze to WebXR today (Quest Browser included), so the
// shim is provider-based:
//   - "bridge"    - live gaze streamed over WebSocket from a native process that reads
//                   XR_EXT_eye_gaze_interaction (protocol in RESEARCH.md). NOT possible on
//                   standalone Quest (eye data only flows to the foreground OpenXR app -
//                   verified, see RESEARCH.md); real topologies are PC-side: a desktop browser
//                   plus a local gaze server, or Quest Pro streaming eyes to a PC via ALVR /
//                   Virtual Desktop with an OSC-to-WebSocket hop.
//   - "simulated" - head-forward gaze with a small fixational-jitter model. Lets the app run
//                   everywhere today; NEVER clinically meaningful, and every sample says so.
// A future browser implementation (e.g. a patched Wolvic/Chromium) would replace this file
// outright: the app only ever talks to the API surface below.
//
// API surface (what a real implementation would expose):
//   installWebXREyeTracking(options)   - patch navigator.xr + XRFrame; call before requestSession
//   session feature descriptor         - 'eye-tracking' in optional/requiredFeatures
//   XRFrame.getEyeGazes(baseSpace) ->  - null, or:
//       { transform: XRRigidTransform,     gaze pose in baseSpace; -Z is the gaze direction,
//                                          origin between the eyes (OpenXR gaze-space convention)
//         origin: {x,y,z},                 convenience: transform position
//         direction: {x,y,z},              convenience: unit -Z of transform
//         confidence: 0..1,
//         sampleTime: DOMHighResTimeStamp,
//         provider: 'bridge'|'simulated',
//         left: null, right: null }        reserved for XR_FB_eye_tracking_social per-eye data

const FEATURE = 'eye-tracking';

// ---------- tiny quaternion/vector math (avoid importing three.js into the shim) ---------------

function quatMul(a, b) {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

function quatRotate(q, v) {
  // v' = q * (v,0) * q^-1, expanded
  const uvx = q.y * v.z - q.z * v.y, uvy = q.z * v.x - q.x * v.z, uvz = q.x * v.y - q.y * v.x;
  const uuvx = q.y * uvz - q.z * uvy, uuvy = q.z * uvx - q.x * uvz, uuvz = q.x * uvy - q.y * uvx;
  return {
    x: v.x + 2 * (q.w * uvx + uuvx),
    y: v.y + 2 * (q.w * uvy + uuvy),
    z: v.z + 2 * (q.w * uvz + uuvz),
  };
}

function quatFromYawPitch(yaw, pitch) {
  // yaw about +Y then pitch about +X (small angles; order barely matters at jitter scale)
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  return quatMul({ x: 0, y: sy, z: 0, w: cy }, { x: sp, y: 0, z: 0, w: cp });
}

// ---------- providers (both report gaze as a pose in the session's *viewer* space) -------------

// Fixational-eye-movement flavored jitter around head-forward: an Ornstein-Uhlenbeck drift
// (~0.3 deg) plus occasional microsaccade jumps. Purely so downstream smoothing/metrics code
// exercises realistic noise - the "gaze" is still just the head axis.
class SimulatedProvider {
  constructor() {
    this.name = 'simulated';
    this.yaw = 0; this.pitch = 0;
    this.last = 0;
    this.nextMicrosaccade = 0;
  }
  sample(time) {
    const dt = Math.min(0.1, this.last ? (time - this.last) / 1000 : 0.016);
    this.last = time;
    const drift = 0.006, pull = 3;
    this.yaw += (-this.yaw * pull + (Math.random() - 0.5) * drift * 60) * dt;
    this.pitch += (-this.pitch * pull + (Math.random() - 0.5) * drift * 60) * dt;
    if (time > this.nextMicrosaccade) {
      this.nextMicrosaccade = time + 400 + Math.random() * 1200;
      this.yaw += (Math.random() - 0.5) * 0.01;
      this.pitch += (Math.random() - 0.5) * 0.01;
    }
    return {
      position: { x: 0, y: 0, z: 0 },
      orientation: quatFromYawPitch(this.yaw, this.pitch),
      confidence: 1,
      sampleTime: time,
    };
  }
  close() {}
}

// Live gaze from a companion native app over WebSocket. Wire format (JSON, one object per
// message, sent every native frame - see RESEARCH.md "Companion bridge protocol"):
//   { "t": <ms>, "origin": [x,y,z], "orientation": [x,y,z,w], "confidence": 0..1 }
// with the pose expressed relative to OpenXR VIEW space, which coincides with WebXR viewer
// space (both: origin between the eyes, -Z forward, +Y up, meters).
class BridgeProvider {
  constructor(url, onEvent) {
    this.name = 'bridge';
    this.url = url;
    this.onEvent = onEvent || (() => {});
    this.latest = null;
    this.receivedAt = 0;
    this.closed = false;
    this.connect();
  }
  connect() {
    if (this.closed) return;
    try { this.ws = new WebSocket(this.url); }
    catch (e) { this.onEvent(`bridge socket error: ${e.message}`); return; }
    this.ws.onopen = () => this.onEvent('bridge connected');
    this.ws.onmessage = ev => {
      try {
        const m = JSON.parse(ev.data);
        this.latest = {
          position: { x: m.origin[0], y: m.origin[1], z: m.origin[2] },
          orientation: { x: m.orientation[0], y: m.orientation[1], z: m.orientation[2], w: m.orientation[3] },
          confidence: m.confidence ?? 1,
          sampleTime: m.t,
        };
        this.receivedAt = performance.now();
      } catch { /* malformed frame - keep the previous sample */ }
    };
    this.ws.onclose = () => {
      this.onEvent('bridge disconnected');
      if (!this.closed) setTimeout(() => this.connect(), 3000);
    };
    this.ws.onerror = () => {}; // onclose follows and handles retry
  }
  sample() {
    // Stale data is worse than no data: a frozen gaze ray silently corrupts every metric.
    if (!this.latest || performance.now() - this.receivedAt > 200) return null;
    return this.latest;
  }
  close() { this.closed = true; this.ws?.close(); }
}

// ---------- the extension install --------------------------------------------------------------

const trackers = new WeakMap(); // XRSession -> { provider, viewerSpace }
let installed = false;

export function isInstalled() { return installed; }

// options: { provider: 'auto'|'simulated'|'bridge', wsUrl, onEvent(message) }
// Call once, before any requestSession. Idempotent by refusal: second call throws.
export function installWebXREyeTracking(options = {}) {
  if (installed) throw new Error('webxr-eye-tracking already installed');
  if (!('xr' in navigator) || typeof XRFrame === 'undefined') return false;
  installed = true;
  const onEvent = options.onEvent || (() => {});

  function makeProvider() {
    const kind = options.provider || 'auto';
    if (kind === 'bridge' || (kind === 'auto' && options.wsUrl)) {
      if (!options.wsUrl) throw new Error('bridge provider needs wsUrl');
      return new BridgeProvider(options.wsUrl, onEvent);
    }
    return new SimulatedProvider();
  }

  const nativeRequestSession = navigator.xr.requestSession.bind(navigator.xr);
  navigator.xr.requestSession = async function (mode, init = {}) {
    // Strip our descriptor before the native call: an unknown *required* feature would make
    // the browser reject the session, and unknown optional features draw console warnings.
    const required = init.requiredFeatures || [];
    const optional = init.optionalFeatures || [];
    const wanted = required.includes(FEATURE) || optional.includes(FEATURE);
    const cleaned = {
      ...init,
      requiredFeatures: required.filter(f => f !== FEATURE),
      optionalFeatures: optional.filter(f => f !== FEATURE),
    };
    const session = await nativeRequestSession(mode, cleaned);
    if (wanted) {
      const provider = makeProvider();
      const viewerSpace = await session.requestReferenceSpace('viewer');
      trackers.set(session, { provider, viewerSpace });
      session.addEventListener('end', () => { provider.close(); trackers.delete(session); });
      onEvent(`eye-tracking feature granted (provider: ${provider.name})`);
    }
    return session;
  };

  XRFrame.prototype.getEyeGazes = function (baseSpace) {
    const tracker = trackers.get(this.session);
    if (!tracker) return null;
    const s = tracker.provider.sample(performance.now());
    if (!s) return null;
    // Compose: gaze-in-base = viewer-in-base * gaze-in-viewer.
    const viewerPose = this.getPose(tracker.viewerSpace, baseSpace);
    if (!viewerPose) return null;
    const vp = viewerPose.transform.position, vq = viewerPose.transform.orientation;
    const rotated = quatRotate(vq, s.position);
    const position = { x: vp.x + rotated.x, y: vp.y + rotated.y, z: vp.z + rotated.z, w: 1 };
    const orientation = quatMul(vq, s.orientation);
    const transform = new XRRigidTransform(position, orientation);
    const direction = quatRotate(orientation, { x: 0, y: 0, z: -1 });
    return {
      transform,
      origin: { x: position.x, y: position.y, z: position.z },
      direction,
      confidence: s.confidence,
      sampleTime: s.sampleTime,
      provider: tracker.provider.name,
      left: null,  // reserved: XR_FB_eye_tracking_social per-eye poses
      right: null,
    };
  };

  return true;
}
