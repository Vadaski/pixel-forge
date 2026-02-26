function u16(value: number): [number, number] {
  return [value & 0xff, (value >> 8) & 0xff];
}

interface GifPalette {
  bytes: Uint8Array;
  toIndex: (r: number, g: number, b: number, a: number) => number;
}

function rgbKey(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b;
}

function buildAdaptivePalette(frames: Uint8ClampedArray[]): GifPalette {
  const colorFrequency = new Map<number, number>();

  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 4) {
      const a = frame[i + 3];
      if (a < 128) {
        continue;
      }
      const key = rgbKey(frame[i], frame[i + 1], frame[i + 2]);
      colorFrequency.set(key, (colorFrequency.get(key) ?? 0) + 1);
    }
  }

  const sortedColors = [...colorFrequency.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 255)
    .map(([key]) => ({
      key,
      r: (key >> 16) & 0xff,
      g: (key >> 8) & 0xff,
      b: key & 0xff,
    }));

  const bytes = new Uint8Array(256 * 3);
  const directLookup = new Map<number, number>();
  for (let index = 0; index < sortedColors.length; index += 1) {
    const color = sortedColors[index];
    const paletteIndex = index + 1;
    bytes[paletteIndex * 3] = color.r;
    bytes[paletteIndex * 3 + 1] = color.g;
    bytes[paletteIndex * 3 + 2] = color.b;
    directLookup.set(color.key, paletteIndex);
  }

  // Transparent index (0) is reserved.
  return {
    bytes,
    toIndex: (r, g, b, a) => {
      if (a < 128) {
        return 0;
      }

      const key = rgbKey(r, g, b);
      const directMatch = directLookup.get(key);
      if (directMatch !== undefined) {
        return directMatch;
      }

      if (sortedColors.length === 0) {
        return 1;
      }

      let bestIndex = 1;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let index = 0; index < sortedColors.length; index += 1) {
        const candidate = sortedColors[index];
        const dr = r - candidate.r;
        const dg = g - candidate.g;
        const db = b - candidate.b;
        const distance = dr * dr + dg * dg + db * db;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = index + 1;
        }
      }

      directLookup.set(key, bestIndex);
      return bestIndex;
    },
  };
}

function packSubBlocks(data: Uint8Array): Uint8Array {
  const bytes: number[] = [];
  for (let offset = 0; offset < data.length; offset += 255) {
    const chunk = data.subarray(offset, offset + 255);
    bytes.push(chunk.length);
    for (const value of chunk) {
      bytes.push(value);
    }
  }
  bytes.push(0);
  return new Uint8Array(bytes);
}

function lzwEncode(minCodeSize: number, indices: Uint8Array): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;

  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;

  const dict = new Map<string, number>();
  const resetDict = (): void => {
    dict.clear();
    for (let i = 0; i < clearCode; i += 1) {
      dict.set(String.fromCharCode(i), i);
    }
    codeSize = minCodeSize + 1;
    nextCode = endCode + 1;
  };

  const out: number[] = [];
  let currentByte = 0;
  let bitsInByte = 0;

  const emit = (code: number): void => {
    let value = code;
    for (let bit = 0; bit < codeSize; bit += 1) {
      currentByte |= (value & 1) << bitsInByte;
      value >>= 1;
      bitsInByte += 1;
      if (bitsInByte === 8) {
        out.push(currentByte);
        currentByte = 0;
        bitsInByte = 0;
      }
    }
  };

  resetDict();
  emit(clearCode);

  let phrase = String.fromCharCode(indices[0]);

  for (let i = 1; i < indices.length; i += 1) {
    const symbol = String.fromCharCode(indices[i]);
    const extended = phrase + symbol;

    if (dict.has(extended)) {
      phrase = extended;
      continue;
    }

    emit(dict.get(phrase)!);

    if (nextCode < 4096) {
      dict.set(extended, nextCode);
      nextCode += 1;
      if (nextCode === 1 << codeSize && codeSize < 12) {
        codeSize += 1;
      }
    } else {
      emit(clearCode);
      resetDict();
    }

    phrase = symbol;
  }

  emit(dict.get(phrase)!);
  emit(endCode);

  if (bitsInByte > 0) {
    out.push(currentByte);
  }

  return new Uint8Array(out);
}

function frameToIndexed(
  frameRgba: Uint8ClampedArray,
  toIndex: (r: number, g: number, b: number, a: number) => number,
): Uint8Array {
  const indexed = new Uint8Array(frameRgba.length / 4);
  for (let i = 0, p = 0; i < frameRgba.length; i += 4, p += 1) {
    indexed[p] = toIndex(frameRgba[i], frameRgba[i + 1], frameRgba[i + 2], frameRgba[i + 3]);
  }
  return indexed;
}

export function encodeGif(frames: Uint8ClampedArray[], width: number, height: number, fps: number): Blob {
  if (frames.length === 0) {
    throw new Error('No frames to export.');
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Invalid GIF dimensions.');
  }
  if (width > 0xffff || height > 0xffff) {
    throw new Error('GIF dimensions exceed format limits.');
  }

  const expectedLength = width * height * 4;
  for (const frame of frames) {
    if (frame.length !== expectedLength) {
      throw new Error('Frame data does not match GIF dimensions.');
    }
  }

  const delay = Math.max(1, Math.round(100 / Math.max(1, fps)));
  const palette = buildAdaptivePalette(frames);
  const bytes: number[] = [];

  const push = (...values: number[]): void => {
    for (const value of values) {
      bytes.push(value);
    }
  };

  const header = Array.from(new TextEncoder().encode('GIF89a'));
  push(...header);

  const [w0, w1] = u16(width);
  const [h0, h1] = u16(height);
  push(w0, w1, h0, h1);

  // Global color table, 256 colors, color resolution 8-bit.
  push(0xf7, 0x00, 0x00);
  push(...palette.bytes);

  // Loop forever extension.
  push(0x21, 0xff, 0x0b);
  push(...Array.from(new TextEncoder().encode('NETSCAPE2.0')));
  push(0x03, 0x01, 0x00, 0x00, 0x00);

  for (const frame of frames) {
    const indexed = frameToIndexed(frame, palette.toIndex);
    const compressed = lzwEncode(8, indexed);
    const blocks = packSubBlocks(compressed);

    // Graphics control extension.
    const [d0, d1] = u16(delay);
    push(0x21, 0xf9, 0x04, 0x09, d0, d1, 0x00, 0x00);

    // Image descriptor.
    push(0x2c, 0x00, 0x00, 0x00, 0x00, w0, w1, h0, h1, 0x00);

    // LZW image data.
    push(0x08);
    push(...blocks);
  }

  push(0x3b);
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
}
