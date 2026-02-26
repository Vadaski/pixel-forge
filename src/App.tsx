import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SplashScreen from './components/SplashScreen';
import {
  cloneDocument,
  createEmptyPixels,
  createFrame,
  createId,
  createInitialDocument,
  createLayer,
  resizeDocument,
} from './editor/document';
import { downloadBlob, canvasToPngBlob } from './editor/export';
import { encodeGif } from './editor/gif';
import {
  clearSelection,
  colorAt,
  compositeFrame,
  drawEllipse,
  drawLine,
  drawRectangle,
  floodFill,
  hexToRgba,
  normalizeSelection,
  pickCompositeColor,
  rgbaToHex,
  setPixel,
  type RGBA,
} from './editor/pixelOps';
import { parseDocument, serializeDocument } from './editor/serialize';
import type { EditorDocument, SelectionRect, Tool } from './editor/types';

const CANVAS_SIZES = [8, 16, 32, 64, 128, 256, 512] as const;
const HISTORY_LIMIT = 2000;
const ZOOM_MIN = 2;
const ZOOM_MAX = 48;
const ZOOM_STEP = 0.25;
const PREVIEW_MAX_SIZE = 140;

const TOOL_OPTIONS: Array<{ id: Tool; label: string; shortcut: string; icon: string }> = [
  { id: 'pencil', label: 'Pencil', shortcut: 'P', icon: '✎' },
  { id: 'eraser', label: 'Eraser', shortcut: 'E', icon: '⌫' },
  { id: 'fill', label: 'Fill Bucket', shortcut: 'F', icon: '▦' },
  { id: 'select', label: 'Rect Select', shortcut: 'V', icon: '⬚' },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: '◉' },
  { id: 'line', label: 'Line', shortcut: 'L', icon: '╱' },
  { id: 'rectangle', label: 'Rectangle', shortcut: 'R', icon: '▭' },
  { id: 'ellipse', label: 'Ellipse', shortcut: 'O', icon: '◯' },
];

const DEFAULT_PALETTE = ['#0f172a', '#f8fafc', '#ef4444', '#22c55e', '#3b82f6', '#f59e0b', '#a855f7', '#ec4899'];

const PALETTE_PRESETS = {
  db32: {
    label: 'DB32',
    colors: [
      '#000000',
      '#222034',
      '#45283c',
      '#663931',
      '#8f563b',
      '#df7126',
      '#d9a066',
      '#eec39a',
      '#fbf236',
      '#99e550',
      '#6abe30',
      '#37946e',
      '#4b692f',
      '#524b24',
      '#323c39',
      '#3f3f74',
      '#306082',
      '#5b6ee1',
      '#639bff',
      '#5fcde4',
      '#cbdbfc',
      '#ffffff',
      '#9badb7',
      '#847e87',
      '#696a6a',
      '#595652',
      '#76428a',
      '#ac3232',
      '#d95763',
      '#d77bba',
      '#8f974a',
      '#8a6f30',
    ],
  },
  pico8: {
    label: 'Pico-8',
    colors: [
      '#000000',
      '#1d2b53',
      '#7e2553',
      '#008751',
      '#ab5236',
      '#5f574f',
      '#c2c3c7',
      '#fff1e8',
      '#ff004d',
      '#ffa300',
      '#ffec27',
      '#00e436',
      '#29adff',
      '#83769c',
      '#ff77a8',
      '#ffccaa',
    ],
  },
} as const;

type PalettePresetId = keyof typeof PALETTE_PRESETS;

interface InteractionState {
  drawing: boolean;
  changed: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  drawColor: RGBA;
  basePixels?: Uint8ClampedArray;
}

interface HistoryState {
  past: EditorDocument[];
  future: EditorDocument[];
}

function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function createFrameCanvas(doc: EditorDocument, frameIndex: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = doc.width;
  canvas.height = doc.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable.');
  }

  const pixels = compositeFrame(doc, frameIndex);
  const imageData = new ImageData(new Uint8ClampedArray(pixels), doc.width, doc.height);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function resolveLayerId(doc: EditorDocument, preferred: string): string {
  if (doc.layers.some((layer) => layer.id === preferred)) {
    return preferred;
  }
  return doc.layers[doc.layers.length - 1]?.id ?? '';
}

function resolveFrameIndex(doc: EditorDocument, preferred: number): number {
  if (doc.frames.length === 0) {
    return 0;
  }
  return clamp(preferred, 0, doc.frames.length - 1);
}

function resolvePalettePreset(colors: string[]): PalettePresetId | 'custom' {
  const normalized = colors.map((color) => color.toLowerCase());
  for (const presetId of Object.keys(PALETTE_PRESETS) as PalettePresetId[]) {
    const preset = PALETTE_PRESETS[presetId].colors;
    if (preset.length !== normalized.length) {
      continue;
    }
    let matches = true;
    for (let index = 0; index < preset.length; index += 1) {
      if (preset[index] !== normalized[index]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return presetId;
    }
  }
  return 'custom';
}

export default function App() {
  const initialDoc = useMemo(() => createInitialDocument(64, 64), []);
  const docRef = useRef<EditorDocument>(initialDoc);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenImageDataRef = useRef<ImageData | null>(null);
  const previewOffscreenRef = useRef<HTMLCanvasElement | null>(null);
  const previewImageDataRef = useRef<ImageData | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const renderFrameRef = useRef<number | null>(null);
  const previewFrameRef = useRef<number | null>(null);
  const previewClockRef = useRef<number>(0);
  const previewLastTimeRef = useRef<number | null>(null);

  const [docVersion, setDocVersion] = useState(0);
  const [activeLayerId, setActiveLayerId] = useState(initialDoc.layers[0].id);
  const [activeFrameIndex, setActiveFrameIndex] = useState(0);
  const [previewFrameIndex, setPreviewFrameIndex] = useState(0);
  const [tool, setTool] = useState<Tool>('pencil');
  const [primaryColor, setPrimaryColor] = useState('#ef4444');
  const [secondaryColor, setSecondaryColor] = useState('#0f172a');
  const [palette, setPalette] = useState<string[]>(DEFAULT_PALETTE);
  const [palettePreset, setPalettePreset] = useState<PalettePresetId | 'custom'>('custom');
  const [paletteDraft, setPaletteDraft] = useState('#14b8a6');
  const [zoom, setZoom] = useState(12);
  const [fps, setFps] = useState(12);
  const [playing, setPlaying] = useState(false);
  const [onionSkin, setOnionSkin] = useState(true);
  const [spriteColumns, setSpriteColumns] = useState(4);
  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [draggingLayerId, setDraggingLayerId] = useState<string | null>(null);
  const [layerDropTarget, setLayerDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const [status, setStatus] = useState('Ready');

  const interactionRef = useRef<InteractionState>({
    drawing: false,
    changed: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    drawColor: [0, 0, 0, 255],
  });

  const historyRef = useRef<HistoryState>({
    past: [cloneDocument(initialDoc)],
    future: [],
  });

  const safeFrameIndex = resolveFrameIndex(docRef.current, activeFrameIndex);
  const safeLayerId = resolveLayerId(docRef.current, activeLayerId);
  const safePreviewFrameIndex = resolveFrameIndex(docRef.current, previewFrameIndex);

  useEffect(() => {
    const doc = docRef.current;
    const targetFrameIndex = resolveFrameIndex(doc, activeFrameIndex);
    if (targetFrameIndex !== activeFrameIndex) {
      setActiveFrameIndex(targetFrameIndex);
    }

    const targetLayerId = resolveLayerId(doc, activeLayerId);
    if (targetLayerId && targetLayerId !== activeLayerId) {
      setActiveLayerId(targetLayerId);
    }
  }, [docVersion, activeFrameIndex, activeLayerId]);

  useEffect(() => {
    const targetPreviewFrameIndex = resolveFrameIndex(docRef.current, previewFrameIndex);
    if (targetPreviewFrameIndex !== previewFrameIndex) {
      setPreviewFrameIndex(targetPreviewFrameIndex);
    }
  }, [docVersion, previewFrameIndex]);

  useEffect(() => {
    if (!playing) {
      setPreviewFrameIndex(safeFrameIndex);
    }
  }, [playing, safeFrameIndex]);

  const recordHistory = useCallback((message: string): void => {
    const history = historyRef.current;
    history.past.push(cloneDocument(docRef.current));
    if (history.past.length > HISTORY_LIMIT) {
      history.past.shift();
    }
    history.future = [];
    setDocVersion((value) => value + 1);
    setStatus(message);
  }, []);

  const replaceDocument = useCallback((next: EditorDocument, nextPalette?: string[]): void => {
    docRef.current = next;
    historyRef.current = {
      past: [cloneDocument(next)],
      future: [],
    };
    setActiveFrameIndex(0);
    setPreviewFrameIndex(0);
    setActiveLayerId(next.layers[next.layers.length - 1].id);
    setSelection(null);
    if (nextPalette && nextPalette.length > 0) {
      const normalized = nextPalette.map((color) => color.toLowerCase());
      setPalette(normalized);
      setPalettePreset(resolvePalettePreset(normalized));
    }
    setDocVersion((value) => value + 1);
  }, []);

  const undo = useCallback(() => {
    const history = historyRef.current;
    if (history.past.length <= 1) {
      setStatus('Undo stack is empty.');
      return;
    }

    const current = history.past.pop();
    if (!current) {
      return;
    }

    history.future.push(current);
    const previous = history.past[history.past.length - 1];
    if (!previous) {
      return;
    }

    docRef.current = cloneDocument(previous);
    setSelection(null);
    setDocVersion((value) => value + 1);
    setStatus('Undo');
  }, []);

  const redo = useCallback(() => {
    const history = historyRef.current;
    if (history.future.length === 0) {
      setStatus('Redo stack is empty.');
      return;
    }

    const next = history.future.pop();
    if (!next) {
      return;
    }

    const snapshot = cloneDocument(next);
    history.past.push(snapshot);
    docRef.current = cloneDocument(next);
    setSelection(null);
    setDocVersion((value) => value + 1);
    setStatus('Redo');
  }, []);

  const getPixelPoint = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>, clampToBounds = false): { x: number; y: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return null;
      }

      const rect = canvas.getBoundingClientRect();
      const x = Math.floor((event.clientX - rect.left) / zoom);
      const y = Math.floor((event.clientY - rect.top) / zoom);
      const doc = docRef.current;

      if (clampToBounds) {
        return {
          x: clamp(x, 0, doc.width - 1),
          y: clamp(y, 0, doc.height - 1),
        };
      }

      if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
        return null;
      }

      return { x, y };
    },
    [zoom],
  );

  const renderCanvasNow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const doc = docRef.current;
    const frameIndex = resolveFrameIndex(doc, safeFrameIndex);
    const width = Math.max(1, Math.round(doc.width * zoom));
    const height = Math.max(1, Math.round(doc.height * zoom));

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    if (!offscreenRef.current) {
      offscreenRef.current = document.createElement('canvas');
    }
    const offscreen = offscreenRef.current;
    if (offscreen.width !== doc.width || offscreen.height !== doc.height) {
      offscreen.width = doc.width;
      offscreen.height = doc.height;
    }

    const offCtx = offscreen.getContext('2d');
    if (!offCtx) {
      return;
    }

    if (
      !offscreenImageDataRef.current ||
      offscreenImageDataRef.current.width !== doc.width ||
      offscreenImageDataRef.current.height !== doc.height
    ) {
      offscreenImageDataRef.current = offCtx.createImageData(doc.width, doc.height);
    }
    const imageData = offscreenImageDataRef.current;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, width, height);

    const drawPixels = (pixels: Uint8ClampedArray, alpha: number) => {
      imageData.data.set(pixels);
      offCtx.putImageData(imageData, 0, 0);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(offscreen, 0, 0, width, height);
      ctx.restore();
    };

    if (onionSkin && doc.frames.length > 1) {
      if (frameIndex > 0) {
        drawPixels(compositeFrame(doc, frameIndex - 1), 0.25);
      }
      if (frameIndex < doc.frames.length - 1) {
        drawPixels(compositeFrame(doc, frameIndex + 1), 0.25);
      }
    }

    drawPixels(compositeFrame(doc, frameIndex), 1);

    const gridAlpha = clamp((zoom - 2) / 16, 0, 0.18);
    if (gridAlpha > 0.015) {
      ctx.beginPath();
      ctx.strokeStyle = `rgba(200, 220, 255, ${gridAlpha.toFixed(3)})`;
      ctx.lineWidth = 1;
      for (let x = 0; x <= doc.width; x += 1) {
        const px = x * zoom + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
      }
      for (let y = 0; y <= doc.height; y += 1) {
        const py = y * zoom + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(width, py);
      }
      ctx.stroke();
    }

    if (selection) {
      ctx.save();
      ctx.setLineDash([8, 4]);
      ctx.strokeStyle = '#3fb950';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        selection.x * zoom + 1,
        selection.y * zoom + 1,
        Math.max(1, selection.width * zoom - 2),
        Math.max(1, selection.height * zoom - 2),
      );
      ctx.restore();
    }
  }, [onionSkin, safeFrameIndex, selection, zoom]);

  const requestRender = useCallback(() => {
    if (renderFrameRef.current !== null) {
      return;
    }
    renderFrameRef.current = window.requestAnimationFrame(() => {
      renderFrameRef.current = null;
      renderCanvasNow();
    });
  }, [renderCanvasNow]);

  useEffect(() => {
    requestRender();
  }, [requestRender, docVersion]);

  useEffect(
    () => () => {
      if (renderFrameRef.current !== null) {
        window.cancelAnimationFrame(renderFrameRef.current);
      }
      if (previewFrameRef.current !== null) {
        window.cancelAnimationFrame(previewFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!playing) {
      previewClockRef.current = 0;
      previewLastTimeRef.current = null;
      if (previewFrameRef.current !== null) {
        window.cancelAnimationFrame(previewFrameRef.current);
        previewFrameRef.current = null;
      }
      return;
    }

    const tick = (timestamp: number) => {
      const total = docRef.current.frames.length;
      const frameDuration = 1000 / Math.max(1, fps);
      const previous = previewLastTimeRef.current ?? timestamp;
      const delta = timestamp - previous;
      previewLastTimeRef.current = timestamp;
      previewClockRef.current += delta;

      if (total > 0 && previewClockRef.current >= frameDuration) {
        const step = Math.floor(previewClockRef.current / frameDuration);
        previewClockRef.current -= step * frameDuration;
        setPreviewFrameIndex((index) => (index + step) % total);
      }

      previewFrameRef.current = window.requestAnimationFrame(tick);
    };

    previewFrameRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (previewFrameRef.current !== null) {
        window.cancelAnimationFrame(previewFrameRef.current);
        previewFrameRef.current = null;
      }
      previewClockRef.current = 0;
      previewLastTimeRef.current = null;
    };
  }, [playing, fps]);

  const renderPreviewCanvas = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) {
      return;
    }

    const doc = docRef.current;
    const frameIndex = resolveFrameIndex(doc, safePreviewFrameIndex);
    const scale = Math.max(1, Math.floor(PREVIEW_MAX_SIZE / Math.max(doc.width, doc.height)));
    const width = doc.width * scale;
    const height = doc.height * scale;

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    if (!previewOffscreenRef.current) {
      previewOffscreenRef.current = document.createElement('canvas');
    }
    const previewOffscreen = previewOffscreenRef.current;
    if (previewOffscreen.width !== doc.width || previewOffscreen.height !== doc.height) {
      previewOffscreen.width = doc.width;
      previewOffscreen.height = doc.height;
    }

    const offCtx = previewOffscreen.getContext('2d');
    if (!offCtx) {
      return;
    }

    if (
      !previewImageDataRef.current ||
      previewImageDataRef.current.width !== doc.width ||
      previewImageDataRef.current.height !== doc.height
    ) {
      previewImageDataRef.current = offCtx.createImageData(doc.width, doc.height);
    }

    const pixels = compositeFrame(doc, frameIndex);
    previewImageDataRef.current.data.set(pixels);
    offCtx.putImageData(previewImageDataRef.current, 0, 0);

    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(previewOffscreen, 0, 0, width, height);
  }, [safePreviewFrameIndex]);

  useEffect(() => {
    renderPreviewCanvas();
  }, [renderPreviewCanvas, docVersion]);

  const applyToolStroke = useCallback(
    (x: number, y: number, color: RGBA) => {
      const doc = docRef.current;
      const frameIndex = resolveFrameIndex(doc, safeFrameIndex);
      const layerId = resolveLayerId(doc, safeLayerId);
      const pixels = doc.frames[frameIndex]?.layerPixels[layerId];
      if (!pixels) {
        return false;
      }
      return setPixel(pixels, doc.width, doc.height, x, y, color);
    },
    [safeFrameIndex, safeLayerId],
  );

  const applyZoomAtPoint = useCallback(
    (nextZoom: number, clientX?: number, clientY?: number) => {
      const clampedZoom = clamp(nextZoom, ZOOM_MIN, ZOOM_MAX);
      if (Math.abs(clampedZoom - zoom) < 0.001) {
        return;
      }

      const viewport = viewportRef.current;
      if (!viewport || clientX === undefined || clientY === undefined) {
        setZoom(clampedZoom);
        return;
      }

      const rect = viewport.getBoundingClientRect();
      const offsetX = clientX - rect.left;
      const offsetY = clientY - rect.top;
      const worldX = (viewport.scrollLeft + offsetX) / zoom;
      const worldY = (viewport.scrollTop + offsetY) / zoom;
      setZoom(clampedZoom);

      window.requestAnimationFrame(() => {
        viewport.scrollLeft = worldX * clampedZoom - offsetX;
        viewport.scrollTop = worldY * clampedZoom - offsetY;
      });
    },
    [zoom],
  );

  const handleCanvasWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      event.preventDefault();
      const intensity = event.ctrlKey ? 0.0035 : 0.0018;
      const factor = Math.exp(-event.deltaY * intensity);
      applyZoomAtPoint(zoom * factor, event.clientX, event.clientY);
    },
    [applyZoomAtPoint, zoom],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const point = getPixelPoint(event, false);
      if (!point) {
        return;
      }

      event.currentTarget.setPointerCapture(event.pointerId);

      const doc = docRef.current;
      const frameIndex = resolveFrameIndex(doc, safeFrameIndex);
      const layerId = resolveLayerId(doc, safeLayerId);
      const pixels = doc.frames[frameIndex]?.layerPixels[layerId];
      if (!pixels) {
        return;
      }

      const pointerColor = event.button === 2 ? hexToRgba(secondaryColor) : hexToRgba(primaryColor);

      if (tool === 'eyedropper') {
        const picked = pickCompositeColor(doc, frameIndex, point.x, point.y);
        if (picked[3] > 0) {
          setPrimaryColor(rgbaToHex(picked[0], picked[1], picked[2]));
          setStatus(`Picked ${rgbaToHex(picked[0], picked[1], picked[2])}`);
        } else {
          setStatus('Picked transparent pixel.');
        }
        return;
      }

      if (tool === 'fill') {
        const changed = floodFill(pixels, doc.width, doc.height, point.x, point.y, pointerColor);
        if (changed) {
          recordHistory('Bucket fill');
        }
        requestRender();
        return;
      }

      if (tool === 'select') {
        interactionRef.current = {
          drawing: true,
          changed: false,
          startX: point.x,
          startY: point.y,
          lastX: point.x,
          lastY: point.y,
          drawColor: pointerColor,
        };
        setSelection(normalizeSelection(point.x, point.y, point.x, point.y));
        return;
      }

      interactionRef.current = {
        drawing: true,
        changed: false,
        startX: point.x,
        startY: point.y,
        lastX: point.x,
        lastY: point.y,
        drawColor: pointerColor,
        basePixels: tool === 'line' || tool === 'rectangle' || tool === 'ellipse' ? new Uint8ClampedArray(pixels) : undefined,
      };

      if (tool === 'pencil' || tool === 'eraser') {
        const paintColor: RGBA = tool === 'eraser' ? [0, 0, 0, 0] : pointerColor;
        const changed = applyToolStroke(point.x, point.y, paintColor);
        interactionRef.current.changed = changed;
      }

      requestRender();
    },
    [
      getPixelPoint,
      safeFrameIndex,
      safeLayerId,
      secondaryColor,
      primaryColor,
      tool,
      recordHistory,
      requestRender,
      applyToolStroke,
    ],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const interaction = interactionRef.current;
      if (!interaction.drawing) {
        return;
      }

      const point = getPixelPoint(event, true);
      if (!point) {
        return;
      }

      const doc = docRef.current;
      const frameIndex = resolveFrameIndex(doc, safeFrameIndex);
      const layerId = resolveLayerId(doc, safeLayerId);
      const pixels = doc.frames[frameIndex]?.layerPixels[layerId];
      if (!pixels) {
        return;
      }

      if (tool === 'select') {
        setSelection(normalizeSelection(interaction.startX, interaction.startY, point.x, point.y));
        return;
      }

      if (tool === 'pencil' || tool === 'eraser') {
        const paintColor: RGBA = tool === 'eraser' ? [0, 0, 0, 0] : interaction.drawColor;
        interaction.changed =
          drawLine(
            pixels,
            doc.width,
            doc.height,
            interaction.lastX,
            interaction.lastY,
            point.x,
            point.y,
            paintColor,
          ) || interaction.changed;
        interaction.lastX = point.x;
        interaction.lastY = point.y;
        requestRender();
        return;
      }

      if (tool === 'line' || tool === 'rectangle' || tool === 'ellipse') {
        if (!interaction.basePixels) {
          return;
        }

        pixels.set(interaction.basePixels);
        let changed = false;
        if (tool === 'line') {
          changed = drawLine(
            pixels,
            doc.width,
            doc.height,
            interaction.startX,
            interaction.startY,
            point.x,
            point.y,
            interaction.drawColor,
          );
        }
        if (tool === 'rectangle') {
          changed = drawRectangle(
            pixels,
            doc.width,
            doc.height,
            interaction.startX,
            interaction.startY,
            point.x,
            point.y,
            interaction.drawColor,
          );
        }
        if (tool === 'ellipse') {
          changed = drawEllipse(
            pixels,
            doc.width,
            doc.height,
            interaction.startX,
            interaction.startY,
            point.x,
            point.y,
            interaction.drawColor,
          );
        }

        interaction.changed = changed || interaction.changed;
        interaction.lastX = point.x;
        interaction.lastY = point.y;
        requestRender();
      }
    },
    [getPixelPoint, requestRender, safeFrameIndex, safeLayerId, tool],
  );

  const handlePointerUp = useCallback(() => {
    const interaction = interactionRef.current;
    if (!interaction.drawing) {
      return;
    }

    interaction.drawing = false;

    if (tool === 'select') {
      setStatus('Selection updated');
      return;
    }

    if (interaction.changed) {
      recordHistory('Stroke committed');
    }

    interaction.basePixels = undefined;
  }, [recordHistory, tool]);

  const addLayer = useCallback(() => {
    const doc = docRef.current;
    const layer = createLayer(`Layer ${doc.layers.length + 1}`);
    doc.layers.push(layer);
    for (const frame of doc.frames) {
      frame.layerPixels[layer.id] = createEmptyPixels(doc.width, doc.height);
    }
    setActiveLayerId(layer.id);
    recordHistory('Layer added');
  }, [recordHistory]);

  const deleteLayer = useCallback(() => {
    const doc = docRef.current;
    if (doc.layers.length <= 1) {
      setStatus('At least one layer is required.');
      return;
    }

    const targetId = resolveLayerId(doc, safeLayerId);
    const targetIndex = doc.layers.findIndex((layer) => layer.id === targetId);
    if (targetIndex < 0) {
      return;
    }

    doc.layers.splice(targetIndex, 1);
    for (const frame of doc.frames) {
      delete frame.layerPixels[targetId];
    }

    const nextLayer = doc.layers[Math.max(0, targetIndex - 1)] ?? doc.layers[doc.layers.length - 1];
    setActiveLayerId(nextLayer.id);
    recordHistory('Layer deleted');
  }, [recordHistory, safeLayerId]);

  const reorderLayers = useCallback(
    (dragLayerId: string, targetLayerId: string, position: 'before' | 'after') => {
      if (dragLayerId === targetLayerId) {
        return;
      }

      const doc = docRef.current;
      const displayOrder = [...doc.layers].reverse().map((layer) => layer.id);
      const dragIndex = displayOrder.indexOf(dragLayerId);
      const targetIndex = displayOrder.indexOf(targetLayerId);
      if (dragIndex < 0 || targetIndex < 0) {
        return;
      }

      const nextOrder = [...displayOrder];
      nextOrder.splice(dragIndex, 1);

      const adjustedTargetIndex = nextOrder.indexOf(targetLayerId);
      const insertIndex = position === 'before' ? adjustedTargetIndex : adjustedTargetIndex + 1;
      nextOrder.splice(insertIndex, 0, dragLayerId);

      const layerMap = new Map(doc.layers.map((layer) => [layer.id, layer] as const));
      doc.layers = [...nextOrder].reverse().map((id) => layerMap.get(id)).filter((layer): layer is NonNullable<typeof layer> => Boolean(layer));

      setLayerDropTarget(null);
      setDraggingLayerId(null);
      recordHistory('Layer order changed');
    },
    [recordHistory],
  );

  const toggleLayerVisibility = useCallback(
    (layerId: string) => {
      const doc = docRef.current;
      const layer = doc.layers.find((entry) => entry.id === layerId);
      if (!layer) {
        return;
      }
      layer.visible = !layer.visible;
      recordHistory(layer.visible ? 'Layer shown' : 'Layer hidden');
    },
    [recordHistory],
  );

  const addFrame = useCallback(() => {
    const doc = docRef.current;
    const index = resolveFrameIndex(doc, safeFrameIndex);
    const frame = createFrame(doc.layers, doc.width, doc.height);
    doc.frames.splice(index + 1, 0, frame);
    setActiveFrameIndex(index + 1);
    recordHistory('Frame added');
  }, [recordHistory, safeFrameIndex]);

  const duplicateFrame = useCallback(() => {
    const doc = docRef.current;
    const index = resolveFrameIndex(doc, safeFrameIndex);
    const source = doc.frames[index];
    if (!source) {
      return;
    }

    const layerPixels: Record<string, Uint8ClampedArray> = {};
    for (const layer of doc.layers) {
      layerPixels[layer.id] = new Uint8ClampedArray(source.layerPixels[layer.id]);
    }

    doc.frames.splice(index + 1, 0, {
      id: createId('frame'),
      layerPixels,
    });

    setActiveFrameIndex(index + 1);
    recordHistory('Frame duplicated');
  }, [recordHistory, safeFrameIndex]);

  const deleteFrame = useCallback(() => {
    const doc = docRef.current;
    if (doc.frames.length <= 1) {
      setStatus('At least one frame is required.');
      return;
    }

    const index = resolveFrameIndex(doc, safeFrameIndex);
    doc.frames.splice(index, 1);
    setActiveFrameIndex(clamp(index - 1, 0, doc.frames.length - 1));
    recordHistory('Frame deleted');
  }, [recordHistory, safeFrameIndex]);

  const clearSelectedArea = useCallback(() => {
    const currentSelection = selection;
    if (!currentSelection) {
      setStatus('No active selection.');
      return;
    }

    const doc = docRef.current;
    const frame = doc.frames[resolveFrameIndex(doc, safeFrameIndex)];
    if (!frame) {
      return;
    }

    const layerId = resolveLayerId(doc, safeLayerId);
    const pixels = frame.layerPixels[layerId];
    if (!pixels) {
      return;
    }

    const changed = clearSelection(pixels, doc.width, doc.height, currentSelection);
    if (changed) {
      recordHistory('Selection erased');
      setSelection(null);
    }
  }, [recordHistory, safeFrameIndex, safeLayerId, selection]);

  const resizeCanvas = useCallback(
    (nextSize: number) => {
      const doc = docRef.current;
      if (doc.width === nextSize && doc.height === nextSize) {
        return;
      }
      docRef.current = resizeDocument(doc, nextSize, nextSize);
      setSelection(null);
      recordHistory(`Canvas resized to ${nextSize}x${nextSize}`);
    },
    [recordHistory],
  );

  const exportPng = useCallback(async () => {
    try {
      const doc = docRef.current;
      const canvas = createFrameCanvas(doc, resolveFrameIndex(doc, safeFrameIndex));
      const blob = await canvasToPngBlob(canvas);
      downloadBlob(blob, `pixel-forge-frame-${safeFrameIndex + 1}.png`);
      setStatus('PNG exported');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'PNG export failed.');
    }
  }, [safeFrameIndex]);

  const exportSpriteSheet = useCallback(async () => {
    try {
      const doc = docRef.current;
      const columns = clamp(Math.floor(spriteColumns) || 1, 1, 64);
      const rows = Math.ceil(doc.frames.length / columns);
      const sheet = document.createElement('canvas');
      sheet.width = columns * doc.width;
      sheet.height = rows * doc.height;

      const ctx = sheet.getContext('2d');
      if (!ctx) {
        throw new Error('Canvas context unavailable.');
      }

      for (let index = 0; index < doc.frames.length; index += 1) {
        const frameCanvas = createFrameCanvas(doc, index);
        const col = index % columns;
        const row = Math.floor(index / columns);
        ctx.drawImage(frameCanvas, col * doc.width, row * doc.height);
      }

      const blob = await canvasToPngBlob(sheet);
      downloadBlob(blob, `pixel-forge-spritesheet-${columns}col.png`);
      setStatus('Sprite sheet exported');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Sprite sheet export failed.');
    }
  }, [spriteColumns]);

  const exportGif = useCallback(() => {
    try {
      const doc = docRef.current;
      const frames = doc.frames.map((_, index) => compositeFrame(doc, index));
      const blob = encodeGif(frames, doc.width, doc.height, fps);
      downloadBlob(blob, 'pixel-forge-animation.gif');
      setStatus('GIF exported');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'GIF export failed.');
    }
  }, [fps]);

  const saveJson = useCallback(() => {
    const json = serializeDocument(docRef.current, palette);
    const blob = new Blob([json], { type: 'application/json' });
    downloadBlob(blob, 'pixel-forge-project.pforge.json');
    setStatus('Project saved');
  }, [palette]);

  const loadJson = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) {
        return;
      }

      try {
        const text = await file.text();
        const parsed = parseDocument(text);
        replaceDocument(parsed.doc, parsed.palette);
        setStatus('Project loaded');
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Unable to load project.');
      } finally {
        event.target.value = '';
      }
    },
    [replaceDocument],
  );

  const applyPalettePreset = useCallback((presetId: PalettePresetId) => {
    const colors = [...PALETTE_PRESETS[presetId].colors];
    setPalette(colors);
    setPalettePreset(presetId);
    setPrimaryColor(colors[0]);
    setSecondaryColor(colors[1] ?? colors[0]);
    setStatus(`${PALETTE_PRESETS[presetId].label} palette loaded`);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTextField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true ||
        target instanceof HTMLSelectElement;

      const key = event.key.toLowerCase();
      const meta = event.metaKey || event.ctrlKey;

      if (meta && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }

      if (meta && key === 'y') {
        event.preventDefault();
        redo();
        return;
      }

      if (isTextField) {
        return;
      }

      if (event.key === 'Delete') {
        event.preventDefault();
        clearSelectedArea();
        return;
      }

      if (event.key === 'Escape') {
        setSelection(null);
        setStatus('Selection cleared');
        return;
      }

      if (key === 'x') {
        event.preventDefault();
        const first = primaryColor;
        setPrimaryColor(secondaryColor);
        setSecondaryColor(first);
        return;
      }

      for (const entry of TOOL_OPTIONS) {
        if (key === entry.shortcut.toLowerCase()) {
          event.preventDefault();
          setTool(entry.id);
          setStatus(`${entry.label} tool`);
          return;
        }
      }

      if (key === '[') {
        event.preventDefault();
        setActiveFrameIndex((index) => Math.max(0, index - 1));
      }

      if (key === ']') {
        event.preventDefault();
        setActiveFrameIndex((index) => Math.min(docRef.current.frames.length - 1, index + 1));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [clearSelectedArea, redo, undo, primaryColor, secondaryColor]);

  const activeColorPreview = useMemo(() => {
    const doc = docRef.current;
    const frame = doc.frames[resolveFrameIndex(doc, safeFrameIndex)];
    const layerId = resolveLayerId(doc, safeLayerId);
    const pixels = frame?.layerPixels[layerId];
    if (!pixels || !selection) {
      return null;
    }
    return colorAt(pixels, doc.width, selection.x, selection.y);
  }, [docVersion, safeFrameIndex, safeLayerId, selection]);

  const canUndo = historyRef.current.past.length > 1;
  const canRedo = historyRef.current.future.length > 0;
  const doc = docRef.current;
  const displayLayers = [...doc.layers].reverse();
  const zoomLabel = `${zoom.toFixed(2)}x`;
  const zoomPercentLabel = `${Math.round(zoom * 100)}%`;

  return (
    <SplashScreen>
    <div className="flex h-full w-full overflow-hidden text-slate-100">
      <aside className="w-64 shrink-0 border-r border-slate-800/80 bg-[color:var(--panel)] p-4">
        <h1 className="text-xl font-semibold tracking-wide">Pixel Forge</h1>
        <p className="mt-1 text-xs text-slate-400">Pixel editor with layers, timeline, onion skin, and exports.</p>

        <section className="mt-4 space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-slate-400">Tools</h2>
          <div className="grid grid-cols-1 gap-2">
            {TOOL_OPTIONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setTool(entry.id)}
                title={`${entry.label} (${entry.shortcut})`}
                className={cn(
                  'group flex items-center justify-between rounded-md border px-2 py-2 text-left text-sm transition',
                  tool === entry.id
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                    : 'border-slate-700 bg-slate-800/80 hover:border-slate-500',
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded border border-slate-600 bg-slate-950/70 text-base leading-none">
                    {entry.icon}
                  </span>
                  <span>{entry.label}</span>
                </span>
                <span className="rounded border border-slate-600 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 opacity-0 transition-opacity group-hover:opacity-100">
                  {entry.shortcut}
                </span>
              </button>
            ))}
          </div>
        </section>

        <section className="mt-5 space-y-3">
          <h2 className="text-xs uppercase tracking-wider text-slate-400">Color</h2>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-2 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs">
              <span>Primary</span>
              <input
                type="color"
                value={primaryColor}
                onChange={(event) => setPrimaryColor(event.target.value)}
                className="h-7 w-7 border-0 bg-transparent p-0"
              />
            </label>
            <label className="flex items-center gap-2 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs">
              <span>Secondary</span>
              <input
                type="color"
                value={secondaryColor}
                onChange={(event) => setSecondaryColor(event.target.value)}
                className="h-7 w-7 border-0 bg-transparent p-0"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] uppercase tracking-wider text-slate-400">Pixel Art Palettes</div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(PALETTE_PRESETS) as PalettePresetId[]).map((presetId) => (
                <button
                  key={presetId}
                  type="button"
                  onClick={() => applyPalettePreset(presetId)}
                  className={cn(
                    'rounded border px-2 py-1 text-[11px]',
                    palettePreset === presetId
                      ? 'border-emerald-300 bg-emerald-500/15 text-emerald-100'
                      : 'border-slate-700 bg-slate-800 hover:border-slate-500',
                  )}
                >
                  {PALETTE_PRESETS[presetId].label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-8 gap-1">
            {palette.map((color) => (
              <button
                key={color}
                type="button"
                onClick={() => setPrimaryColor(color)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setPalette((prev) => {
                    if (prev.length <= 1) {
                      return prev;
                    }
                    setPalettePreset('custom');
                    return prev.filter((entry) => entry !== color);
                  });
                }}
                title="Click to use, right click to remove"
                className={cn(
                  'h-6 rounded border transition',
                  primaryColor === color ? 'border-emerald-300' : 'border-slate-600',
                )}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <p className="text-[10px] text-slate-500">Click a swatch to paint. Right click to remove it from custom palettes.</p>

          <div className="flex items-center gap-2">
            <input
              type="color"
              value={paletteDraft}
              onChange={(event) => setPaletteDraft(event.target.value)}
              className="h-8 w-10 rounded border border-slate-600 bg-transparent p-0"
            />
            <button
              type="button"
              onClick={() => {
                const normalized = paletteDraft.toLowerCase();
                setPalette((prev) => {
                  if (prev.includes(normalized)) {
                    return prev;
                  }
                  setPalettePreset('custom');
                  return [...prev, normalized];
                });
              }}
              className="rounded border border-slate-600 bg-slate-800 px-3 py-1 text-xs hover:border-slate-400"
            >
              Add Palette Color
            </button>
          </div>
        </section>

        <section className="mt-5 space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-slate-400">History</h2>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!canUndo}
              onClick={undo}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 text-xs disabled:opacity-40"
            >
              Undo (Ctrl/Cmd+Z)
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={redo}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 text-xs disabled:opacity-40"
            >
              Redo (Ctrl/Cmd+Shift+Z)
            </button>
          </div>
          <p className="text-xs text-slate-500">History depth configured for {HISTORY_LIMIT} actions.</p>
        </section>

        <section className="mt-5 space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-slate-400">Project</h2>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={saveJson}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-2 text-xs hover:border-slate-400"
            >
              Save JSON
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-2 text-xs hover:border-slate-400"
            >
              Load JSON
            </button>
          </div>
          <input ref={fileInputRef} type="file" className="hidden" accept=".json,application/json" onChange={loadJson} />
        </section>

        <section className="mt-5 space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-slate-400">Export</h2>
          <button
            type="button"
            onClick={exportPng}
            className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-2 text-xs hover:border-slate-400"
          >
            Export PNG (Current Frame)
          </button>
          <button
            type="button"
            onClick={exportGif}
            className="w-full rounded border border-slate-700 bg-slate-800 px-3 py-2 text-xs hover:border-slate-400"
          >
            Export GIF (All Frames)
          </button>
          <div className="flex items-center gap-2">
            <label className="text-xs text-slate-400">Columns</label>
            <input
              type="number"
              min={1}
              max={64}
              value={spriteColumns}
              onChange={(event) => setSpriteColumns(Number.parseInt(event.target.value, 10) || 1)}
              className="w-16 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs"
            />
            <button
              type="button"
              onClick={exportSpriteSheet}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 text-xs hover:border-slate-400"
            >
              Export Sprite Sheet
            </button>
          </div>
        </section>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-slate-800/80 bg-[color:var(--panel-soft)] px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded bg-slate-800 px-2 py-1">Canvas: {doc.width}x{doc.height}</span>
            <label className="flex items-center gap-2">
              Size
              <select
                value={doc.width}
                onChange={(event) => resizeCanvas(Number.parseInt(event.target.value, 10))}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1"
              >
                {CANVAS_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}x{size}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              Zoom
              <input
                type="range"
                min={ZOOM_MIN}
                max={ZOOM_MAX}
                step={ZOOM_STEP}
                value={zoom}
                onChange={(event) => applyZoomAtPoint(Number.parseFloat(event.target.value))}
              />
              <span>{zoomLabel}</span>
            </label>
          </div>
          <div className="text-right text-slate-300">{status}</div>
        </header>

        <section
          ref={viewportRef}
          onWheel={handleCanvasWheel}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-950/60 p-6"
        >
          <div className="pointer-events-none absolute right-6 top-4 rounded border border-slate-600 bg-slate-900/90 px-2 py-1 text-[11px] text-slate-200">
            Zoom {zoomLabel} ({zoomPercentLabel})
          </div>
          <canvas
            ref={canvasRef}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="rounded-md border border-slate-700 shadow-[0_0_50px_rgba(15,23,42,0.7)] [image-rendering:pixelated]"
          />
        </section>

        <section className="border-t border-slate-800/80 bg-[color:var(--panel-soft)] p-3">
          <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={addFrame}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 hover:border-slate-400"
            >
              + Frame
            </button>
            <button
              type="button"
              onClick={duplicateFrame}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 hover:border-slate-400"
            >
              Duplicate Frame
            </button>
            <button
              type="button"
              onClick={deleteFrame}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-1 hover:border-slate-400"
            >
              Delete Frame
            </button>
            <button
              type="button"
              onClick={() => setPlaying((value) => !value)}
              className={cn(
                'rounded border px-3 py-1',
                playing ? 'border-emerald-300 bg-emerald-500/20' : 'border-slate-700 bg-slate-800 hover:border-slate-400',
              )}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <label className="flex items-center gap-2">
              FPS
              <input
                type="number"
                min={1}
                max={60}
                value={fps}
                onChange={(event) => setFps(clamp(Number.parseInt(event.target.value, 10) || 1, 1, 60))}
                className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1"
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={onionSkin}
                onChange={(event) => setOnionSkin(event.target.checked)}
              />
              Onion Skin
            </label>
            <span className="text-slate-400">Frame shortcuts: [ and ]</span>
            <span className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300">
              Preview Frame {safePreviewFrameIndex + 1}/{doc.frames.length}
            </span>
          </div>

          <div className="mb-3 flex items-center gap-3 rounded border border-slate-700/80 bg-slate-900/50 p-2">
            <canvas
              ref={previewCanvasRef}
              className="h-24 w-24 rounded border border-slate-700 bg-slate-950 [image-rendering:pixelated]"
            />
            <div className="text-xs text-slate-300">
              <div className="font-medium text-slate-100">{playing ? 'Live Animation Preview' : 'Animation Preview'}</div>
              <div className="mt-1">Frame {safePreviewFrameIndex + 1} of {doc.frames.length}</div>
              <div className="text-slate-400">Playback: {fps} FPS</div>
            </div>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {doc.frames.map((frame, index) => (
              <button
                key={frame.id}
                type="button"
                onClick={() => setActiveFrameIndex(index)}
                className={cn(
                  'min-w-24 rounded-md border px-3 py-2 text-left text-xs transition',
                  index === safeFrameIndex
                    ? 'border-emerald-300 bg-emerald-500/20 text-emerald-100'
                    : 'border-slate-700 bg-slate-800/80 hover:border-slate-400',
                )}
              >
                <div className="font-semibold">Frame {index + 1}</div>
                <div className="text-slate-400">id: {frame.id.slice(-6)}</div>
              </button>
            ))}
          </div>
        </section>
      </main>

      <aside className="w-72 shrink-0 border-l border-slate-800/80 bg-[color:var(--panel)] p-4">
        <h2 className="text-sm font-semibold">Layers</h2>
        <div className="mt-2 flex gap-2 text-xs">
          <button
            type="button"
            onClick={addLayer}
            className="rounded border border-slate-700 bg-slate-800 px-3 py-1 hover:border-slate-400"
          >
            + Layer
          </button>
          <button
            type="button"
            onClick={deleteLayer}
            className="rounded border border-slate-700 bg-slate-800 px-3 py-1 hover:border-slate-400"
          >
            Delete
          </button>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">Drag layers to reorder stacking (top to bottom).</p>

        <div className="mt-3 space-y-2">
          {displayLayers.map((layer) => {
            const dropBefore = layerDropTarget?.id === layer.id && layerDropTarget.position === 'before';
            const dropAfter = layerDropTarget?.id === layer.id && layerDropTarget.position === 'after';
            return (
              <div
                key={layer.id}
                draggable
                onDragStart={() => {
                  setDraggingLayerId(layer.id);
                  setLayerDropTarget(null);
                }}
                onDragEnd={() => {
                  setDraggingLayerId(null);
                  setLayerDropTarget(null);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (!draggingLayerId || draggingLayerId === layer.id) {
                    return;
                  }
                  const rect = event.currentTarget.getBoundingClientRect();
                  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                  setLayerDropTarget((current) =>
                    current?.id === layer.id && current.position === position ? current : { id: layer.id, position },
                  );
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (!draggingLayerId || !layerDropTarget || layerDropTarget.id !== layer.id) {
                    return;
                  }
                  reorderLayers(draggingLayerId, layer.id, layerDropTarget.position);
                }}
                className={cn(
                  'flex items-center justify-between rounded border px-2 py-2 text-xs transition',
                  layer.id === safeLayerId ? 'border-emerald-300 bg-emerald-500/15' : 'border-slate-700 bg-slate-800/80',
                  draggingLayerId === layer.id && 'opacity-50',
                )}
                style={{
                  boxShadow: dropBefore
                    ? 'inset 0 2px 0 #38bdf8'
                    : dropAfter
                      ? 'inset 0 -2px 0 #38bdf8'
                      : undefined,
                }}
              >
                <button
                  type="button"
                  onClick={() => setActiveLayerId(layer.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="text-slate-500">≡</span>
                  <span className="truncate">{layer.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleLayerVisibility(layer.id)}
                  className={cn(
                    'rounded border px-2 py-1 text-[10px]',
                    layer.visible
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-600 bg-slate-900 text-slate-500',
                  )}
                >
                  {layer.visible ? 'Visible' : 'Hidden'}
                </button>
              </div>
            );
          })}
        </div>

        <div className="mt-6 rounded border border-slate-700 bg-slate-900/60 p-3 text-xs text-slate-300">
          <h3 className="text-slate-200">Shortcuts</h3>
          <ul className="mt-2 space-y-1 text-slate-400">
            <li>P/E/F/V/I/L/R/O - tool select</li>
            <li>Ctrl/Cmd+Z - undo</li>
            <li>Ctrl/Cmd+Shift+Z - redo</li>
            <li>[ / ] - previous/next frame</li>
            <li>Delete - erase selected area</li>
            <li>X - swap primary/secondary</li>
          </ul>
        </div>

        {selection && (
          <div className="mt-4 rounded border border-emerald-500/60 bg-emerald-500/10 p-3 text-xs">
            <div>Selection: {selection.width}x{selection.height} at ({selection.x}, {selection.y})</div>
            {activeColorPreview && (
              <div className="mt-1 text-slate-300">
                Top-left color: {rgbaToHex(activeColorPreview[0], activeColorPreview[1], activeColorPreview[2])}
              </div>
            )}
            <button
              type="button"
              onClick={clearSelectedArea}
              className="mt-2 rounded border border-emerald-300 px-3 py-1 text-xs hover:bg-emerald-400/20"
            >
              Clear Selection
            </button>
          </div>
        )}
      </aside>
    </div>
    </SplashScreen>
  );
}
