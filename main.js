// Vision Eye Tracking - WebXR floating-bead gaze-target trainer, sibling of Vision Home
// (~/code/vision-home) and of the native Quest Pro "Vision" app. Vision Home carries the
// confirm-only activities because WebXR exposes no gaze; THIS project is the other half of the
// experiment: a proposed "eye-tracking" WebXR extension (webxr-eye-tracking.js, design in
// RESEARCH.md) and a patient app built against it, so the day a browser ships real gaze the app
// already exists. Until then the extension shim runs on simulated (head-forward) gaze or on live
// gaze bridged from a companion native app.
//
// Shared house rules from Vision Home still apply here:
//  - the patient's only control is the WebXR "select" event (trigger / pinch);
//  - no speechSynthesis (broken on Quest Browser) - this app uses an in-VR text panel instead of
//    voice because, unlike vergence work, these exercises don't require fused binocular focus
//    while reading the instructions;
//  - settings and records live in localStorage only; download is the only way data leaves;
//  - a timeout / bound reached is a finding, never an error.

import * as THREE from './lib/three.module.js';
import { installWebXREyeTracking } from './webxr-eye-tracking.js';

// ---------- records (same human-readable JSON shape family as Vision Home / the clinic app) ----

const RECORDS_KEY = 'visionEyeTrackingRecords';

function loadRecords() {
  try { return JSON.parse(localStorage.getItem(RECORDS_KEY)) ?? []; }
  catch { return []; }
}

function saveRecord(record) {
  const records = loadRecords();
  records.push(record);
  localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  renderRecordsTable();
}

function renderRecordsTable() {
  const tbody = document.querySelector('#recordsTable tbody');
  tbody.innerHTML = '';
  for (const record of loadRecords().slice().reverse()) {
    const row = document.createElement('tr');
    const date = new Date(record.startedUtc);
    const summary = record.results.map(r => r.summary).join(' | ') || '(no activities)';
    row.innerHTML = `<td>${date.toLocaleDateString()} ${date.toLocaleTimeString([], { timeStyle: 'short' })}</td>` +
      `<td>${record.gazeProvider}</td><td>${summary}</td>`;
    tbody.appendChild(row);
  }
}

document.getElementById('downloadBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(loadRecords(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `vision-eye-tracking-records-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

renderRecordsTable();

// ---------- settings ---------------------------------------------------------------------------

const SETTINGS_KEY = 'visionEyeTrackingSettings';
const settingsFields = ['patientName', 'gazeProvider', 'bridgeUrl', 'showGazeCursor',
  'actFixation', 'actPursuit', 'actSaccades'];

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {}; } catch {}
  for (const id of settingsFields) {
    const el = document.getElementById(id);
    if (!(id in saved)) continue;
    if (el.type === 'checkbox') el.checked = saved[id];
    else el.value = saved[id];
  }
}

function persistSettings() {
  const out = {};
  for (const id of settingsFields) {
    const el = document.getElementById(id);
    out[id] = el.type === 'checkbox' ? el.checked : el.value;
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(out));
}

loadSettings();
settingsFields.forEach(id => document.getElementById(id).addEventListener('change', persistSettings));

if (!('xr' in navigator)) {
  document.getElementById('unsupported').style.display = 'block';
  document.getElementById('startBtn').disabled = true;
}

// ---------- shared state between the routine (async), render loop, and select handler ----------

const state = {
  selected: false,   // set by the select handler, consumed by waitForSelect
  collector: null,   // active per-frame gaze sample collector { targetObject, samples[] }
};

// ---------- bead target (geometry reused verbatim from Vision Home) ----------------------------

// A real bead is a sphere with a cylindrical hole drilled through it. Lathe a profile that
// runs down the hole wall and back over the sphere surface, then rotate the geometry so the
// hole axis lies along Z. Here the bead floats free (no string), but keeping the drilled hole
// keeps it visually identical to the Brock-string beads the patient already knows.
function makeBeadGeometry(radius, holeRadius) {
  const rimAngle = Math.asin(holeRadius / radius);
  const rimY = Math.cos(rimAngle) * radius;
  const points = [new THREE.Vector2(holeRadius, rimY), new THREE.Vector2(holeRadius, -rimY)];
  const arcSteps = 24;
  for (let i = 0; i <= arcSteps; i++) {
    const phi = (Math.PI - rimAngle) - (i / arcSteps) * (Math.PI - 2 * rimAngle);
    points.push(new THREE.Vector2(Math.sin(phi) * radius, Math.cos(phi) * radius));
  }
  const geometry = new THREE.LatheGeometry(points, 32);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

// ---------- session ----------------------------------------------------------------------------

async function runSession() {
  const patientName = document.getElementById('patientName').value.trim() || 'patient';
  const providerChoice = document.getElementById('gazeProvider').value;
  const bridgeUrl = document.getElementById('bridgeUrl').value.trim();
  const showGazeCursor = document.getElementById('showGazeCursor').checked;

  const selectedActivities = settingsFields.filter(id =>
    id.startsWith('act') && document.getElementById(id).checked);
  if (selectedActivities.length === 0) {
    alert('Tick at least one exercise before starting.');
    return;
  }
  if (providerChoice === 'bridge' && !bridgeUrl) {
    alert('The bridge provider needs the companion app WebSocket URL.');
    return;
  }

  const record = {
    app: 'vision-eye-tracking',
    patientName,
    gazeProvider: 'pending', // set below once the extension picks a provider
    startedUtc: new Date().toISOString(),
    durationSeconds: 0,
    results: [],
    events: [],
  };
  const startedAt = performance.now();
  const logEvent = message => record.events.push(`${new Date().toISOString()} ${message}`);

  // The extension must be installed before requestSession so it can see the feature descriptor.
  installWebXREyeTracking({
    provider: providerChoice,
    wsUrl: providerChoice === 'simulated' ? undefined : (bridgeUrl || undefined),
    onEvent: logEvent,
  });

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.xr.enabled = true;
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d12);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.2));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  keyLight.position.set(0.5, 1, 0.6);
  scene.add(keyLight);

  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 50);
  scene.add(camera);

  const grid = new THREE.GridHelper(10, 20, 0x223044, 0x18202e);
  grid.position.y = -1.4;
  scene.add(grid);

  // --- the exercise frame: world-anchored at the patient's head pose when each exercise starts
  // (position + yaw only, so the targets sit level in front of them). World-anchored, NOT
  // camera-parented like the Brock string: eye-movement targets must hold still while the head
  // moves, or pursuit/fixation metrics measure the head instead of the eyes.
  const targetFrame = new THREE.Group();
  scene.add(targetFrame);
  const TARGET_DISTANCE = 1.0; // meters; ~optometric near-to-mid working distance in VR

  function placeTargetFrame() {
    camera.getWorldPosition(targetFrame.position);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
    targetFrame.rotation.set(0, Math.atan2(-fwd.x, -fwd.z) + Math.PI, 0);
  }

  // The bead: same 22mm drilled bead as the Brock string, floating at 1m. Angular positions are
  // set in degrees and mapped onto the 1m plane (x = tan(az), y = tan(el)).
  const bead = new THREE.Mesh(
    makeBeadGeometry(0.011, 0.002),
    new THREE.MeshStandardMaterial({ color: 0xd93025, roughness: 0.35, side: THREE.DoubleSide }));
  bead.visible = false;
  targetFrame.add(bead);

  function setBeadAngles(azimuthDeg, elevationDeg) {
    bead.position.set(
      Math.tan(THREE.MathUtils.degToRad(azimuthDeg)) * TARGET_DISTANCE,
      Math.tan(THREE.MathUtils.degToRad(elevationDeg)) * TARGET_DISTANCE,
      -TARGET_DISTANCE);
  }

  // Gaze cursor: a faint dot where the extension says the patient is looking, projected to the
  // target distance. Ground truth that the gaze code path is live (Vision Home's magenta-prism-
  // dot lesson) - but optional, because a visible cursor can induce chasing during exercises.
  const gazeCursor = new THREE.Mesh(
    new THREE.SphereGeometry(0.004, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.6 }));
  gazeCursor.visible = false;
  scene.add(gazeCursor);

  // --- in-VR instruction panel (text instead of voice - see header comment). Camera-parented,
  // below the target line so it never occludes the bead.
  const hudCanvas = document.createElement('canvas');
  hudCanvas.width = 1024; hudCanvas.height = 256;
  const hudCtx = hudCanvas.getContext('2d');
  const hudTexture = new THREE.CanvasTexture(hudCanvas);
  const hud = new THREE.Mesh(
    new THREE.PlaneGeometry(0.8, 0.2),
    new THREE.MeshBasicMaterial({ map: hudTexture, transparent: true }));
  hud.position.set(0, -0.35, -1.2);
  camera.add(hud);

  function setHud(lines) {
    hudCtx.clearRect(0, 0, 1024, 256);
    if (lines.length) {
      hudCtx.fillStyle = 'rgba(10, 14, 22, 0.75)';
      hudCtx.fillRect(0, 0, 1024, 256);
      hudCtx.fillStyle = '#e8ecf4';
      hudCtx.font = '44px -apple-system, system-ui, sans-serif';
      hudCtx.textAlign = 'center';
      lines.forEach((line, i) => hudCtx.fillText(line, 512, 90 + i * 60));
    }
    hudTexture.needsUpdate = true;
  }

  // --- render loop: positions the gaze cursor, samples gaze error against the bead.
  const beadWorld = new THREE.Vector3();
  const gazeOrigin = new THREE.Vector3();
  const gazeDir = new THREE.Vector3();
  const toBead = new THREE.Vector3();
  let xrRefSpace = null;
  let lastGaze = null;

  renderer.setAnimationLoop((time, frame) => {
    lastGaze = null;
    if (frame && xrRefSpace && frame.getEyeGazes) {
      const gazes = frame.getEyeGazes(xrRefSpace);
      if (gazes) {
        lastGaze = gazes;
        gazeOrigin.set(gazes.origin.x, gazes.origin.y, gazes.origin.z);
        gazeDir.set(gazes.direction.x, gazes.direction.y, gazes.direction.z);
        if (gazeCursor.visible) {
          gazeCursor.position.copy(gazeOrigin).addScaledVector(gazeDir, TARGET_DISTANCE);
        }
        if (state.collector && bead.visible) {
          bead.getWorldPosition(beadWorld);
          toBead.copy(beadWorld).sub(gazeOrigin).normalize();
          const errDeg = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(gazeDir.dot(toBead), -1, 1)));
          state.collector.samples.push({ t: time, errDeg, confidence: gazes.confidence });
          // On-target glow: live feedback for the patient, ground truth for the developer.
          bead.material.emissive.setHex(errDeg < ON_TARGET_DEG ? 0x552222 : 0x000000);
        }
      }
    }
    if (!lastGaze) bead.material.emissive.setHex(0x000000);
    renderer.render(scene, camera);
  });

  // --- session start.
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-vr',
      { optionalFeatures: ['local-floor', 'eye-tracking'] });
  } catch (e) {
    alert('Could not start the VR session: ' + e.message);
    return;
  }
  await renderer.xr.setSession(session);
  xrRefSpace = renderer.xr.getReferenceSpace();
  session.addEventListener('select', () => { state.selected = true; });

  // Providers report through logEvent during install/connect; surface the one actually in use.
  record.gazeProvider = providerChoice === 'bridge' || (providerChoice === 'auto' && bridgeUrl)
    ? 'bridge' : 'simulated';
  gazeCursor.visible = showGazeCursor;
  logEvent(`session started (gaze provider requested: ${record.gazeProvider})`);

  // --- helpers ----------------------------------------------------------------------------------

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function waitForSelect(timeoutMs) {
    state.selected = false;
    const started = performance.now();
    return new Promise(resolve => {
      const poll = () => {
        if (state.selected) { state.selected = false; resolve({ confirmed: true, ms: performance.now() - started }); }
        else if (performance.now() - started > timeoutMs) { resolve({ confirmed: false, ms: timeoutMs }); }
        else { setTimeout(poll, 16); }
      };
      poll();
    });
  }

  const ON_TARGET_DEG = 3; // gaze within this cone of the bead counts as on-target

  function startCollector() { state.collector = { samples: [] }; }

  function finishCollector() {
    const c = state.collector;
    state.collector = null;
    const s = c.samples;
    if (s.length < 10) return { valid: false, samples: s.length };
    const errs = s.map(x => x.errDeg);
    const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
    const rms = Math.sqrt(errs.reduce((a, b) => a + b * b, 0) / errs.length);
    const onTarget = errs.filter(e => e < ON_TARGET_DEG).length / errs.length;
    return {
      valid: true,
      samples: s.length,
      meanErrorDeg: +mean.toFixed(2),
      rmsErrorDeg: +rms.toFixed(2),
      onTargetPercent: +(onTarget * 100).toFixed(1),
      raw: s, // kept for saccade latency extraction; stripped before the record is saved
    };
  }

  // ---------- the exercises ---------------------------------------------------------------------

  // Steady fixation: hold the eyes on a stationary bead, three positions. Measures fixation
  // stability (RMS error, % on-target). ~10s per position.
  async function fixation() {
    const result = { activityId: 'fixation', summary: '', measurements: [] };
    placeTargetFrame();
    const positions = [[0, 0], [10, 0], [-10, 0]];
    for (const [az, el] of positions) {
      setBeadAngles(az, el);
      bead.visible = true;
      setHud(['Look at the red bead and hold your eyes on it.', 'Keep your head still.']);
      await sleep(2000);
      setHud([]);
      startCollector();
      await sleep(10000);
      const m = finishCollector();
      delete m.raw;
      result.measurements.push({ kind: 'fixation', azimuthDeg: az, elevationDeg: el, ...m });
      logEvent(`fixation at ${az},${el}: ${m.valid ? m.rmsErrorDeg + ' deg RMS, ' + m.onTargetPercent + '% on-target' : 'insufficient gaze data'}`);
    }
    bead.visible = false;
    const ok = result.measurements.filter(m => m.valid);
    result.summary = ok.length
      ? `fixation ${ok.map(m => m.onTargetPercent + '%').join('/')} on-target`
      : 'fixation: no gaze data';
    return result;
  }

  // Smooth pursuit: follow the bead along slow sinusoidal sweeps (horizontal, vertical,
  // circular). Measures tracking quality (% on-target, mean lag error).
  async function smoothPursuit() {
    const result = { activityId: 'smoothPursuit', summary: '', measurements: [] };
    placeTargetFrame();
    const sweeps = [
      { name: 'horizontal', az: 12, el: 0, hz: 0.25, seconds: 16 },
      { name: 'vertical', az: 0, el: 8, hz: 0.25, seconds: 16 },
      { name: 'circular', az: 10, el: 8, hz: 0.20, seconds: 15 },
    ];
    for (const sweep of sweeps) {
      setBeadAngles(0, 0);
      bead.visible = true;
      setHud(['Follow the moving bead with your eyes only.', 'Keep your head still.']);
      await sleep(2000);
      setHud([]);
      startCollector();
      const started = performance.now();
      // Drive the bead from a timer (not the render loop) so the exercise owns its own phase.
      await new Promise(resolve => {
        const tick = () => {
          const t = (performance.now() - started) / 1000;
          if (t >= sweep.seconds) { resolve(); return; }
          const phase = 2 * Math.PI * sweep.hz * t;
          if (sweep.name === 'circular') setBeadAngles(sweep.az * Math.cos(phase), sweep.el * Math.sin(phase));
          else setBeadAngles(sweep.az * Math.sin(phase), sweep.el * Math.sin(phase));
          setTimeout(tick, 16);
        };
        tick();
      });
      const m = finishCollector();
      delete m.raw;
      result.measurements.push({ kind: 'pursuit', sweep: sweep.name, ...m });
      logEvent(`pursuit ${sweep.name}: ${m.valid ? m.onTargetPercent + '% on-target, mean ' + m.meanErrorDeg + ' deg' : 'insufficient gaze data'}`);
    }
    bead.visible = false;
    const ok = result.measurements.filter(m => m.valid);
    result.summary = ok.length
      ? `pursuit ${ok.map(m => m.onTargetPercent + '%').join('/')} on-target`
      : 'pursuit: no gaze data';
    return result;
  }

  // Saccades: the bead jumps between positions at randomized intervals; the patient re-acquires
  // it as fast as possible. Measures landing latency (jump -> gaze within the on-target cone).
  async function saccades() {
    const result = { activityId: 'saccades', summary: '', measurements: [] };
    placeTargetFrame();
    setBeadAngles(0, 0);
    bead.visible = true;
    setHud(['The bead will jump. Find it with your eyes', 'as quickly as you can. Head still.']);
    await sleep(3000);
    setHud([]);
    const jumpsPlanned = 10;
    const latencies = [];
    let misses = 0;
    startCollector();
    const jumpTimes = [];
    let az = 0;
    for (let i = 0; i < jumpsPlanned; i++) {
      await sleep(1500 + Math.random() * 1000);
      az = az <= 0 ? 10 : -10; // alternate sides (predictable direction, unpredictable timing)
      setBeadAngles(az, (Math.random() - 0.5) * 8);
      jumpTimes.push(performance.now());
    }
    await sleep(1500);
    const m = finishCollector();
    // Latency per jump: time from the jump to the first sample that starts >=100ms of continuous
    // on-target gaze. XR frame timestamps and performance.now() share a time origin, so the
    // jump times recorded above compare directly against sample times.
    if (m.valid) {
      for (const jumpAt of jumpTimes) {
        const after = m.raw.filter(s => s.t >= jumpAt && s.t < jumpAt + 1400);
        let landed = null;
        for (let i = 0; i < after.length; i++) {
          if (after[i].errDeg >= ON_TARGET_DEG) continue;
          const window = after.filter(s => s.t >= after[i].t && s.t <= after[i].t + 100);
          if (window.every(s => s.errDeg < ON_TARGET_DEG)) { landed = after[i].t - jumpAt; break; }
        }
        if (landed === null) misses++;
        else latencies.push(Math.round(landed));
      }
    }
    delete m.raw;
    bead.visible = false;
    const meanLatency = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
    result.measurements.push({
      kind: 'saccades', jumps: jumpsPlanned, acquired: latencies.length, missed: misses,
      meanLatencyMs: meanLatency, latenciesMs: latencies, gaze: m,
    });
    result.summary = m.valid
      ? `saccades ${latencies.length}/${jumpsPlanned} acquired` + (meanLatency ? `, ~${meanLatency}ms` : '')
      : 'saccades: no gaze data';
    logEvent(`saccades: ${result.summary}`);
    return result;
  }

  // ---------- the routine -----------------------------------------------------------------------

  const activityRegistry = {
    actFixation: { fn: fixation, title: 'Steady fixation' },
    actPursuit: { fn: smoothPursuit, title: 'Smooth pursuit' },
    actSaccades: { fn: saccades, title: 'Saccades' },
  };

  try {
    setHud(['Welcome. Exercises follow the red bead.',
      'Squeeze the trigger (or pinch) to begin.']);
    await waitForSelect(60000);

    for (const id of selectedActivities) {
      const activity = activityRegistry[id];
      if (!activity) continue;
      setHud([`Next: ${activity.title}.`, 'Squeeze the trigger (or pinch) when ready.']);
      const ready = await waitForSelect(30000);
      if (!ready.confirmed) logEvent(`${id}: start not confirmed in 30s, running anyway`); // timeout = finding
      setHud([]);
      const result = await activity.fn();
      record.results.push(result);
    }

    setHud(['All done - well done!', 'Session saved. You can remove the headset.']);
    await sleep(5000);
  } catch (e) {
    logEvent(`session error: ${e.message}`);
  } finally {
    record.durationSeconds = Math.round((performance.now() - startedAt) / 1000);
    saveRecord(record);
    try { await session.end(); } catch {}
    renderer.setAnimationLoop(null);
    renderer.dispose();
  }
}

document.getElementById('startBtn').addEventListener('click', () => {
  runSession().catch(e => alert('Session failed: ' + e.message));
});
