'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Application } from 'pixi.js';
import { clampTransform, DESIGN_STAGE_H, DESIGN_STAGE_W } from './types';
import type { CustomizeTransform, DesignNode, PdpStage } from './types';
import { mountScene, paintScene } from './render';
import { exportMockup, exportPrintFile } from './export';
import type { PrintFileOptions } from './export';

export interface PdpCanvasHandle {
  /** Nodes as saved today (ids untouched) — ready for canvas_state.surfaces.Front. */
  getNodes(): DesignNode[];
  getTransform(): CustomizeTransform;
  exportPrintFile(options?: PrintFileOptions): Promise<Blob>;
  /** Fit the artwork inside the trim rect, then export at the exact grid. */
  exportPrintFileFit(): Promise<Blob>;
  exportMockup(): Promise<Blob>;
  /** Exactly the fields POST /api/customize expects. */
  buildCustomizePayload(): Promise<{
    multiplier: number;
    offset_x: number;
    offset_y: number;
    print_file_data_url: string;
    mockup_data_url: string;
  }>;
}

export interface PdpCanvasProps {
  stage: PdpStage;
  nodes: DesignNode[];
  className?: string;
  style?: React.CSSProperties;
  showProof?: boolean;
  showGuides?: boolean;
  initialTransform?: Partial<CustomizeTransform>;
  onTransform?: (t: CustomizeTransform) => void;
  onReady?: () => void;
  onError?: (message: string) => void;
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read failed'));
    r.readAsDataURL(b);
  });

export const PdpCanvas = forwardRef<PdpCanvasHandle, PdpCanvasProps>(function PdpCanvas(
  { stage, nodes, className, style, showProof = true, showGuides = true, initialTransform, onTransform, onReady, onError },
  ref,
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const [transform, setTransform] = useState<CustomizeTransform>(() => clampTransform(initialTransform || {}));
  const [exporting, setExporting] = useState(false);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; m: number } | null>(null);

  const paint = useCallback(() => {
    const app = appRef.current;
    if (!app) return;
    paintScene(app, { stage, nodes, transform, showMockup: showProof, showGuides });
  }, [stage, nodes, transform, showProof, showGuides]);

  useEffect(() => {
    let dead = false;
    const host = hostRef.current;
    if (!host) return;
    const width = host.clientWidth || 360;
    mountScene(host, { stage, nodes, transform, showMockup: showProof, showGuides }, width)
      .then((app) => {
        if (dead) { app.destroy(true, { children: true, texture: false }); return; }
        appRef.current = app;
        onReady?.();
      })
      .catch((e) => onError?.(e instanceof Error ? e.message : String(e)));
    return () => {
      dead = true;
      appRef.current?.destroy(true, { children: true, texture: false });
      appRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, showProof, showGuides]);

  useEffect(() => { paint(); }, [paint]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
      const w = host.clientWidth;
      const app = appRef.current;
      if (!app || !w) return;
      app.renderer.resize(w, Math.round((w / DESIGN_STAGE_W) * DESIGN_STAGE_H));
      paint();
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [paint]);

  const commit = useCallback((t: CustomizeTransform) => {
    setTransform(t);
    onTransform?.(t);
  }, [onTransform]);

  const k = (hostRef.current?.clientWidth || 360) / DESIGN_STAGE_W;

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ox: transform.offsetX, oy: transform.offsetY, m: k };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    commit(clampTransform({
      ...transform,
      offsetX: d.ox + (e.clientX - d.x) / d.m,
      offsetY: d.oy + (e.clientY - d.y) / d.m,
    }));
  };
  const onPointerUp = () => { drag.current = null; };

  useImperativeHandle(ref, () => ({
    getNodes: () => nodes,
    getTransform: () => transform,
    exportPrintFile: (options?: PrintFileOptions) => {
      const app = appRef.current;
      if (!app) return Promise.reject(new Error('canvas not ready'));
      return exportPrintFile(app, stage, nodes, transform, options);
    },
    exportPrintFileFit: () => {
      const app = appRef.current;
      if (!app) return Promise.reject(new Error('canvas not ready'));
      return exportPrintFile(app, stage, nodes, transform, { fit: true, exactGrid: true });
    },
    exportMockup: () => {
      const app = appRef.current;
      if (!app) return Promise.reject(new Error('canvas not ready'));
      return exportMockup(app, stage, nodes, transform);
    },
    buildCustomizePayload: async () => {
      const app = appRef.current;
      if (!app) throw new Error('canvas not ready');
      setExporting(true);
      try {
        const [png, jpg] = await Promise.all([
          exportPrintFile(app, stage, nodes, transform),
          exportMockup(app, stage, nodes, transform),
        ]);
        return {
          multiplier: transform.multiplier,
          offset_x: transform.offsetX,
          offset_y: transform.offsetY,
          print_file_data_url: await blobToDataUrl(png),
          mockup_data_url: await blobToDataUrl(jpg),
        };
      } finally {
        setExporting(false);
      }
    },
  }), [stage, nodes, transform, exporting]);

  return (
    <div
      className={className}
      style={{
        '--fabric-ink': '#202126',
        '--fabric-muted': '#7c7e89',
        '--fabric-line': '#e8e8ed',
        '--fabric-soft': '#f7f7fa',
        '--fabric-purple': '#7258e8',
        '--fabric-green': '#22a06b',
        display: 'flex',
        gap: 16,
        alignItems: 'flex-start',
        flexWrap: 'wrap',
        fontFamily: "'DM Sans', system-ui, sans-serif",
        color: 'var(--fabric-ink)',
        ...style,
      } as React.CSSProperties}
    >
      <div
        ref={hostRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{
          position: 'relative',
          width: 'min(420px, 100%)',
          aspectRatio: `${DESIGN_STAGE_W} / ${DESIGN_STAGE_H}`,
          borderRadius: 18,
          overflow: 'hidden',
          background: 'var(--fabric-soft)',
          border: '1px solid var(--fabric-line)',
          touchAction: 'none',
          cursor: drag.current ? 'grabbing' : 'grab',
        }}
      />
      <div style={{ flex: '1 1 210px', minWidth: 200, display: 'grid', gap: 10 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--fabric-muted)' }}>Print file</div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>
            {stage.spec.widthPx} × {Math.round(stage.trim.height * (stage.spec.widthPx / stage.trim.width))} px
          </div>
          <div style={{ fontSize: 12, color: 'var(--fabric-muted)' }}>
            {stage.spec.dpi} DPI · trim {Math.round(stage.trim.width)}×{Math.round(stage.trim.height)} stage px · {stage.spec.source}
          </div>
        </div>
        <label style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--fabric-muted)' }}>
            Scale {Math.round(transform.multiplier * 100)}%
          </span>
          <input
            type="range"
            min={25}
            max={250}
            value={Math.round(transform.multiplier * 100)}
            onChange={(e) => commit(clampTransform({ ...transform, multiplier: Number(e.target.value) / 100 }))}
            style={{ accentColor: 'var(--fabric-purple)' }}
          />
        </label>
        <div style={{ fontSize: 12, color: 'var(--fabric-muted)' }}>
          {exporting ? 'Rendering…' : 'Drag on the proof to reposition'}
        </div>
      </div>
    </div>
  );
});
