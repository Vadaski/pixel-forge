import type { EditorDocument, SelectionRect } from './types';

export type RGBA = [number, number, number, number];

export function hexToRgba(hex: string, alpha = 255): RGBA {
  const normalized = hex.replace('#', '');
  const expanded = normalized.length === 3
    ? normalized
        .split('')
        .map((ch) => ch + ch)
        .join('')
    : normalized;

  const value = Number.parseInt(expanded, 16);
  return [
    (value >> 16) & 255,
    (value >> 8) & 255,
    value & 255,
    alpha,
  ];
}

export function rgbaToHex(r: number, g: number, b: number): string {
  const toHex = (value: number): string => value.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function equalColor(a: RGBA, b: RGBA): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function indexFor(width: number, x: number, y: number): number {
  return (y * width + x) * 4;
}

export function getPixel(pixels: Uint8ClampedArray, width: number, x: number, y: number): RGBA {
  const idx = indexFor(width, x, y);
  return [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]];
}

export function setPixel(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  color: RGBA,
): boolean {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return false;
  }
  const idx = indexFor(width, x, y);
  const changed =
    pixels[idx] !== color[0] ||
    pixels[idx + 1] !== color[1] ||
    pixels[idx + 2] !== color[2] ||
    pixels[idx + 3] !== color[3];

  if (!changed) {
    return false;
  }

  pixels[idx] = color[0];
  pixels[idx + 1] = color[1];
  pixels[idx + 2] = color[2];
  pixels[idx + 3] = color[3];
  return true;
}

export function forLine(x0: number, y0: number, x1: number, y1: number, draw: (x: number, y: number) => void): void {
  let currentX = x0;
  let currentY = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx - dy;

  while (true) {
    draw(currentX, currentY);
    if (currentX === x1 && currentY === y1) {
      break;
    }
    const e2 = 2 * error;
    if (e2 > -dy) {
      error -= dy;
      currentX += sx;
    }
    if (e2 < dx) {
      error += dx;
      currentY += sy;
    }
  }
}

export function drawLine(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGBA,
): boolean {
  let changed = false;
  forLine(x0, y0, x1, y1, (x, y) => {
    changed = setPixel(pixels, width, height, x, y, color) || changed;
  });
  return changed;
}

export function drawRectangle(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGBA,
): boolean {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  let changed = false;

  for (let x = minX; x <= maxX; x += 1) {
    changed = setPixel(pixels, width, height, x, minY, color) || changed;
    changed = setPixel(pixels, width, height, x, maxY, color) || changed;
  }

  for (let y = minY; y <= maxY; y += 1) {
    changed = setPixel(pixels, width, height, minX, y, color) || changed;
    changed = setPixel(pixels, width, height, maxX, y, color) || changed;
  }

  return changed;
}

export function drawEllipse(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGBA,
): boolean {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const radiusX = (maxX - minX) / 2;
  const radiusY = (maxY - minY) / 2;
  const centerX = minX + radiusX;
  const centerY = minY + radiusY;

  if (radiusX === 0 || radiusY === 0) {
    return drawLine(pixels, width, height, x0, y0, x1, y1, color);
  }

  const segments = Math.max(16, Math.ceil(2 * Math.PI * Math.max(radiusX, radiusY) * 2));
  let changed = false;

  for (let i = 0; i < segments; i += 1) {
    const theta = (i / segments) * 2 * Math.PI;
    const x = Math.round(centerX + radiusX * Math.cos(theta));
    const y = Math.round(centerY + radiusY * Math.sin(theta));
    changed = setPixel(pixels, width, height, x, y, color) || changed;
  }

  return changed;
}

export function floodFill(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  replacement: RGBA,
): boolean {
  if (startX < 0 || startY < 0 || startX >= width || startY >= height) {
    return false;
  }

  const target = getPixel(pixels, width, startX, startY);
  if (equalColor(target, replacement)) {
    return false;
  }

  const stack: Array<[number, number]> = [[startX, startY]];
  const visited = new Uint8Array(width * height);
  let changed = false;

  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) {
      continue;
    }
    const [x, y] = next;
    const flatIndex = y * width + x;
    if (visited[flatIndex] === 1) {
      continue;
    }
    visited[flatIndex] = 1;

    const current = getPixel(pixels, width, x, y);
    if (!equalColor(current, target)) {
      continue;
    }

    changed = setPixel(pixels, width, height, x, y, replacement) || changed;

    if (x > 0) stack.push([x - 1, y]);
    if (x < width - 1) stack.push([x + 1, y]);
    if (y > 0) stack.push([x, y - 1]);
    if (y < height - 1) stack.push([x, y + 1]);
  }

  return changed;
}

function blendOne(dest: RGBA, src: RGBA): RGBA {
  const srcAlpha = src[3] / 255;
  const destAlpha = dest[3] / 255;
  const outAlpha = srcAlpha + destAlpha * (1 - srcAlpha);
  if (outAlpha <= 0) {
    return [0, 0, 0, 0];
  }

  const outR = Math.round((src[0] * srcAlpha + dest[0] * destAlpha * (1 - srcAlpha)) / outAlpha);
  const outG = Math.round((src[1] * srcAlpha + dest[1] * destAlpha * (1 - srcAlpha)) / outAlpha);
  const outB = Math.round((src[2] * srcAlpha + dest[2] * destAlpha * (1 - srcAlpha)) / outAlpha);

  return [outR, outG, outB, Math.round(outAlpha * 255)];
}

export function compositeFrame(doc: EditorDocument, frameIndex: number): Uint8ClampedArray {
  const frame = doc.frames[frameIndex];
  const result = new Uint8ClampedArray(doc.width * doc.height * 4);

  if (!frame) {
    return result;
  }

  for (const layer of doc.layers) {
    if (!layer.visible) {
      continue;
    }
    const pixels = frame.layerPixels[layer.id];
    if (!pixels) {
      continue;
    }

    for (let i = 0; i < result.length; i += 4) {
      const srcAlpha = pixels[i + 3];
      if (srcAlpha === 0) {
        continue;
      }
      const blended = blendOne(
        [result[i], result[i + 1], result[i + 2], result[i + 3]],
        [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]],
      );
      result[i] = blended[0];
      result[i + 1] = blended[1];
      result[i + 2] = blended[2];
      result[i + 3] = blended[3];
    }
  }

  return result;
}

export function pickCompositeColor(doc: EditorDocument, frameIndex: number, x: number, y: number): RGBA {
  if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
    return [0, 0, 0, 0];
  }
  const merged = compositeFrame(doc, frameIndex);
  return getPixel(merged, doc.width, x, y);
}

export function normalizeSelection(startX: number, startY: number, endX: number, endY: number): SelectionRect {
  const x = Math.min(startX, endX);
  const y = Math.min(startY, endY);
  return {
    x,
    y,
    width: Math.abs(endX - startX) + 1,
    height: Math.abs(endY - startY) + 1,
  };
}

export function clearSelection(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  selection: SelectionRect,
): boolean {
  let changed = false;
  for (let yy = selection.y; yy < selection.y + selection.height; yy += 1) {
    for (let xx = selection.x; xx < selection.x + selection.width; xx += 1) {
      changed = setPixel(pixels, width, height, xx, yy, [0, 0, 0, 0]) || changed;
    }
  }
  return changed;
}

export function colorAt(pixels: Uint8ClampedArray, width: number, x: number, y: number): RGBA {
  if (x < 0 || y < 0) {
    return [0, 0, 0, 0];
  }
  const idx = (y * width + x) * 4;
  if (idx < 0 || idx + 3 >= pixels.length) {
    return [0, 0, 0, 0];
  }
  return [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]];
}
