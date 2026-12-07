/**
 * Design-space stage editor.
 *
 * The first generation of this viewer positioned the artwork relative to a
 * print rect and moved a whole group, which made per-item placement and text
 * edits impossible and tied the composition to a single view. This one works
 * in a fixed design space (1000 units wide, height derived from the supplier
 * aspect ratio), so a node's x/y means the same thing on every view, on screen
 * and in the exported print file. The print rect only decides where that space
 * lands on the garment.
 */
import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import { Application, Container, Graphics, RenderTexture, Sprite, Texture } from 'pixi.js';
import { loadNodeImage, nodeToPixi } from './render';
import { nodeBounds } from './export';
import type { DesignNode, PrintSpec } from './types';

export const DESIGN_W = 1000;

export interface DesignView {
  id: string;
  label: string;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  printRect: { x: number; y: number; width: number; height: number };
  spec: PrintSpec;
  flatWrap?: boolean;
}

export interface DesignStageHandle {
  exportPrint(): Promise<Blob>;
  exportMockup(): Promise<Blob>;
  toDesignPoint(clientX: number, clientY: number): { x: number; y: number };
}

export interface DesignStageProps {
  view: DesignView;
  nodes: DesignNode[];
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  onNodesChange?: (nodes: DesignNode[]) => void;
  onDropFiles?: (files: File[], at: { x: number; y: number }) => void;
  width?: number;
  showGuides?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const designSize = (spec: PrintSpec) => ({
  w: DESIGN_W,
  h: Math.round((DESIGN_W * spec.heightPx) / spec.widthPx),
});

/** Paint one node tree into a container, at design coordinates. */
function buildArt(nodes: DesignNode[]) {
  const art = new Container();
  for (const n of nodes) art.addChild(nodeToPixi(n));
  return art;
}

/** Absolute box of a node tree, top-left based. */
export const boxOf = (list: DesignNode[]) => {
  const b = nodeBounds(list);
  return { x: b.cx - b.w / 2, y: b.cy - b.h / 2, w: b.w, h: b.h };
};

export const DesignStage = forwardRef<DesignStageHandle, DesignStageProps>(function DesignStage(
  { view, nodes, selectedId, onSelect, onNodesChange, onDropFiles, width = 560, showGuides = true, className, style },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const artRef = useRef<Container | null>(null);
  const guiRef = useRef<Container | null>(null);
  const drag = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number; k: number } | null>(null);
  const gen = useRef(0);
  const live = useRef({ nodes, view, width, selectedId });
  live.current = { nodes, view, width, selectedId };

  const box = { w: width, h: Math.round((width * view.imageHeight) / view.imageWidth) };
  const ds = designSize(view.spec);
  const worldScale = box.w / view.imageWidth; // image px -> screen px
  const artScale = (view.printRect.width * view.imageWidth * worldScale) / ds.w; // design unit -> screen px

  const paint = () => {
    const app = appRef.current;
    if (!app) return;
    const art = artRef.current;
    const gui = guiRef.current;
    if (!art || !gui) return;
    art.removeChildren().forEach((c) => c.destroy({ children: true }));
    for (const n of nodes) art.addChild(nodeToPixi(n));
    gui.removeChildren().forEach((c) => c.destroy({ children: true }));
    const sel = nodes.find((n) => n.id === selectedId);
    if (sel && showGuides) {
      const b = boxOf([sel]);
      const pad = 2 / artScale;
      const g = new Graphics()
        .rect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2)
        .stroke({ width: 1.5 / artScale, color: '#7258e8' });
      // corner handles, so it reads as a selected object
      const s = 7 / artScale;
      for (const [hx, hy] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) {
        g.rect(hx - s / 2, hy - s / 2, s, s).fill({ color: '#7258e8' });
      }
      gui.addChild(g);
    }
    app.render();
  };

  const draw = async () => {
    const mine = ++gen.current;
    const host = hostRef.current;
    if (!host) return;
    appRef.current?.destroy(true, { children: true, texture: false });
    appRef.current = null;
    const app = new Application();
    await app.init({
      width: box.w,
      height: box.h,
      backgroundAlpha: 0,
      antialias: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
    });
    if (mine !== gen.current) { try { app.destroy(true, { children: true, texture: false }); } catch { /* noop */ } return; }
    host.innerHTML = '';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.touchAction = 'none';
    host.appendChild(app.canvas);
    appRef.current = app;

    try {
      const fams = new Set<string>();
      const walk = (list: DesignNode[]) => { for (const n of list) { if (n.kind === 'text' && n.fontFamily) fams.add(n.fontFamily); if (n.kind === 'group') walk(n.children ?? []); } };
      walk(live.current.nodes);
      await Promise.all([...fams].map((f) => (document as any).fonts?.load(`700 40px "${f}"`).catch(() => null)));
      await (document as any).fonts?.ready;
    } catch { /* no-op */ }
    if (mine !== gen.current) { try { app.destroy(true, { children: true, texture: false }); } catch { /* noop */ } return; }

    const world = new Container();
    world.scale.set(worldScale);
    app.stage.addChild(world);

    const v = live.current.view;
    const rr = v.printRect;
    const rx = rr.x * v.imageWidth, ry = rr.y * v.imageHeight;
    const rw = rr.width * v.imageWidth, rh = rr.height * v.imageHeight;

    if (v.flatWrap) {
      const panel = new Graphics()
        .roundRect(rx - rw * 0.05, ry - rh * 0.18, rw * 1.1, rh * 1.36, 18)
        .fill({ color: '#ffffff' })
        .stroke({ width: 1.5 / worldScale, color: '#e8e8ed' });
      world.addChild(panel);
    } else {
      const photo = new Sprite({ texture: Texture.WHITE });
      photo.width = v.imageWidth;
      photo.height = v.imageHeight;
      world.addChild(photo);
      loadNodeImage(v.imageUrl).then((img) => { photo.texture = Texture.from(img); app.render(); }).catch(() => {});
    }

    if (showGuides && !v.flatWrap) {
      const guide = new Graphics()
        .rect(rx, ry, rw, rh)
        .stroke({ width: 1 / worldScale, color: '#c9c9d4', alpha: 0.9 });
      world.addChild(guide);
    }

    const art = new Container();
    art.position.set(rx, ry);
    art.scale.set(artScale / worldScale);
    world.addChild(art);
    artRef.current = art;

    const gui = new Container();
    gui.position.set(rx, ry);
    gui.scale.set(artScale / worldScale);
    world.addChild(gui);
    guiRef.current = gui;

    paint();
    app.render();
  };

  useEffect(() => {
    void draw();
    return () => { gen.current++; appRef.current?.destroy(true, { children: true, texture: false }); appRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.id, view.imageUrl, width]);

  useEffect(() => { paint(); }, [nodes, selectedId, showGuides]);

  /**
   * Screen metrics derived from what is on screen right now, not from the
   * width we asked for. The stage is capped by its container (max-width:100%),
   * so the rendered box can be narrower than the requested width; using the
   * requested width there made drags overshoot and clicks miss.
   */
  const metrics = () => {
    const host = hostRef.current;
    const v = live.current.view;
    const d = designSize(v.spec);
    const w = (host && host.getBoundingClientRect().width) || live.current.width;
    const ws = w / v.imageWidth;            // image px -> screen px
    const k = (v.printRect.width * v.imageWidth) / d.w; // design unit -> image px
    return { ws, k, d, v };
  };

  const toDesignPoint = (clientX: number, clientY: number) => {
    const host = hostRef.current;
    if (!host) return { x: 0, y: 0 };
    const r = host.getBoundingClientRect();
    const { ws, k, v } = metrics();
    const px = (clientX - r.left) / ws; // image px
    const py = (clientY - r.top) / ws;
    const rr = v.printRect;
    return { x: (px - rr.x * v.imageWidth) / k, y: (py - rr.y * v.imageHeight) / k };
  };

  const hit = (pt: { x: number; y: number }) => {
    const list = [...live.current.nodes].reverse();
    for (const n of list) {
      const b = boxOf([n]);
      if (pt.x >= b.x - 12 && pt.x <= b.x + b.w + 12 && pt.y >= b.y - 12 && pt.y <= b.y + b.h + 12) return n;
    }
    return null;
  };

  useImperativeHandle(ref, () => ({
    toDesignPoint,
    // Both exports run on the stage's own renderer. Spinning up a second
    // WebGL context here is what produced "geometry null" crashes when the
    // exported scene referenced textures created in the first context.
    exportPrint: async () => {
      const app = appRef.current;
      if (!app) throw new Error('stage not ready');
      return renderOn(app, () => {
        const root = new Container();
        const art = buildArt(live.current.nodes);
        art.scale.set(view.spec.widthPx / DESIGN_W);
        root.addChild(art);
        return root;
      }, view.spec.widthPx, view.spec.heightPx, 'image/png');
    },
    exportMockup: async () => {
      const app = appRef.current;
      if (!app) throw new Error('stage not ready');
      const img = await loadNodeImage(view.imageUrl).catch(() => null);
      const w = Math.min(1400, view.imageWidth);
      const h = Math.round((w * view.imageHeight) / view.imageWidth);
      return renderOn(app, () => {
        const root = new Container();
        root.scale.set(w / view.imageWidth);
        const photo = new Sprite({ texture: img ? Texture.from(img) : Texture.WHITE });
        photo.width = view.imageWidth;
        photo.height = view.imageHeight;
        root.addChild(photo);
        const rr = view.printRect;
        const art = buildArt(live.current.nodes);
        art.position.set(rr.x * view.imageWidth, rr.y * view.imageHeight);
        art.scale.set((rr.width * view.imageWidth) / DESIGN_W);
        root.addChild(art);
        return root;
      }, w, h, 'image/jpeg');
    },
  }));

  return (
    <div
      ref={hostRef}
      className={className}
      style={{ width: box.w, height: box.h, maxWidth: '100%', borderRadius: 16, overflow: 'hidden', background: '#f7f7fa', cursor: 'default', ...style }}
      onPointerDown={(e) => {
        const pt = toDesignPoint(e.clientX, e.clientY);
        const n = hit(pt);
        onSelect?.(n ? n.id : null);
        if (n) {
          hostRef.current?.setPointerCapture?.(e.pointerId);
          drag.current = { id: n.id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y, k: metrics().k };
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const { ws, k } = metrics();
        const dx = (e.clientX - d.sx) / ws / k;
        const dy = (e.clientY - d.sy) / ws / k;
        onNodesChange?.(nodes.map((n) => (n.id === d.id ? { ...n, x: Math.round(d.ox + dx), y: Math.round(d.oy + dy) } : n)));
      }}
      onPointerUp={(e) => { drag.current = null; hostRef.current?.releasePointerCapture?.(e.pointerId); }}
      onDragOver={(e) => { e.preventDefault(); }}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length) onDropFiles?.(files, toDesignPoint(e.clientX, e.clientY));
      }}
    />
  );
});

async function renderOn(
  app: Application,
  build: () => Container,
  outW: number,
  outH: number,
  type: string,
): Promise<Blob> {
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
  return new Promise((res, rej) =>
    copy.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, type === 'image/jpeg' ? 0.92 : undefined),
  );
}
