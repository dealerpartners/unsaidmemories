export { PressbedCanvas, default } from './PressbedCanvas';
export * from './types';

/** Design-space resolution: 1 inch === 100 design units in the editor. */
export const PX_PER_IN = 100;

/** Largest placement (inches) that still holds `dpi` for a source of `srcW` px. */
export function maxInchesAtDPI(srcW: number, dpi: number): number {
  return srcW / Math.max(1, dpi);
}

/** Effective print resolution for a source placed at a given width. */
export function effectiveDPI(srcW: number, placedInches: number): number {
  return Math.round(srcW / Math.max(0.01, placedInches));
}

// --- unsaid integration surface (design-node model + supplier print spec) ---
export { PdpCanvas } from './pdp/PdpCanvas';
export type { PdpCanvasHandle, PdpCanvasProps } from './pdp/PdpCanvas';
export { exportPrintFile, exportMockup, nodeBounds, fitTransform, fitsTrim } from './pdp/export';
export type { PrintFileOptions } from './pdp/export';
export { nodeToPixi, loadNodeImage } from './pdp/render';
export { MockupViewer } from './pdp/view';
export type { MockupView, MockupViewerHandle, MockupViewerProps } from './pdp/view';
export {
  DESIGN_STAGE_W,
  DESIGN_STAGE_H,
  MULTIPLIER_MIN,
  MULTIPLIER_MAX,
  clampTransform,
} from './pdp/types';
export type {
  DesignNode,
  TextNode,
  RectNode,
  CircleNode,
  ImageNode,
  LineNode,
  ArrowNode,
  GroupNode,
  BaseNode,
  PrintSpec,
  PdpStage,
  StageRect,
  CustomizeTransform,
} from './pdp/types';
export { DesignStage, designSize, boxOf, DESIGN_W } from './pdp/editor';
export type { DesignView, DesignStageHandle, DesignStageProps } from './pdp/editor';
