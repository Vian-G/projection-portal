import { PhotoScene } from './scenes/photoScene';
import { PerfMonitor } from './perf/perfMonitor';
import { centeredScreen, projectToNdc, v3 } from './projection/offAxis';
import { OffAxisRenderer } from './render/renderer';
import { CalibrationScene } from './scenes/calibrationScene';
import { VoxelScene } from './scenes/voxelScene';
import { rasterCss } from './raster';
import { setup } from './setup';
import { HeadPoseFilter } from './tracking/headPose';
import { MouseSimulator } from './tracking/mouseSim';
import { wallEye, type Triple, type WallCalibration, type WallSnapshot } from './wall';

type Pose = {
  type: 'pose'; frame: number; receivedMs: number; captureMs: number | null;
  valid: number; processMs: number; background: number; head: Triple | null;
};
type Event = Pose | WallSnapshot | { type: 'camera'; hz: number; name: string }
  | { type: 'mode'; setup: boolean } | { type: 'calibration'; value: WallCalibration }
  | { type: 'measure' } | { type: 'dark' }
  | { type: 'pattern'; value: 'blank' | 'filled' | 'border' } | { type: 'auto-fit' }
  | { type: 'capture-error'; message: string } | { type: 'camera-error'; message: string };
type Message = { action: string; data?: unknown };
declare global {
  interface Window {
    portal: { setup: boolean; simulated: boolean; benchmark: boolean; display: string; calibration?: WallCalibration };
    portalEvent: (event: Event) => void;
    webkit: { messageHandlers: { portal: { postMessage: (message: Message) => void } } };
  }
}

const host = window.portal;
const send = (action: string, data?: unknown) => window.webkit.messageHandlers.portal.postMessage({ action, ...(data === undefined ? {} : { data }) });
const get = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;

function percentile(values: number[], fraction: number) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

function rms(points: number[][]) {
  if (points.length < 2) return null;
  return [0, 1, 2].map(axis => {
    const average = points.reduce((sum, p) => sum + p[axis], 0) / points.length;
    return 1000 * Math.sqrt(points.reduce((sum, p) => sum + (p[axis] - average) ** 2, 0) / points.length);
  });
}

function projector() {
  const canvas = get<HTMLCanvasElement>('portal');
  const raster = get('raster');
  const pattern = get('pattern');

  const autoRaster = document.createElement('div');
  autoRaster.style.cssText =
    'position:fixed;inset:0;background:black;' +
    'z-index:2147483647;pointer-events:none;display:none';

  const flash = document.createElement('div');
  flash.style.cssText =
    'position:absolute;inset:2.5%;background:white';

  autoRaster.appendChild(flash);
  document.body.appendChild(autoRaster);
  const hud = get('hud');
  const status = get('status');
  const controlLine = get('controls');
  raster.hidden = false;
  hud.hidden = false;
  const renderer = new OffAxisRenderer(canvas);
  renderer.applyQuality('low');
  renderer.renderer.setPixelRatio(1);
  renderer.renderer.setSize(1280, 720, false);
  const gl = renderer.renderer.getContext();
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  let calibration = host.calibration?.display === host.display ? host.calibration : undefined;
  const applyRasterWarp = () => {
    const bounds = raster.getBoundingClientRect();
    canvas.style.transform = calibration?.warp && bounds.width && bounds.height
      ? rasterCss(calibration.warp, bounds.width, bounds.height) : '';
  };
  applyRasterWarp();
  new ResizeObserver(applyRasterWarp).observe(raster);
  const neutralDistance = (cal: WallCalibration | undefined) => {
    if (!cal) return 1.5;
    const cameraDistance = -cal.center.reduce((sum, value, axis) => sum + value * cal.outward[axis], 0);
    return Math.max(.15, (cameraDistance - cal.eyeForwardM) * .5);
  };
  const center = v3(0, 0, neutralDistance(calibration));
  const mouse = new MouseSimulator(center.z);
  mouse.maxZ = 5;
  mouse.attach(raster);
  const filter = new HeadPoseFilter(center, { minCutoff: 1.35, beta: 7, dCutoff: 1 }, {
    measurementMedian: true, stillTauMs: 140, moveTauMs: 18,
    holdMs: 240, returnMs: 500, staleMs: 250, recoverMs: 160, maxPredictMs: 12,
  });
  const perf = new PerfMonitor();
  const eye = v3(0, 0, center.z);
  let width = calibration?.widthM ?? 1.6;
  let height = calibration?.heightM ?? .9;
  let screen = centeredScreen(width, height);
  const scene = new CalibrationScene(width, height);
  let photo: PhotoScene | undefined;
  let photoMode = false;

  window.addEventListener('keydown', e => {
    if (e.repeat || e.key.toLowerCase() !== 'g') return;
    photoMode = !photoMode;

    if (photoMode && !photo) {
      try {
        photo = new PhotoScene(renderer.renderer, center.z);
      } catch (error) {
        photoMode = false;
        console.error(error);
      }
    }
  });

  const voxel = new VoxelScene(width, height);
  let voxelMode = true;
  window.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() === 'v' && !event.repeat) {
      voxelMode = !voxelMode;
    }
  });
  let simulated = host.simulated || !calibration;
  let setupMode = false;
  let cameraError = '';
  let camera = '';
  let latest: Pose | undefined;
  let frame: Pose | undefined;
  let lastGoodAt = -Infinity;
  let state = 'no-data';
  let hudAt = 0;
  let measureAt = Infinity;
  let dark = false;
  let current: {
    start: number; draw: number; depth: number; tracked: number; render: number[];
    sensor: number[]; receipt: number[]; depthSensor: number[]; depthReceipt: number[];
    tracker: number[]; raw: number[][]; filtered: number[][];
    lastFrame: number; cameraFirst: number; cameraLast: number;
  } | undefined;
  const begin = (now: number) => {
    current = { start: now, draw: 0, depth: 0, tracked: 0, render: [], sensor: [], receipt: [],
      depthSensor: [], depthReceipt: [], tracker: [], raw: [], filtered: [], lastFrame: -1, cameraFirst: 0, cameraLast: 0 };
  };

  const toggleDark = () => {
    dark = !dark;
    hud.hidden = dark;
  };
  window.portalEvent = event => {
    if (event.type === 'pose') latest = event;
    if (event.type === 'measure') measureAt = performance.now();
    if (event.type === 'dark') toggleDark();
    if (event.type === 'pattern') {
      pattern.dataset.pattern = event.value;
      autoRaster.style.display =
        event.value === 'border' ? 'none' : 'block';
      flash.style.display =
        event.value === 'filled' ? 'block' : 'none';
    }
    if (event.type === 'camera') {
      camera = `${event.name} · ${event.hz} Hz depth`;
      cameraError = '';
    }
    if (event.type === 'camera-error' || event.type === 'capture-error') cameraError = event.message;
    if (event.type === 'mode') {
      setupMode = event.setup;
      autoRaster.style.display = 'none';
      pattern.hidden = !setupMode;
      pattern.dataset.pattern = 'border';
      raster.hidden = setupMode;
      hud.hidden = setupMode;
    }
    if (event.type === 'calibration') {
      calibration = event.value;
      width = calibration.widthM;
      height = calibration.heightM;
      screen = centeredScreen(width, height);
      scene.setScreenSize(width, height);
      voxel.setScreenSize(width, height);
      applyRasterWarp();
      center.z = neutralDistance(calibration);
      mouse.setDefaultDistance(center.z);
      filter.setDefaultEye(center);
      filter.reset();
      lastGoodAt = -Infinity;
      simulated = false;
    }
  };
  window.addEventListener('keydown', e => {
    if (e.repeat) return;
    switch (e.key.toLowerCase()) {
      case 'q': case 'escape': send('quit'); break;
      case 'c': send('setup'); break;
      case 'a': send('auto-fit'); break;
      case 'b': send('background'); filter.reset(); lastGoodAt = -Infinity; break;
      case 's': simulated = !simulated; break;
      case 'h': hud.hidden = !hud.hidden; break;
      case 'm': measureAt = performance.now() + 4500; hud.hidden = dark; break;
      case 'd': toggleDark(); break;
    }
  });
  send('ready', { gpu, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], viewport: [innerWidth, innerHeight] });

  let previous = 0;
  let start = 0;
  function animate(t: number) {
    requestAnimationFrame(animate);
    if (!start) {
      start = t;
      if (host.benchmark) measureAt = t + 1800;
    }
    const dt = perf.tick(t);
    if (setupMode) return;
    if (t >= measureAt) { begin(t); measureAt = Infinity; }
    let raw: ReturnType<typeof wallEye> | undefined;
    const fresh = latest && latest !== frame;
    if (fresh) {
      frame = latest;
      if (frame?.head && calibration) raw = wallEye(calibration, frame.head);
      const observedAt = performance.now();
      if (frame && raw && raw.z > .1 && raw.z < 8) {
        const stamp = frame.captureMs ?? frame.receivedMs;
        filter.onMeasurement(raw, observedAt - Math.max(0, Date.now() - stamp));
        lastGoodAt = observedAt;
      } else {
        raw = undefined;
        if (observedAt - lastGoodAt > 110) filter.onNoFace(observedAt);
      }
    }
    if (simulated) {
      if (host.benchmark) {
        const phase = (t - start) / 1000;
        mouse.setEye(Math.sin(phase) * .42, Math.cos(phase * .85) * .24, 1.45 + .3 * Math.sin(phase * .65), true);
      }
      mouse.sample(dt, 1, eye);
      state = 'simulation';
    } else if (calibration) {
      state = filter.sample(performance.now(), eye);
    } else {
      Object.assign(eye, center);
      state = 'calibration needed';
    }
    renderer.updateCamera(screen, eye);
    if (dark) {
      renderer.renderer.setClearColor(0, 1);
      renderer.renderer.clear();
    } else {
      voxel.update(performance.now());
      
      if (photoMode && photo?.ready) {
        try {
          renderer.render(photo.scene);
        } catch (error) {
          photoMode = false;
          console.error(error);
        }
      } else {
        renderer.render(voxelMode ? voxel.scene : scene.scene);
      }

    }
    if (current) {
      current.draw++;
      if (previous) current.render.push(t - previous);
      if (fresh && frame && frame.frame !== current.lastFrame) {
        if (current.lastFrame >= 0 && frame.frame < current.lastFrame) {
          current.cameraFirst = 0;
          current.depth = 0;
        }
        if (!current.cameraFirst) current.cameraFirst = frame.receivedMs;
        current.cameraLast = frame.receivedMs;
        current.lastFrame = frame.frame;
        current.depth++;
        current.tracker.push(frame.processMs);
        const now = Date.now();
        current.depthReceipt.push(now - frame.receivedMs);
        if (frame.captureMs !== null) current.depthSensor.push(now - frame.captureMs);
        if (raw) {
          current.tracked++;
          current.receipt.push(now - frame.receivedMs);
          if (frame.captureMs !== null) current.sensor.push(now - frame.captureMs);
          current.raw.push([raw.x, raw.y, raw.z]);
          if (!simulated && state === 'tracking') current.filtered.push([eye.x, eye.y, eye.z]);
        }
      }
      if (t - current.start >= 10000) {
        const pinned = [screen.pa, screen.pb, screen.pc].map(p => {
          const { x, y } = projectToNdc(renderer.lastProjection, p);
          return [x, y].map(n => Math.round(n * 100000) / 100000);
        });
        send('report', {
          fps: 1000 * (current.draw - 1) / (t - current.start),
          frameP95Ms: percentile(current.render, .95),
          deliveredPoseHz: current.cameraLast > current.cameraFirst ? 1000 * (current.depth - 1) / (current.cameraLast - current.cameraFirst) : null,
          headLockPercent: current.depth ? 100 * current.tracked / current.depth : null,
          trackerP95Ms: percentile(current.tracker, .95),
          depthReceiptToRenderP50Ms: percentile(current.depthReceipt, .5),
          depthSensorTimestampToRenderP50Ms: percentile(current.depthSensor, .5),
          depthSensorTimestampToRenderP95Ms: percentile(current.depthSensor, .95),
          receiptToRenderP50Ms: percentile(current.receipt, .5),
          receiptToRenderP95Ms: percentile(current.receipt, .95),
          sensorTimestampToRenderP50Ms: percentile(current.sensor, .5),
          sensorTimestampToRenderP95Ms: percentile(current.sensor, .95),
          rawRmsMm: rms(current.raw), filteredRmsMm: rms(current.filtered),
          scene: photoMode && photo?.ready ? 'garden'
            : voxelMode ? 'minecraft' : 'tunnel',
          simulated, blackRaster: dark, pinned, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], gpu,
        });
        current = undefined;
      }
    }
    previous = t;
    if (t - hudAt > 250) {
      hudAt = t;
      const info = cameraError || (frame && frame.background ? 'Learning empty background' : camera);
      status.textContent = [`${perf.snapshot.fps.toFixed(1)} fps`, state, photoMode ? photo?.status : '',
        `XYZ ${[eye.x, eye.y, eye.z].map(n => n.toFixed(2)).join(', ')} m`, info].filter(Boolean).join(' · ');
      controlLine.textContent = !calibration ? 'A Auto-fit · C Calibrate wall · S Simulation · Q Quit'
        : current ? 'Measuring for 10 s · stay still to measure jitter'
          : measureAt < Infinity ? 'Measurement starts in a few seconds'
          : 'A Auto-fit · C Calibrate · B Empty background · S Simulate · M Measure · H Hide · Q Quit';
    }
  }
  requestAnimationFrame(animate);
}

try {
  if (host.setup) {
    const accept = setup(host.display, send, host.calibration);
    window.portalEvent = event => {
      if (event.type === 'wall' ||
          event.type === 'capture-error' ||
          event.type === 'auto-fit') accept(event);
    };
    send('setup-ready');
  } else projector();
} catch (error) {
  send('error', String(error));
  const hud = get('hud');
  hud.hidden = false;
  get('status').textContent = String(error);
}
