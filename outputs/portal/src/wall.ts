import { Plane, Vector3 } from 'three';
import type { Vec3 } from './projection/offAxis';
import { inverseRaster, projectRaster, rasterCorners, squareToQuad, type RasterWarp } from './raster';

export type Pair = [number, number];
export type Triple = [number, number, number];

export interface WallSnapshot {
  type: 'wall';
  jpeg: string;
  width: number;
  height: number;
  points: [number, number, number, number, number][];
  rays: Triple[];
  rows: number;
  cols: number;
  origin: Triple;
}

export interface WallCalibration {
  widthM: number;
  heightM: number;
  center: Triple;
  right: Triple;
  up: Triple;
  outward: Triple;
  fitMm: number;
  cornerErrorMm: number;
  eyeDownM: number;
  eyeForwardM: number;
  display: string;
  warp?: RasterWarp;
}

const BORDER_FRACTION = .95; // outside edge of the white outline spans 95% of the raster
const INSET = (1 - BORDER_FRACTION) / 2;

function fitWall(points: Vector3[]): { plane: Plane; fitMm: number } {
  if (points.length < 80) throw new Error('Too few depth samples inside the outline. Capture a clear wall in D435 range.');
  const candidate = new Plane();
  let best: Vector3[] = [];
  let seed = 27;
  const point = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return points[seed % points.length];
  };
  const tolerance = 0.038;
  for (let i = 0; i < 130; i++) {
    candidate.setFromCoplanarPoints(point(), point(), point());
    if (candidate.normal.lengthSq() < .9 || Math.abs(candidate.normal.z) < .55) continue;
    const inliers = points.filter(p => Math.abs(candidate.distanceToPoint(p)) < tolerance);
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < .67 * points.length) throw new Error('Depth does not show a single wall inside the outline. Clear the view and capture again.');
  const center = best.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(1 / best.length);
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const p of best) {
    const x = p.x - center.x, y = p.y - center.y, z = p.z - center.z;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xz += x * z;
    yz += y * z;
  }
  const determinant = xx * yy - xy * xy;
  if (determinant < 1e-8) throw new Error('The wall points do not span a usable area.');
  const normal = new Vector3((yy * xz - xy * yz) / determinant, (xx * yz - xy * xz) / determinant, -1).normalize();
  const plane = new Plane().setFromNormalAndCoplanarPoint(normal, center);
  const fitMm = 1000 * Math.sqrt(best.reduce((sum, p) => sum + plane.distanceToPoint(p) ** 2, 0) / best.length);
  return { plane, fitMm };
}

function rayFor(snapshot: WallSnapshot, [x, y]: Pair): Vector3 {
  const column = x * (snapshot.cols - 1) / (snapshot.width - 1);
  const row = y * (snapshot.rows - 1) / (snapshot.height - 1);
  const left = Math.min(snapshot.cols - 2, Math.floor(column));
  const top = Math.min(snapshot.rows - 2, Math.floor(row));
  const get = (col: number, line: number) => new Vector3(...snapshot.rays[line * snapshot.cols + col]);
  return get(left, top).lerp(get(left + 1, top), column - left)
    .lerp(get(left, top + 1).lerp(get(left + 1, top + 1), column - left), row - top);
}

export function calibrate(snapshot: WallSnapshot, corners: Pair[], fitToOutline = false) {
  if (corners.length !== 4) throw new Error('Choose all four corners of the outline.');
  const edges = corners.map(([x, y], i) => {
    const [nextX, nextY] = corners[(i + 1) % 4];
    return { x, y, dx: nextX - x, dy: nextY - y };
  });
  const inside = (u: number, v: number) => edges.every(e => e.dx * (v - e.y) - e.dy * (u - e.x) > 0);
  if (!corners.every(([u, v], i) => {
    const e = edges[(i + 1) % 4];
    return e.dx * (v - e.y) - e.dy * (u - e.x) > 0;
  })) throw new Error('Click the four corners clockwise, starting at upper left.');
  const samples = snapshot.points.filter(([u, v]) => inside(u, v)).map(p => new Vector3(p[2], p[3], p[4]));
  const { plane, fitMm } = fitWall(samples);
  const origin = new Vector3(...snapshot.origin);
  const hits = corners.map(pixel => {
    const ray = rayFor(snapshot, pixel);
    const denominator = ray.dot(plane.normal);
    if (Math.abs(denominator) < .1) throw new Error('A selected corner ray is nearly parallel to the wall.');
    const distance = -plane.distanceToPoint(origin) / denominator;
    if (distance < .5 || distance > 9) throw new Error('The selected wall is out of depth range.');
    return ray.multiplyScalar(distance).add(origin);
  });
  const [tl, tr, br, bl] = hits;
  const across = tr.clone().sub(tl).add(br.clone().sub(bl)).multiplyScalar(.5);
  const vertical = tl.clone().sub(bl).add(tr.clone().sub(br)).multiplyScalar(.5);
  const width = across.length(), height = vertical.length();
  if (width < .2 || height < .15) throw new Error('The measured outline is too small.');
  const right = across.normalize();
  const outward = right.clone().cross(vertical).normalize();
  const up = outward.clone().cross(right).normalize();
  const center = hits.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(.25);
  const ideal = [[-1, 1], [1, 1], [1, -1], [-1, -1]]
    .map(([x, y]) => center.clone().addScaledVector(right, x * width / 2).addScaledVector(up, y * height / 2));
  const cornerError = Math.max(...hits.map((p, i) => p.distanceTo(ideal[i])));
  if (outward.z >= -.4) throw new Error('The selected corners do not face the D435. Check the four clicks.');

  // Derive the projector-to-wall homography from the known inset white border.
  const outline = hits.map((hit): Pair => {
    const offset = hit.clone().sub(center);
    return [offset.dot(right), -offset.dot(up)];
  });
  const outlineToWall = squareToQuad(outline);
  const wallToOutline = inverseRaster(outlineToWall);
  const footprint = fitToOutline ? outline : rasterCorners.map(([x, y]) => {
    const u = (x - INSET) / BORDER_FRACTION, v = (y - INSET) / BORDER_FRACTION;
    if (1 + outlineToWall[6] * u + outlineToWall[7] * v <= .01) {
      throw new Error('The corner clicks do not map to a stable projector footprint.');
    }
    return projectRaster(outlineToWall, [u, v]);
  });

  // Fit the centered metric aperture inside the projector's wall footprint.
  const extent = fitToOutline ? 1 : BORDER_FRACTION;
  const halfWidth = width / extent / 2, halfHeight = height / extent / 2;
  let scale = 1;
  for (let i = 0; i < footprint.length; i++) {
    const [x1, y1] = footprint[i], [x2, y2] = footprint[(i + 1) % footprint.length];
    const dx = x2 - x1, dy = y2 - y1;
    const centerDistance = dy * x1 - dx * y1;
    if (!(centerDistance > 0)) throw new Error('The outline does not enclose a stable wall rectangle. Check the clicks.');
    scale = Math.min(scale, centerDistance / (Math.abs(dy) * halfWidth + Math.abs(dx) * halfHeight));
  }
  const widthM = 2 * halfWidth * scale, heightM = 2 * halfHeight * scale;
  if (!(widthM >= .2 && heightM >= .15)) throw new Error('The outline leaves too little room for the corrected portal.');
  const warp = squareToQuad(rasterCorners.map(([x, y]): Pair => {
    const [u, v] = projectRaster(wallToOutline, [(x - .5) * widthM, (y - .5) * heightM]);
    return [INSET + BORDER_FRACTION * u, INSET + BORDER_FRACTION * v];
  }));
  return {
    widthM, heightM, warp,
    center: center.toArray(), right: right.toArray(), up: up.toArray(), outward: outward.toArray(),
    fitMm, cornerErrorMm: cornerError * 1000,
  };
}

export function wallEye(cal: WallCalibration, crown: Triple): Vec3 {
  const delta = new Vector3(...crown).sub(new Vector3(...cal.center));
  return {
    x: delta.dot(new Vector3(...cal.right)),
    y: delta.dot(new Vector3(...cal.up)) - cal.eyeDownM,
    z: delta.dot(new Vector3(...cal.outward)) - cal.eyeForwardM,
  };
}
