import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MockupViewer } from '@pressbed/canvas';
import type { DesignNode, MockupView, MockupViewerHandle } from '@pressbed/canvas';
import CATALOG from './catalog.json';

interface Product { id: string; slug: string; name: string; category: string; views: MockupView[] }
const PRODUCTS = CATALOG as unknown as Product[];

let seq = 1;
const nid = (p: string) => `${p}${seq++}`;
const base = { rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 };

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export default function App() {
  const [pi, setPi] = useState(0);
  const product = PRODUCTS[pi];
  const [vi, setVi] = useState(0);
  const view = product.views[Math.min(vi, product.views.length - 1)];
  const starter = (): DesignNode => ({ ...base, id: 't0', kind: 'text', name: 'UNSAID', x: 0, y: 0,
    text: 'UNSAID', fontSize: 54, fontFamily: 'Archivo Black', fontStyle: 'normal', fill: '#202126',
    align: 'center', width: 560 } as DesignNode);
  const [nodes, setNodes] = useState<DesignNode[]>([starter()]);
  const [scale, setScale] = useState(0.94);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [text, setText] = useState('UNSAID');
  const [size, setSize] = useState(54);
  const [color, setColor] = useState('#202126');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const ref = useRef<MockupViewerHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = useState(420);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStageW(Math.max(260, Math.min(560, Math.floor(e.contentRect.width)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2600); };

  const addText = () => {
    const n: DesignNode = { ...base, id: nid('t'), kind: 'text', name: text.slice(0, 14) || 'Text', x: 0, y: 0,
      text: text || ' ', fontSize: size, fontFamily: 'Archivo Black', fontStyle: 'normal', fill: color,
      align: 'center', width: 560 } as DesignNode;
    setNodes((x) => [...x, n]);
  };

  const addImage = (file: File) => {
    const r = new FileReader();
    r.onload = () => {
      const img = new Image();
      img.onload = () => {
        const w = 560;
        const n: DesignNode = { ...base, id: nid('i'), kind: 'image', name: file.name.slice(0, 16),
          x: 0, y: 0, width: w, height: Math.round((img.height / img.width) * w), src: String(r.result),
          naturalWidth: img.width, naturalHeight: img.height, blend: 'multiply' } as DesignNode;
        setNodes((x) => [...x, n]);
      };
      img.src = String(r.result);
    };
    r.readAsDataURL(file);
  };

  const exportPrint = async () => {
    if (!nodes.length) return say('Add something to the design first');
    setBusy('print');
    try {
      const b = await ref.current!.exportPrintFile();
      const v = view;
      download(b, `${product.slug}-${v.id}-${v.spec.widthPx}x${v.spec.heightPx}.png`);
      say(`Print file ready · ${v.spec.widthPx} × ${v.spec.heightPx} px at ${v.spec.dpi} DPI`);
    } catch (e) { say(e instanceof Error ? e.message : 'Export failed'); }
    setBusy('');
  };

  const exportMock = async () => {
    if (!nodes.length) return say('Add something to the design first');
    setBusy('mock');
    try {
      const b = await ref.current!.exportMockup();
      download(b, `${product.slug}-${view.id}-mockup.jpg`);
      say('Mockup downloaded');
    } catch (e) { say(e instanceof Error ? e.message : 'Mockup failed'); }
    setBusy('');
  };

  const copyJson = async () => {
    const state = {
      app: 'Fabric Design Studio', version: 2,
      surfaces: { [view.id === 'default' ? 'Front' : view.id.charAt(0).toUpperCase() + view.id.slice(1)]: nodes },
      productName: product.name, productType: product.slug, garmentColor: '#ffffff',
    };
    try { await navigator.clipboard.writeText(JSON.stringify(state)); say('Design JSON copied'); }
    catch { say('Clipboard blocked — use the print file instead'); }
  };

  const inches = useMemo(() => {
    const w = view.spec.widthPx / view.spec.dpi;
    const h = view.spec.heightPx / view.spec.dpi;
    return `${w.toFixed(1)} × ${h.toFixed(1)} in`;
  }, [view]);

  const changeProduct = useCallback((i: number) => { setPi(i); setVi(0); setOffset({ x: 0, y: 0 }); }, []);
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const CATS = useMemo(() => ['all', ...Array.from(new Set(PRODUCTS.map((p) => p.category)))], []);
  const shown = PRODUCTS.map((p, i) => ({ p, i })).filter(({ p }) =>
    (cat === 'all' || p.category === cat) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <div className="app">
      <section className="card stage">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h1>Unsaid Studio</h1>
            <div className="sub">Live supplier mockups · {PRODUCTS.length} products · {product.name}</div>
          </div>
          <button className="ghost" onClick={copyJson}>Copy design JSON</button>
        </div>

        <div className="filterbar">
          <div className="cats">
            {CATS.map((c) => (
              <button key={c} aria-pressed={c === cat} onClick={() => setCat(c)}>{c === 'all' ? 'All' : c}</button>
            ))}
          </div>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${PRODUCTS.length} products`} />
        </div>

        <div className="chips">
          {shown.map(({ p, i }) => (
            <button key={p.id} className="chip" aria-pressed={i === pi} onClick={() => changeProduct(i)}>{p.name}</button>
          ))}
          {!shown.length && <span className="hint">No product matches “{q}”.</span>}
        </div>

        <div className="views">
          {product.views.map((v, i) => (
            <button key={v.id + i} aria-pressed={i === vi} onClick={() => { setVi(i); setOffset({ x: 0, y: 0 }); }}>{v.label}</button>
          ))}
        </div>

        <div className="viewer" ref={stageRef}>
        <MockupViewer
          ref={ref}
          key={product.id}
          views={product.views}
          index={vi}
          showTabs={false}
          showCaption={false}
          onViewChange={(v) => setVi(product.views.findIndex((x) => x.id === v.id))}
          nodes={nodes}
          width={stageW}
          scale={scale}
          offset={offset}
          interactive
          onOffsetChange={setOffset}
          onScaleChange={setScale}
        />
        </div>
        <div className="caption">{view.spec.widthPx} × {view.spec.heightPx} px · {view.spec.dpi} DPI · {view.label}</div>
        <div className="hint" style={{ marginTop: 8 }}>Drag on the garment to move the artwork · scroll to resize</div>
      </section>

      <aside className="card panel">
        <div className="meta">
          <b>{view.spec.widthPx} × {view.spec.heightPx} px</b> at {view.spec.dpi} DPI<br />
          Prints at {inches} · {view.label}
        </div>

        <div className="row">
          <label style={{ flex: 1 }}>Text
            <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Your words" />
          </label>
        </div>
        <div className="row">
          <label style={{ width: 84 }}>Size
            <input type="number" value={size} min={10} max={200} onChange={(e) => setSize(Number(e.target.value))} />
          </label>
          <label style={{ flex: 1 }}>Colour
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ height: 36, borderRadius: 10, border: '1px solid var(--line)', background: '#fff' }} />
          </label>
        </div>
        <button className="primary" onClick={addText}>Add text</button>

        <label style={{ border: '1px dashed var(--line)', borderRadius: 12, padding: 10, textAlign: 'center', cursor: 'pointer' }}>
          <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && addImage(e.target.files[0])} />
          <span style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>Upload artwork</span>
        </label>

        <label>Artwork scale {(scale * 100).toFixed(0)}%
          <input type="range" min={20} max={100} value={Math.round(scale * 100)} onChange={(e) => setScale(Number(e.target.value) / 100)} />
        </label>

        {nodes.length > 0 && (
          <div className="layers">
            {nodes.map((n) => (
              <div className="layer" key={n.id}>
                <span>{n.kind} · {(n as any).text || n.name}</span>
                <button onClick={() => setNodes((x) => x.filter((y) => y.id !== n.id))}>remove</button>
              </div>
            ))}
          </div>
        )}

        <button className="primary" onClick={exportPrint} disabled={busy !== ''}>
          {busy === 'print' ? 'Rendering print file…' : `Download print file (${view.spec.widthPx}×${view.spec.heightPx})`}
        </button>
        <button className="ghost" onClick={exportMock} disabled={busy !== ''}>
          {busy === 'mock' ? 'Rendering mockup…' : 'Download mockup'}
        </button>
        <div className="hint">
          Print file is the artwork only, at the supplier grid. Mockup is the photo with the artwork composited.
        </div>
      </aside>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
