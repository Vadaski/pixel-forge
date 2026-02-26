export type Tool =
  | 'pencil'
  | 'eraser'
  | 'fill'
  | 'select'
  | 'eyedropper'
  | 'line'
  | 'rectangle'
  | 'ellipse';

export interface LayerMeta {
  id: string;
  name: string;
  visible: boolean;
}

export interface FrameData {
  id: string;
  layerPixels: Record<string, Uint8ClampedArray>;
}

export interface EditorDocument {
  width: number;
  height: number;
  layers: LayerMeta[];
  frames: FrameData[];
}

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
