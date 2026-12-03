import { Matrix3 } from 'three';
import type { Pair } from './wall';

// Coefficients are row-major, with bottom-right fixed at one.
export type RasterWarp = [number, number, number, number, number, number, number, number];
export const rasterCorners: readonly Pair[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

export function squareToQuad([a, b, c, d]: readonly Pair[]): RasterWarp {
  const dx = a[0] - b[0] + c[0] - d[0], dy = a[1] - b[1] + c[1] - d[1];
  const bx = b[0] - c[0], by = b[1] - c[1], cx = d[0] - c[0], cy = d[1] - c[1];
  const determinant = bx * cy - cx * by;
  if (Math.abs(determinant) < 1e-8) throw new Error('Click four distinct corners of the outline.');
  const g = (dx * cy - cx * dy) / determinant, h = (bx * dy - dx * by) / determinant;
  if (rasterCorners.some(([x, y]) => 1 + g * x + h * y <= .01)) {
    throw new Error('The corners form an unstable projection. Check the four clicks.');
  }
  return [
    b[0] * (1 + g) - a[0], d[0] * (1 + h) - a[0], a[0],
    b[1] * (1 + g) - a[1], d[1] * (1 + h) - a[1], a[1], g, h,
  ];
}

export function projectRaster([a, b, c, d, e, f, g, h]: RasterWarp, [x, y]: Pair): Pair {
  const inverseW = 1 / (g * x + h * y + 1);
  return [(a * x + b * y + c) * inverseW, (d * x + e * y + f) * inverseW];
}

export function inverseRaster([a, b, c, d, e, f, g, h]: RasterWarp): RasterWarp {
  const matrix = new Matrix3().set(a, b, c, d, e, f, g, h, 1);
  if (Math.abs(matrix.determinant()) < 1e-8) throw new Error('The outline is too narrow to calibrate.');
  const [aa, dd, gg, bb, ee, hh, cc, ff, w] = matrix.invert().elements;
  if (Math.abs(w) < 1e-8) throw new Error('The outline cannot cover a stable wall rectangle.');
  return [aa / w, bb / w, cc / w, dd / w, ee / w, ff / w, gg / w, hh / w];
}

export function resizeRaster(warp: RasterWarp, widthRatio: number, heightRatio: number): RasterWarp {
  const corners = rasterCorners.map(([x, y]) =>
    projectRaster(warp, [.5 + (x - .5) * widthRatio, .5 + (y - .5) * heightRatio]));
  if (corners.flat().some(v => !Number.isFinite(v) || v < -.0001 || v > 1.0001)) {
    throw new Error('That rectangle extends outside the projection. Try smaller dimensions.');
  }
  return squareToQuad(corners);
}

export function rasterCss([a, b, c, d, e, f, g, h]: RasterWarp, width: number, height: number): string {
  return `matrix3d(${[
    a, d * height / width, 0, g / width,
    b * width / height, e, 0, h / height,
    0, 0, 1, 0,
    c * width, f * height, 0, 1,
  ].join(',')})`;
}
