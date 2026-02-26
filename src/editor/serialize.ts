import { createEmptyPixels, cloneDocument } from './document';
import type { EditorDocument, LayerMeta } from './types';

interface PixelForgeSaveV1 {
  version: 1;
  width: number;
  height: number;
  layers: LayerMeta[];
  frames: Array<{
    id: string;
    layerPixels: Record<string, string>;
  }>;
  palette: string[];
}

function uint8ToBase64(bytes: Uint8ClampedArray): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const bytes = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function serializeDocument(doc: EditorDocument, palette: string[]): string {
  const safeDoc = cloneDocument(doc);
  const data: PixelForgeSaveV1 = {
    version: 1,
    width: safeDoc.width,
    height: safeDoc.height,
    layers: safeDoc.layers,
    frames: safeDoc.frames.map((frame) => {
      const layerPixels: Record<string, string> = {};
      for (const layer of safeDoc.layers) {
        const pixels = frame.layerPixels[layer.id] ?? createEmptyPixels(safeDoc.width, safeDoc.height);
        layerPixels[layer.id] = uint8ToBase64(pixels);
      }
      return {
        id: frame.id,
        layerPixels,
      };
    }),
    palette,
  };

  return JSON.stringify(data, null, 2);
}

export function parseDocument(json: string): { doc: EditorDocument; palette: string[] } {
  const parsed = JSON.parse(json) as Partial<PixelForgeSaveV1>;

  if (parsed.version !== 1) {
    throw new Error('Unsupported Pixel Forge file version.');
  }
  if (!parsed.width || !parsed.height || !Array.isArray(parsed.layers) || !Array.isArray(parsed.frames)) {
    throw new Error('Invalid Pixel Forge file structure.');
  }

  const width = parsed.width;
  const height = parsed.height;
  if (width < 8 || height < 8 || width > 512 || height > 512) {
    throw new Error('Canvas size is outside supported bounds.');
  }

  const layers = parsed.layers.map((layer) => ({
    id: String(layer.id),
    name: String(layer.name),
    visible: Boolean(layer.visible),
  }));

  if (layers.length === 0) {
    throw new Error('Pixel Forge file requires at least one layer.');
  }

  const frames = parsed.frames.map((frame, frameIndex) => {
    const layerPixels: Record<string, Uint8ClampedArray> = {};

    for (const layer of layers) {
      const encoded = frame.layerPixels?.[layer.id];
      if (typeof encoded !== 'string') {
        layerPixels[layer.id] = createEmptyPixels(width, height);
        continue;
      }
      const decoded = base64ToUint8(encoded);
      const expected = width * height * 4;
      if (decoded.length !== expected) {
        throw new Error(`Frame ${frameIndex + 1} has invalid pixel payload.`);
      }
      layerPixels[layer.id] = decoded;
    }

    return {
      id: String(frame.id),
      layerPixels,
    };
  });

  if (frames.length === 0) {
    throw new Error('Pixel Forge file requires at least one frame.');
  }

  return {
    doc: {
      width,
      height,
      layers,
      frames,
    },
    palette: Array.isArray(parsed.palette) ? parsed.palette.filter((entry) => typeof entry === 'string') : [],
  };
}
