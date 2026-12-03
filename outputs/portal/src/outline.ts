import type { Pair, WallSnapshot } from './wall';

const cross = (a: Pair, b: Pair, c: Pair) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function hull(points: Pair[]): Pair[] {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (points: Pair[]) => {
    const chain: Pair[] = [];
    for (const point of points) {
      while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) {
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return half(points).concat(half(points.reverse()));
}

function area(poly: Pair[]) {
  let sum = 0;
  for (let i = 0; i < poly.length; ++i) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    sum += a[0] * b[1] - a[1] * b[0];
  }
  return Math.abs(sum) / 2;
}

export function detectProjection(
  width: number, height: number, blank: Uint8ClampedArray, lit: Uint8ClampedArray,
  thresholdScale = .26,
): Pair[] {
  const size = width * height;
  const differences = new Uint8Array(size);
  const levels = new Uint32Array(256);
  for (let i = 0; i < size; ++i) {
    const p = i * 4;
    const change = (54 * (lit[p] - blank[p]) + 183 * (lit[p + 1] - blank[p + 1]) +
      19 * (lit[p + 2] - blank[p + 2])) >> 8;
    differences[i] = Math.max(0, change);
    ++levels[differences[i]];
  }
  let bright = 255;
  for (let count = 0; bright > 0; --bright) {
    count += levels[bright];
    if (count >= size * .008) break;
  }
  if (bright < 13) throw new Error('The camera saw too little change when the white rectangle flashed.');
  const threshold = Math.max(9, Math.round(bright * thresholdScale));

  let largest = new Uint32Array(0);
  const queue = new Uint32Array(size);
  const enqueue = (i: number, end: number) => {
    if (differences[i] < threshold) return end;
    differences[i] = 0;
    queue[end] = i;
    return end + 1;
  };
  for (let i = 0; i < size; ++i) {
    let end = enqueue(i, 0);
    for (let j = 0; j < end; j++) {
      const pixel = queue[j], x = pixel % width;
      if (x > 0) end = enqueue(pixel - 1, end);
      if (x < width - 1) end = enqueue(pixel + 1, end);
      if (pixel >= width) end = enqueue(pixel - width, end);
      if (pixel < size - width) end = enqueue(pixel + width, end);
    }
    if (end > largest.length) largest = queue.slice(0, end);
  }
  if (largest.length < size * .018 || largest.length > size * .9) {
    throw new Error('The camera could not isolate the projected rectangle.');
  }

  const left = new Int32Array(height).fill(width);
  const right = new Int32Array(height).fill(-1);
  for (const pixel of largest) {
    const x = pixel % width, y = Math.floor(pixel / width);
    left[y] = Math.min(left[y], x);
    right[y] = Math.max(right[y], x);
  }
  const boundary: Pair[] = [];
  for (let y = 0; y < height; y++) {
    if (right[y] < 0) continue;
    boundary.push([left[y], y]);
    if (right[y] !== left[y]) boundary.push([right[y], y]);
  }
  const corners = hull(boundary);
  const hullArea = area(corners);
  // Drop the least significant bends until there are four sides.
  while (corners.length > 4) {
    let index = 0, change = Infinity;
    for (let i = 0; i < corners.length; i++) {
      const size = corners.length;
      const triangle = cross(corners[(i + size - 1) % size], corners[i], corners[(i + 1) % size]);
      if (triangle < change) { index = i; change = triangle; }
    }
    corners.splice(index, 1);
  }
  if (corners.length !== 4 || area(corners) < .9 * hullArea || largest.length < .68 * hullArea ||
      corners.some(([x, y]) => x < 2 || y < 2 || x > width - 3 || y > height - 3)) {
    throw new Error('The camera could not see a complete four-sided projection.');
  }
  const first = corners.reduce((best, point, i) =>
    point[0] + point[1] < corners[best][0] + corners[best][1] ? i : best, 0);
  return corners.slice(first).concat(corners.slice(0, first));
}

async function wallPixels(jpeg: string, width: number, height: number) {
  const image = new Image();
  image.src = 'data:image/jpeg;base64,' + jpeg;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to read camera pixels.');
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

export async function detectWallOutline(blank: WallSnapshot, lit: WallSnapshot): Promise<Pair[]> {
  if (blank.width !== lit.width || blank.height !== lit.height) {
    throw new Error('The camera resolution changed during calibration. Try again.');
  }
  const [a, b] = await Promise.all([
    wallPixels(blank.jpeg, blank.width, blank.height),
    wallPixels(lit.jpeg, lit.width, lit.height),
  ]);
  let lastError: unknown;

  for (const threshold of [.26,.36,.18,.44]) {
    try {
      return detectProjection(
        lit.width,lit.height,a,b,threshold
      );
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError;
}
