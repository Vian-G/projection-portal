import { calibrate, type Pair, type WallCalibration, type WallSnapshot } from './wall';
import { resizeRaster } from './raster';
import { detectWallOutline } from './outline';

type SetupEvent = WallSnapshot | { type: 'capture-error'; message: string } | { type: 'auto-fit' };

export function setup(display: string, send: (action: string, data?: unknown) => void, previous?: WallCalibration) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
  get('setup').hidden = false;
  const preview = get('preview');
  const photo = get<HTMLImageElement>('wall');
  const step = get('step');
  const capture = get<HTMLButtonElement>('capture');
  const auto = get<HTMLButtonElement>('auto-fit');
  const undo = get<HTMLButtonElement>('undo');
  const meters = get('measurements');
  const width = get<HTMLInputElement>('width');
  const height = get<HTMLInputElement>('height');
  const eyeDown = get<HTMLInputElement>('eyeDown');
  const eyeForward = get<HTMLInputElement>('eyeForward');
  if (previous) {
    eyeDown.value = String(previous.eyeDownM * 100);
    eyeForward.value = String(previous.eyeForwardM * 100);
  }
  const selected: Pair[] = [];
  const names = ['upper left', 'upper right', 'lower right', 'lower left'];
  let wall: WallSnapshot | undefined;
  let fitted: ReturnType<typeof calibrate> | undefined;
  let autoPhase: 'blank' | 'filled' | null = null;
  let blank: WallSnapshot | undefined;

  const capturePattern = (pattern: 'blank' | 'filled') => {
    autoPhase = pattern;
    send('pattern', pattern);
    window.setTimeout(() => {
      if (autoPhase === pattern) send('capture');
    }, 500);
  };

  const startAuto = () => {
    if (capture.disabled) return;
    capture.disabled = auto.disabled = true;
    preview.hidden = meters.hidden = true;
    undo.disabled = true;
    fitted = undefined;
    blank = undefined;
    step.textContent = 'Keep the viewing area clear while the projector flashes.';
    capturePattern('blank');
  };

  function autoFailed(message: string) {
    autoPhase = null;
    blank = undefined;
    capture.disabled = auto.disabled = false;
    send('pattern', 'border');
    step.textContent = message;
    send('auto-fit-error', message);
  }

  auto.onclick = startAuto;

  function showCorners() {
    preview.querySelectorAll('.corner').forEach(el => el.remove());
    undo.disabled = !selected.length;
    meters.hidden = true;
    fitted = undefined;
    if (!wall) return;
    const { width: w, height: h } = wall;
    selected.forEach(([x, y], i) => {
      const dot = document.createElement('span');
      dot.className = 'corner';
      dot.textContent = String(i + 1);
      dot.style.left = `${100 * (x + .5) / w}%`;
      dot.style.top = `${100 * (y + .5) / h}%`;
      preview.append(dot);
    });
    if (selected.length < 4) {
      step.textContent = `Click the outside edge at the ${names[selected.length]} corner.`;
      return;
    }
    try {
      fitted = calibrate(wall, selected);
      width.value = (Math.floor(fitted.widthM * 1000 + 1e-7) / 10).toFixed(1);
      height.value = (Math.floor(fitted.heightM * 1000 + 1e-7) / 10).toFixed(1);
      meters.hidden = false;
      step.textContent = `Corrected portal fits inside the projection. Keep these dimensions or enter a smaller size. Wall fit ${fitted.fitMm.toFixed(0)} mm RMS.`;
    } catch (error) {
      step.textContent = String((error as Error).message);
    }
  }

  capture.onclick = () => {
    capture.disabled = auto.disabled = true;
    step.textContent = 'Capturing color and depth from the D435…';
    send('capture');
  };
  undo.onclick = () => { selected.pop(); showCorners(); };
  photo.onclick = event => {
    if (!wall || selected.length >= 4) return;
    const rect = photo.getBoundingClientRect();
    selected.push([
      Math.min(wall.width - 1, Math.max(0, (event.clientX - rect.left) * wall.width / rect.width - .5)),
      Math.min(wall.height - 1, Math.max(0, (event.clientY - rect.top) * wall.height / rect.height - .5)),
    ]);
    showCorners();
  };
  get('save').onclick = () => {
    if (!fitted) return;
    const fields = [width, height, eyeDown, eyeForward];
    const values = fields.map(el => el.valueAsNumber);
    if (fields.some((el, i) => !el.checkValidity() || !Number.isFinite(values[i]))) {
      step.textContent = 'Enter valid measurements in centimetres.';
      return;
    }
    const [w, h, down, forward] = values;
    try {
      const widthM = w / 100, heightM = h / 100;
      const warp = resizeRaster(fitted.warp, widthM / fitted.widthM, heightM / fitted.heightM);
      const calibration: WallCalibration = {
        ...fitted, widthM, heightM, warp, eyeDownM: down / 100, eyeForwardM: forward / 100, display,
      };
      send('save', calibration);
    } catch (error) {
      step.textContent = String((error as Error).message);
    }
  };
  return async (event: SetupEvent) => {
    if (event.type === 'auto-fit') { startAuto(); return; }
    if (event.type === 'capture-error' && autoPhase) { autoFailed(event.message); return; }
    if (event.type === 'wall' && autoPhase === 'blank') {
      blank = event;
      capturePattern('filled');
      return;
    }
    if (event.type === 'wall' && autoPhase === 'filled' && blank) {
      try {
        const corners = await detectWallOutline(blank, event);
        const calibration: WallCalibration = {
          ...calibrate(event, corners, true), display,
          eyeDownM: previous?.eyeDownM ?? .1, eyeForwardM: previous?.eyeForwardM ?? .17,
        };
        autoPhase = null;
        blank = undefined;
        capture.disabled = auto.disabled = false;
        send('auto-fit-save', calibration);
      } catch (error) {
        autoFailed((error as Error).message);
      }
      return;
    }
    capture.disabled = auto.disabled = false;
    if (event.type === 'capture-error') {
      step.textContent = event.message;
      return;
    }
    wall = event;
    selected.length = 0;
    photo.src = 'data:image/jpeg;base64,' + event.jpeg;
    preview.hidden = false;
    showCorners();
  };
}
