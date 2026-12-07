/**
 * Types mirrored from unsaid's src/lib/admin/design-node.ts and
 * src/lib/fabric/templates.ts. They are structural copies on purpose: this
 * package must not import the app, but the JSON must round-trip through
 * designs.canvas_state.surfaces.Front unchanged.
 */

export interface BaseNode {
  id: string;
  kind: 'text' | 'rect' | 'circle' | 'image' | 'line' | 'arrow' | 'group';
  name: string;
  x: number;
  y: number;
  rotation: number;
  opacity: number;
  scaleX: number;
  scaleY: number;
  locked?: boolean;
}

export interface TextNode extends BaseNode {
  kind: 'text';
  text: string;
  fontSize: number;
  fontFamily: string;
  fontStyle: string;
  fill: string;
  align: 'left' | 'center' | 'right';
  width: number;
  letterSpacing?: number;
  lineHeight?: number;
  curve?: { radius: number; spacingDeg: number } | null;
}

export interface RectNode extends BaseNode {
  kind: 'rect';
  width: number;
  height: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  cornerRadius: number;
}

export interface CircleNode extends BaseNode {
  kind: 'circle';
  radius: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
}

export interface ImageNode extends BaseNode {
  kind: 'image';
  width: number;
  height: number;
  src: string;
  crop?: { x: number; y: number; width: number; height: number };
  naturalWidth?: number;
  naturalHeight?: number;
  blend?: 'multiply' | 'normal';
  filters?: { brightness: number; contrast: number; saturation: number };
  mask?: { shape: 'circle' | 'rect' | 'heart' | 'star' | 'text'; text?: string; fontFamily?: string; cornerRadius?: number } | null;
}

export interface LineNode extends BaseNode {
  kind: 'line';
  points: number[];
  stroke: string;
  strokeWidth: number;
  tension?: number;
}

export interface ArrowNode extends BaseNode {
  kind: 'arrow';
  points: number[];
  stroke: string;
  strokeWidth: number;
  pointerLength?: number;
  pointerWidth?: number;
}

export interface GroupNode extends BaseNode {
  kind: 'group';
  children: DesignNode[];
}

export type DesignNode = TextNode | RectNode | CircleNode | ImageNode | LineNode | ArrowNode | GroupNode;

export interface StageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Mirrors src/lib/fabric/templates.ts PrintSpec. */
export interface PrintSpec {
  /** Trim width/height at `dpi`, straight from supplier print_specs. */
  widthPx: number;
  heightPx: number;
  dpi: number;
  bleedPx: number;
  safePx: number;
  source: 'supplier' | 'default' | 'registry';
}

export interface PdpStage {
  /** Caller renders at DESIGN_STAGE_W × DESIGN_STAGE_H; trim is in stage px. */
  trim: StageRect;
  bleed?: StageRect;
  safe?: StageRect;
  spec: PrintSpec;
  /** Product photo (supplier_catalog_products.image_url). */
  mockupUrl: string | null;
  garmentColor: string;
}

export const DESIGN_STAGE_W = 420;
export const DESIGN_STAGE_H = 500;

/** The shopper transform, exactly like /api/customize. */
export interface CustomizeTransform {
  multiplier: number;
  offsetX: number;
  offsetY: number;
}

export const MULTIPLIER_MIN = 0.25;
export const MULTIPLIER_MAX = 2.5;

export function clampTransform(t: Partial<CustomizeTransform>): CustomizeTransform {
  return {
    multiplier: Math.max(MULTIPLIER_MIN, Math.min(MULTIPLIER_MAX, t.multiplier || 1)),
    offsetX: Math.max(-210, Math.min(210, t.offsetX || 0)),
    offsetY: Math.max(-250, Math.min(250, t.offsetY || 0)),
  };
}
