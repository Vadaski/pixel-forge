import type { EditorDocument, FrameData, LayerMeta } from './types';

const VERSION_PREFIX = 'pf';

export function createId(prefix: string): string {
  const seed = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36);
  return `${VERSION_PREFIX}-${prefix}-${time}-${seed}`;
}

export function createEmptyPixels(width: number, height: number): Uint8ClampedArray {
  return new Uint8ClampedArray(width * height * 4);
}

export function createLayer(name?: string): LayerMeta {
  return {
    id: createId('layer'),
    name: name ?? 'Layer',
    visible: true,
  };
}

export function createFrame(layers: LayerMeta[], width: number, height: number): FrameData {
  const layerPixels: Record<string, Uint8ClampedArray> = {};
  for (const layer of layers) {
    layerPixels[layer.id] = createEmptyPixels(width, height);
  }

  return {
    id: createId('frame'),
    layerPixels,
  };
}

export function createInitialDocument(width = 64, height = 64): EditorDocument {
  const baseLayer = createLayer('Layer 1');
  return {
    width,
    height,
    layers: [baseLayer],
    frames: [createFrame([baseLayer], width, height)],
  };
}

export function cloneDocument(doc: EditorDocument): EditorDocument {
  const layers = doc.layers.map((layer) => ({ ...layer }));
  const frames = doc.frames.map((frame) => {
    const layerPixels: Record<string, Uint8ClampedArray> = {};
    for (const layer of layers) {
      const source = frame.layerPixels[layer.id] ?? createEmptyPixels(doc.width, doc.height);
      layerPixels[layer.id] = new Uint8ClampedArray(source);
    }
    return {
      id: frame.id,
      layerPixels,
    };
  });

  return {
    width: doc.width,
    height: doc.height,
    layers,
    frames,
  };
}

export function resizeDocument(doc: EditorDocument, nextWidth: number, nextHeight: number): EditorDocument {
  const next = cloneDocument(doc);
  next.width = nextWidth;
  next.height = nextHeight;

  for (const frame of next.frames) {
    for (const layer of next.layers) {
      const prev = frame.layerPixels[layer.id] ?? createEmptyPixels(doc.width, doc.height);
      const resized = createEmptyPixels(nextWidth, nextHeight);
      const copyWidth = Math.min(doc.width, nextWidth);
      const copyHeight = Math.min(doc.height, nextHeight);

      for (let y = 0; y < copyHeight; y += 1) {
        for (let x = 0; x < copyWidth; x += 1) {
          const prevIdx = (y * doc.width + x) * 4;
          const nextIdx = (y * nextWidth + x) * 4;
          resized[nextIdx] = prev[prevIdx];
          resized[nextIdx + 1] = prev[prevIdx + 1];
          resized[nextIdx + 2] = prev[prevIdx + 2];
          resized[nextIdx + 3] = prev[prevIdx + 3];
        }
      }

      frame.layerPixels[layer.id] = resized;
    }
  }

  return next;
}
