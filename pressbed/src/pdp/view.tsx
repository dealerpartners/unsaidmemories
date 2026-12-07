'use client';

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { loadNodeImage, nodeToPixi } from './render';
import { nodeBounds } from './export';
import type { DesignNode, PrintSpec } from './types';

/**
 * One photographable side of a product. `printRect` is the printable area in
 * NORMALISED image coordinates (0..1) — the value that is missing from every
 * supplier_mockup_templates row today (they all carry 0/0/1000/1000).
 */
export interface MockupView {
  /** Supplier only publishes a flat wrap template (mugs) — no garment photo. */
  flatWrap?: boolean;
  id: string;
  label: string;
  /** Ghost / flat / lifestyle photo for this side. */
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  /** Printable area on that image, 0..1. */
  printRect: { x: number; y: number; width: number; height: number };
  /** Supplier printfile grid for this placement. */
  spec: PrintSpec;
  /** True for on-person lifestyle shots; they cannot take a live overlay. */
  lifestyle?: boolean;
}

export interface MockupViewerHandle {
  getView(): MockupView;
  /** Print file for the CURRENT view at exactly spec.widthPx × spec.heightPx. */
  exportPrintFile(): Promise<Blob>;
  /** Photo + artwork as a JPEG, 2× the displayed proof. */
  exportMockup(): Promise<Blob>;
}

export interface MockupViewerProps {
  views: MockupView[];
  nodes: DesignNode[];
  /** Design scale inside the print rect, 1 = full fit. */
  scale?: number;
  /** Nudge inside the print rect, in rect widths (0 = centred). */
  offset?: { x: number; y: number };
  /** Drag-to-move and wheel-to-scale on the proof. */
  interactive?: boolean;
  onOffsetChange?: (v: { x: number; y: number }) => void;
  onScaleChange?: (v: number) => void;
  garmentColor?: string;
  width?: number;
  onViewChange?: (v: MockupView) => void;
  /** Controlled view index. */
  index?: number;
  showTabs?: boolean;
  showCaption?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const MockupViewer = forwardRef<MockupViewerHandle, MockupViewerProps>(function MockupViewer(
  { views, nodes, scale = 0.94, offset = { x: 0, y: 0 }, interactive = false, onOffsetChange, onScaleChange, garmentColor = '#ffffff', width = 380, onViewChange, index, showTabs = true, showCaption = true, className, style },
  ref,
) {
  const [inner, setInner] = useState(0);
  const idx = index ?? inner;
  const setIdx = (n: number) => { setInner(n); onViewChange?.(views[n]); };
  const view = views[Math.min(idx, views.length - 1)];
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const box = useMemo(() => ({ w: width, h: Math.round((width * view.imageHeight) / view.imageWidth) }), [width, view]);
  const gen = useRef(0);

  const draw = async () => {
    const mine = ++gen.current;
    const host = hostRef.current;
    if (!host) return;
    appRef.current?.destroy(true, { children: true, texture: false });
    appRef.current = null;
    const app = new Application();
    await app.init({ width: box.w, height: box.h, backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true });
    // a newer draw (or unmount) started while we were initialising — bin this one
    if (mine !== gen.current) { try { app.destroy(true, { children: true, texture: false }); } catch { /* noop */ } return; }
    host.innerHTML = '';
    host.appendChild(app.canvas);
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    appRef.current = app;

    // webfonts must be resident before the text is rasterised, or the proof
    // silently falls back to serif (the bug that shipped in the live files)
    try {
      const fams = new Set<string>();
      const walk = (list: DesignNode[]) => { for (const n of list) { if (n.kind === 'text' && n.fontFamily) fams.add(n.fontFamily); if (n.kind === 'group') walk(n.children ?? []); } };
      walk(nodes);
      await Promise.all([...fams].map((f) => (document as any).fonts?.load(`700 40px "${f}"`).catch(() => null)));
      await (document as any).fonts?.ready;
    } catch { /* no-op */ }
    if (mine !== gen.current) { try { app.destroy(true, { children: true, texture: false }); } catch { /* noop */ } return; }

    const world = new Container();
    world.scale.set(box.w / view.imageWidth);
    app.stage.addChild(world);

    const rr = view.printRect;
    const rx = rr.x * view.imageWidth, ry = rr.y * view.imageHeight;
    const rw = rr.width * view.imageWidth, rh = rr.height * view.imageHeight;

    if (view.flatWrap) {
      // mugs: the supplier only publishes a flat wrap file, so show the true
      // print panel rather than a line-art diagram pretending to be a photo
      const panel = new Graphics().roundRect(rx - rw * 0.05, ry - rh * 0.16, rw * 1.1, rh * 1.32, 18).fill({ color: '#ffffff' });
      panel.stroke({ width: Math.max(2, world.scale.x * 3), color: '#e8e8ed' });
      world.addChild(panel);
    } else {
      const photo = new Sprite({ texture: Texture.WHITE });
      photo.width = view.imageWidth;
      photo.height = view.imageHeight;
      world.addChild(photo);
      loadNodeImage(view.imageUrl).then((img) => { photo.texture = Texture.from(img); app.render(); }).catch(() => {});
    }

    // artwork → print rect (image px)
    const r = view.printRect;
    const b = nodeBounds(nodes);
    if (b.w && b.h) {
      const art = new Container();
      // multiply keeps white photo highlights through the ink, but Pixi's
      // multiply path drops RGB on data-URL textures (uploads came out black),
      // so composites stay on normal alpha and uploaded art keeps its colour.
      art.position.set(rx + rw / 2 + offset.x * rw, ry + rh / 2 + offset.y * rh);
      art.pivot.set(b.cx, b.cy);
      art.scale.set(Math.min(rw / b.w, rh / b.h) * scale);
      for (const n of nodes) art.addChild(nodeToPixi(n));
      world.addChild(art);
    }
    app.render();
  };

  useEffect(() => {
    void draw();
    onViewChange?.(view);
    return () => { gen.current++; appRef.current?.destroy(true, { children: true, texture: false }); appRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, nodes, width, scale, garmentColor, offset.x, offset.y]);

  useImperativeHandle(ref, () => ({
    getView: () => view,
    exportPrintFile: async () => {
      const app = appRef.current;
      if (!app) throw new Error('viewer not ready');
      const { RenderTexture } = await import('pixi.js');
      const kx = view.spec.widthPx / (view.printRect.width * view.imageWidth);
      const ky = view.spec.heightPx / (view.printRect.height * view.imageHeight);
      const rt = RenderTexture.create({ width: view.spec.widthPx, height: view.spec.heightPx, resolution: 1, antialias: true });
      const root = new Container();
      root.scale.set(kx, ky);
      root.position.set(-view.printRect.x * view.imageWidth * kx, -view.printRect.y * view.imageHeight * ky);
      const b = nodeBounds(nodes);
      const r = view.printRect;
      const rw = r.width * view.imageWidth, rh = r.height * view.imageHeight;
      if (b.w && b.h) {
        const art = new Container();
        art.position.set(r.x * view.imageWidth + rw / 2, r.y * view.imageHeight + rh / 2);
        art.pivot.set(b.cx, b.cy);
        art.scale.set(Math.min(rw / b.w, rh / b.h) * scale);
        for (const n of nodes) art.addChild(nodeToPixi(n));
        root.addChild(art);
      }
      app.renderer.render({ container: root, target: rt, clear: true });
      const canvas = app.renderer.extract.canvas(rt) as HTMLCanvasElement;
      const copy = document.createElement('canvas');
      copy.width = view.spec.widthPx; copy.height = view.spec.heightPx;
      copy.getContext('2d')!.drawImage(canvas, 0, 0);
      root.destroy({ children: true }); rt.destroy(true);
      return await new Promise<Blob>((res, rej) => copy.toBlob((x) => (x ? res(x) : rej(new Error('encode'))), 'image/png'));
    },
    exportMockup: async () => {
      const app = appRef.current;
      if (!app) throw new Error('viewer not ready');
      app.render();
      const scaleUp = 2;
      const canvas = app.renderer.extract.canvas({ target: app.stage, resolution: scaleUp }) as HTMLCanvasElement;
      return await new Promise<Blob>((res, rej) => canvas.toBlob((x) => (x ? res(x) : rej(new Error('encode'))), 'image/jpeg', 0.92));
    },
  }), [view, nodes, scale]);

  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number; w: number; h: number } | null>(null);

  return (
    <div className={className} style={{ display: 'grid', gap: 10, fontFamily: "'DM Sans', system-ui, sans-serif", ...style }}>
      <div style={{ display: showTabs ? 'flex' : 'none', gap: 6, flexWrap: 'wrap' }}>
        {views.map((v, i) => (
          <button
            key={v.id}
            onClick={() => setIdx(i)}
            aria-pressed={i === idx}
            style={{
              padding: '6px 10px', borderRadius: 999, cursor: 'pointer', fontSize: 12,
              border: `1px solid ${i === idx ? '#7258e8' : '#e8e8ed'}`,
              background: i === idx ? '#eeeaff' : '#fff',
              color: i === idx ? '#3d2ea8' : '#7c7e89',
            }}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div
        ref={hostRef}
        onPointerDown={interactive ? (e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          const r = view.printRect;
          dragRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, w: r.width * box.w, h: r.height * box.h };
        } : undefined}
        onPointerMove={interactive ? (e) => {
          const d = dragRef.current;
          if (!d) return;
          onOffsetChange?.({
            x: Math.max(-1, Math.min(1, d.ox + (e.clientX - d.x) / d.w)),
            y: Math.max(-1, Math.min(1, d.oy + (e.clientY - d.y) / d.h)),
          });
        } : undefined}
        onPointerUp={interactive ? () => { dragRef.current = null; } : undefined}
        onWheel={interactive ? (e) => {
          e.preventDefault();
          onScaleChange?.(Math.max(0.2, Math.min(1, scale * (e.deltaY > 0 ? 0.94 : 1.06))));
        } : undefined}
        style={{ width: box.w, height: box.h, maxWidth: '100%', borderRadius: 16, overflow: 'hidden', background: '#f7f7fa', touchAction: interactive ? 'none' : undefined, cursor: interactive ? 'grab' : undefined }}
      />
      <div style={{ display: showCaption ? 'block' : 'none', fontSize: 12, color: '#7c7e89', textAlign: 'center', width: '100%' }}>
        {view.spec.widthPx} × {view.spec.heightPx} px · {view.spec.dpi} DPI · {view.label}
      </div>
    </div>
  );
});
