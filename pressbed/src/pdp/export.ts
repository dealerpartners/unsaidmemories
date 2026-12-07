/**
 * Exports run on the SAME Pixi renderer as the on-screen proof (no second
 * WebGL context — that is what makes it cheap and what avoids cross-context
 * texture bugs). The screen scene is left untouched: exports build their own
 * container, render it into a RenderTexture, and read that back.
 */
import { Container, Graphics, RenderTexture, Sprite, Texture, type Application } from 'pixi.js';
import type { CustomizeTransform, DesignNode, PdpStage } from './types';
import { loadNodeImage, nodeToPixi } from './render';

async function warm(nodes: DesignNode[], stage: PdpStage, withPhoto: boolean) {
  const srcs: string[] = [];
  const walk = (list: DesignNode[]) => {
    for (const n of list) {
      if (n.kind === 'image' && n.src) srcs.push(n.src);
      if (n.kind === 'group') walk(n.children ?? []);
    }
  };
  walk(nodes);
  if (withPhoto && stage.mockupUrl) srcs.push(stage.mockupUrl);
  await Promise.all(srcs.map((s) => loadNodeImage(s).catch(() => null)));
  try { await (document as any).fonts?.ready; } catch { /* no-op */ }
  // one microtask + frame so the sprites created from cache are committed
  await new Promise((r) => setTimeout(r, 0));
}

function artContainer(stage: PdpStage, nodes: DesignNode[], transform: CustomizeTransform, multiply: boolean) {
  const t = stage.trim;
  const cx = t.x + t.width / 2;
  const cy = t.y + t.height / 2;
  const art = new Container();
  if (multiply) art.blendMode = 'multiply';
  art.position.set(cx + transform.offsetX, cy + transform.offsetY);
  art.pivot.set(cx, cy);
  art.scale.set(transform.multiplier);
  for (const n of nodes) art.addChild(nodeToPixi(n));
  return art;
}

async function renderToCanvas(
  app: Application,
  build: () => Container,
  outW: number,
  outH: number,
) {
  const rt = RenderTexture.create({ width: outW, height: outH, resolution: 1, antialias: true });
  const root = build();
  app.renderer.render({ container: root, target: rt, clear: true });
  const canvas = app.renderer.extract.canvas(rt) as HTMLCanvasElement;
  const copy = document.createElement('canvas');
  copy.width = outW;
  copy.height = outH;
  copy.getContext('2d')!.drawImage(canvas, 0, 0);
  root.destroy({ children: true });
  rt.destroy(true);
  return copy;
}

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) =>
  new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error(`${type} encode failed`))), type, q),
  );

export interface PrintFileOptions {
  /** Uniformly scale + centre the artwork inside the trim rect. */
  fit?: boolean;
  /** Force the supplier grid exactly (spec.widthPx × spec.heightPx). */
  exactGrid?: boolean;
}

/** Transform that makes the artwork fit the trim rect (no clipping). */
export function fitTransform(stage: PdpStage, nodes: DesignNode[]): CustomizeTransform {
  const t = stage.trim;
  const b = nodeBounds(nodes);
  if (!b.w || !b.h) return { multiplier: 1, offsetX: 0, offsetY: 0 };
  const m = Math.min(t.width / b.w, t.height / b.h) * 0.96;
  return { multiplier: m, offsetX: t.x + t.width / 2 - b.cx, offsetY: t.y + t.height / 2 - b.cy };
}

/**
 * Print file: trim rect, artwork only.
 * Default keeps byte-for-byte parity with the Konva path
 * (width === spec.widthPx, height = trim aspect). `fit` re-centres and scales
 * the artwork so nothing is cropped; `exactGrid` forces spec height too.
 */
export async function exportPrintFile(
  app: Application,
  stage: PdpStage,
  nodes: DesignNode[],
  transform: CustomizeTransform,
  opts: PrintFileOptions = {},
): Promise<Blob> {
  await warm(nodes, stage, false);
  const t = stage.trim;
  const use = opts.fit ? fitTransform(stage, nodes) : transform;
  const kx = stage.spec.widthPx / t.width;
  const ky = opts.exactGrid || opts.fit ? stage.spec.heightPx / t.height : kx;
  const outW = Math.max(1, Math.round(t.width * kx));
  const outH = Math.max(1, Math.round(t.height * ky));
  const canvas = await renderToCanvas(app, () => {
    const world = new Container();
    world.scale.set(kx, ky);
    world.position.set(-t.x * kx, -t.y * ky);
    world.addChild(artContainer(stage, nodes, use, false));
    return world;
  }, outW, outH);
  return toBlob(canvas, 'image/png');
}

/** True when the artwork sits inside the trim rect (i.e. will not be cropped). */
export function fitsTrim(stage: PdpStage, nodes: DesignNode[], transform: CustomizeTransform): boolean {
  const t = stage.trim;
  const b = nodeBounds(nodes);
  const m = transform.multiplier;
  const cx = t.x + t.width / 2 + transform.offsetX;
  const cy = t.y + t.height / 2 + transform.offsetY;
  const halfW = ((b.cx - b.w / 2) * 0) + (b.w * m) / 2;
  const halfH = (b.h * m) / 2;
  return cx - halfW >= t.x - 0.5 && cx + halfW <= t.x + t.width + 0.5
    && cy - halfH >= t.y - 0.5 && cy + halfH <= t.y + t.height + 0.5;
}

/** Mockup: photo + multiplied artwork at 2× the design stage. */
export async function exportMockup(
  app: Application,
  stage: PdpStage,
  nodes: DesignNode[],
  transform: CustomizeTransform,
): Promise<Blob> {
  await warm(nodes, stage, true);
  const photoImg = stage.mockupUrl ? await loadNodeImage(stage.mockupUrl).catch(() => null) : null;
  const canvas = await renderToCanvas(app, () => {
    const world = new Container();
    world.scale.set(2);
    if (photoImg) {
      const sprite = new Sprite(Texture.from(photoImg));
      sprite.width = 420;
      sprite.height = 500;
      world.addChild(sprite);
    } else {
      world.addChild(new Graphics().rect(0, 0, 420, 500).fill(stage.garmentColor || '#ffffff'));
    }
    world.addChild(artContainer(stage, nodes, transform, true));
    return world;
  }, 840, 1000);
  return toBlob(canvas, 'image/jpeg', 0.92);
}

let measureCtx: CanvasRenderingContext2D | null = null;
/** Real metrics for a text node, wrapped at its declared width like Konva. */
function measureText(n: { text?: string; fontSize: number; fontFamily: string; fontStyle?: string; width?: number; lineHeight?: number; letterSpacing?: number }) {
  if (typeof document === 'undefined') {
    return { w: n.width || 200, h: n.fontSize * (n.lineHeight ?? 1.2) };
  }
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  const ctx = measureCtx!;
  ctx.font = `${n.fontStyle || 'normal'} ${n.fontSize}px "${n.fontFamily}"`;
  const ls = n.letterSpacing ?? 0;
  const maxW = n.width || Infinity;
  const words = String(n.text || ' ').split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(next).width + ls * next.length > maxW && cur) { lines.push(cur); cur = word; }
    else cur = next;
  }
  lines.push(cur || ' ');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width + ls * l.length));
  return { w: Math.min(w, maxW === Infinity ? w : maxW), h: n.fontSize * (n.lineHeight ?? 1.2) * lines.length };
}

/** Rough bounds of a node tree in stage px — used by fit mode and checks. */
export function nodeBounds(nodes: DesignNode[]): { w: number; h: number; cx: number; cy: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const walk = (list: DesignNode[], ox: number, oy: number) => {
    for (const n of list) {
      const sx = n.scaleX ?? 1, sy = n.scaleY ?? 1;
      if (n.kind === 'group') { walk(n.children ?? [], ox + n.x, oy + n.y); continue; }
      let w = 0, h = 0;
      if (n.kind === 'image' || n.kind === 'rect') { w = n.width; h = n.height; }
      else if (n.kind === 'circle') { w = n.radius * 2; h = n.radius * 2; }
      else if (n.kind === 'text') {
        const m = measureText(n as any);
        w = m.w;
        h = m.h;
      } else if (n.kind === 'line' || n.kind === 'arrow') {
        const xs = n.points.filter((_, i) => i % 2 === 0), ys = n.points.filter((_, i) => i % 2 === 1);
        w = Math.max(...xs, 0); h = Math.max(...ys, 0);
      }
      minX = Math.min(minX, ox + n.x); minY = Math.min(minY, oy + n.y);
      maxX = Math.max(maxX, ox + n.x + w * sx); maxY = Math.max(maxY, oy + n.y + h * sy);
    }
  };
  walk(nodes, 0, 0);
  if (!isFinite(minX)) return { w: 0, h: 0, cx: 0, cy: 0 };
  return { w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}
