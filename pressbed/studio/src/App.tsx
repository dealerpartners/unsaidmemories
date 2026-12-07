import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DesignStage, designSize, DESIGN_W } from '@pressbed/canvas';
import type { DesignNode, DesignStageHandle, DesignView } from '@pressbed/canvas';
import CATALOG from './catalog.json';

interface Product { id: string; slug: string; name: string; category: string; views: DesignView[] }
const PRODUCTS = CATALOG as unknown as Product[];
const FONTS = ['Archivo Black', 'Space Grotesk', 'DM Sans'];
const CATEGORIES = ['apparel', 'drinkware', 'accessories', 'home', 'keepsakes'];

let seq = 1;
const nid = (p: string) => `${p}${Date.now().toString(36)}${seq++}`;
const base = { rotation: 0, opacity: 1, scaleX: 1, scaleY: 1 };

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 6000);
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Image could not be decoded'));
    i.src = src;
  });

const fileToDataUrl = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error('Could not read that file'));
    r.readAsDataURL(f);
  });

export default function App() {
  const [pi, setPi] = useState(0);
  const product = PRODUCTS[pi];
  const [vi, setVi] = useState(0);
  const view = product.views[Math.min(vi, product.views.length - 1)];
  const ds = useMemo(() => designSize(view.spec), [view]);
  const kPx = view.spec.widthPx / DESIGN_W;

  const [nodes, setNodes] = useState<DesignNode[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [guides, setGuides] = useState(true);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const ref = useRef<DesignStageHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageW, setStageW] = useState(520);

  // publish form
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [cat, setCat] = useState('apparel');
  const [publishLog, setPublishLog] = useState<{ ok: boolean; msg: string } | null>(null);

  // ai
  const [prompt, setPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3200); };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStageW(Math.max(280, Math.min(620, Math.floor(e.contentRect.width)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!nodes.length) {
      const n: DesignNode = { ...base, id: nid('t'), kind: 'text', name: 'UNSAID', x: Math.round((DESIGN_W - 820) / 2), y: Math.round(ds.h * 0.3),
        text: 'UNSAID', fontSize: 108, fontFamily: 'Archivo Black', fontStyle: 'normal', fill: '#202126',
        align: 'center', width: 820 } as DesignNode;
      setNodes([n]);
      setSel(n.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = nodes.find((n) => n.id === sel) ?? null;

  const centre = (w: number, h: number) => ({ x: Math.round((DESIGN_W - w) / 2), y: Math.round((ds.h - h) / 2) });

  const addText = (text = 'Your words') => {
    const size = Math.round(ds.h * 0.09);
    const n: DesignNode = { ...base, id: nid('t'), kind: 'text', name: text.slice(0, 14),
      ...centre(700, size), text, fontSize: size, fontFamily: 'Archivo Black', fontStyle: 'normal',
      fill: '#202126', align: 'center', width: 700 } as DesignNode;
    setNodes((x) => [...x, n]);
    setSel(n.id);
  };

  const addImageNode = async (src: string, naturalW: number, naturalH: number, name: string, at?: { x: number; y: number }) => {
    const w = Math.round(DESIGN_W * 0.55);
    const h = Math.round((naturalH / naturalW) * w);
    const n: DesignNode = { ...base, id: nid('i'), kind: 'image', name: name.slice(0, 18),
      x: at ? Math.round(at.x - w / 2) : Math.round((DESIGN_W - w) / 2),
      y: at ? Math.round(at.y - h / 2) : Math.round((ds.h - h) / 2),
      width: w, height: h, src, naturalWidth: naturalW, naturalHeight: naturalH } as DesignNode;
    setNodes((x) => [...x, n]);
    setSel(n.id);
  };

  const handleFiles = async (files: File[], at?: { x: number; y: number }) => {
    const f = files[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) return say('That file is not an image');
    setBusy('upload');
    try {
      const src = await fileToDataUrl(f);
      const img = await loadImage(src);
      await addImageNode(src, img.naturalWidth, img.naturalHeight, f.name, at);
      say(`${f.name} placed on the ${view.label.toLowerCase()}`);
    } catch (e) {
      say(e instanceof Error ? e.message : 'Upload failed');
    }
    setBusy('');
  };

  const generate = async () => {
    if (!prompt.trim()) return say('Describe the artwork first');
    setAiBusy(true);
    try {
      const w = 1024, h = Math.round((1024 * ds.h) / ds.w);
      const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.trim())}?width=${w}&height=${Math.min(1536, h)}&seed=${Math.floor(Math.random() * 1e6)}&nologo=true&model=flux`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Image service returned ${res.status}`);
      const blob = await res.blob();
      const src = await new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(blob); });
      const img = await loadImage(src);
      await addImageNode(src, img.naturalWidth, img.naturalHeight, prompt.trim().slice(0, 18));
      say('Generated and placed');
    } catch (e) {
      say(e instanceof Error ? e.message : 'Generation failed');
    }
    setAiBusy(false);
  };

  const update = (patch: Partial<DesignNode>) => {
    if (!sel) return;
    setNodes((x) => x.map((n) => (n.id === sel ? ({ ...n, ...patch } as DesignNode) : n)));
  };

  const remove = (id: string) => {
    setNodes((x) => x.filter((n) => n.id !== id));
    if (sel === id) setSel(null);
  };

  const exportPrint = async () => {
    if (!nodes.length) return say('Add artwork first');
    setBusy('print');
    try {
      const b = await ref.current!.exportPrint();
      download(b, `${product.slug}-${view.id}-${view.spec.widthPx}x${view.spec.heightPx}.png`);
      say(`Print file ready · ${view.spec.widthPx} × ${view.spec.heightPx} px at ${view.spec.dpi} DPI`);
    } catch (e) { say(e instanceof Error ? e.message : 'Export failed'); }
    setBusy('');
  };

  const exportMock = async () => {
    if (!nodes.length) return say('Add artwork first');
    setBusy('mock');
    try {
      const b = await ref.current!.exportMockup();
      download(b, `${product.slug}-${view.id}-mockup.jpg`);
      say('Mockup downloaded');
    } catch (e) { say(e instanceof Error ? e.message : 'Mockup failed'); }
    setBusy('');
  };

  const [cat2, setCat2] = useState('all');
  const [q, setQ] = useState('');
  const CATS = useMemo(() => ['all', ...Array.from(new Set(PRODUCTS.map((p) => p.category)))], []);
  const shown = PRODUCTS.map((p, i) => ({ p, i })).filter(({ p }) =>
    (cat2 === 'all' || p.category === cat2) && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));

  const changeProduct = useCallback((i: number) => { setPi(i); setVi(0); }, []);

  const publish = async () => {
    if (!nodes.length) return setPublishLog({ ok: false, msg: 'Nothing to publish yet.' });
    if (!title.trim()) return setPublishLog({ ok: false, msg: 'Give the design a title.' });
    setBusy('publish');
    setPublishLog(null);
    try {
      const print = await ref.current!.exportPrint();
      const mock = await ref.current!.exportMockup();
      const toUrl = (b: Blob) => new Promise<string>((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(b); });
      const body = {
        title: title.trim(),
        description: desc.trim(),
        category: cat,
        canonical_product_id: product.id,
        product_name: product.name,
        view: view.id,
        print_spec: view.spec,
        design: { app: 'pressbed-studio', version: 1, design_width: ds.w, design_height: ds.h, nodes },
        print_file_data_url: await toUrl(print),
        mockup_data_url: await toUrl(mock),
      };
      const res = await fetch('/api/studio/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* non-JSON */ }
      if (!res.ok) throw new Error(data?.error || `${res.status} ${res.statusText}`);
      setPublishLog({ ok: true, msg: data?.design_id ? `Published · design ${data.design_id.slice(0, 8)}` : 'Published' });
    } catch (e) {
      setPublishLog({ ok: false, msg: e instanceof Error ? e.message : 'Publish failed' });
    }
    setBusy('');
  };

  const inches = useMemo(() => {
    const w = view.spec.widthPx / view.spec.dpi;
    const h = view.spec.heightPx / view.spec.dpi;
    return `${w.toFixed(1)} × ${h.toFixed(1)} in`;
  }, [view]);

  return (
    <div className="app">
      <section className="card stage">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <h1>Unsaid Studio</h1>
            <div className="sub">Live supplier mockups · {PRODUCTS.length} products · {product.name}</div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="ghost" aria-pressed={guides} onClick={() => setGuides((g) => !g)}>{guides ? 'Hide guides' : 'Show guides'}</button>
          </div>
        </div>

        <div className="filterbar">
          <div className="cats">
            {CATS.map((c) => (
              <button key={c} aria-pressed={c === cat2} onClick={() => setCat2(c)}>{c === 'all' ? 'All' : c}</button>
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
            <button key={v.id + i} aria-pressed={i === vi} onClick={() => setVi(i)}>{v.label}</button>
          ))}
        </div>

        <div className="viewer" ref={stageRef}>
          <DesignStage
            ref={ref}
            view={view}
            nodes={nodes}
            selectedId={sel}
            onSelect={setSel}
            onNodesChange={setNodes}
            onDropFiles={handleFiles}
            width={stageW}
            showGuides={guides}
          />
        </div>
        <div className="caption">{view.spec.widthPx} × {view.spec.heightPx} px · {view.spec.dpi} DPI · {inches}</div>
        <div className="hint">Click an item to select · drag to move · drop an image straight onto the garment</div>
      </section>

      <aside className="card panel">
        <div className="meta">
          <b>{view.spec.widthPx} × {view.spec.heightPx} px</b> at {view.spec.dpi} DPI<br />
          Prints at {inches} · {view.label}
        </div>

        <div className="sect">
          <div className="sect-title">Layers</div>
          <div className="layers">
            {!nodes.length && <div className="hint">Nothing yet — add text, upload art or generate one.</div>}
            {nodes.map((n) => (
              <div key={n.id} className="layer" aria-selected={n.id === sel}>
                <button className="layer-name" onClick={() => setSel(n.id)}>
                  <span className="kind">{n.kind}</span> {n.name || n.kind}
                </button>
                <button className="mini" onClick={() => remove(n.id)}>remove</button>
              </div>
            ))}
          </div>
        </div>

        {selected && (
          <div className="sect inspector">
            <div className="sect-title">Selected · {selected.kind}</div>
            {selected.kind === 'text' && (
              <>
                <label>Text
                  <textarea rows={2} value={selected.text ?? ''} onChange={(e) => {
                    const t = e.target.value;
                    update({ text: t, name: t.slice(0, 14) } as Partial<DesignNode>);
                  }} />
                </label>
                <div className="row">
                  <label style={{ width: 96 }}>Size
                    <input type="number" min={8} max={400} value={Math.round(selected.fontSize)} onChange={(e) => update({ fontSize: Number(e.target.value) } as Partial<DesignNode>)} />
                  </label>
                  <label style={{ flex: 1 }}>Font
                    <select value={selected.fontFamily} onChange={(e) => update({ fontFamily: e.target.value } as Partial<DesignNode>)}>
                      {FONTS.map((f) => <option key={f}>{f}</option>)}
                    </select>
                  </label>
                </div>
                <div className="row">
                  <label style={{ flex: 1 }}>Colour
                    <input type="color" value={selected.fill} onChange={(e) => update({ fill: e.target.value } as Partial<DesignNode>)} />
                  </label>
                  <label style={{ width: 88 }}>Width
                    <input type="number" min={80} max={1400} value={Math.round(selected.width ?? 700)} onChange={(e) => update({ width: Number(e.target.value) } as Partial<DesignNode>)} />
                  </label>
                </div>
              </>
            )}
            {selected.kind === 'image' && (
              <div className="row">
                <label style={{ flex: 1 }}>Opacity
                  <input type="range" min={10} max={100} value={Math.round((selected.opacity ?? 1) * 100)} onChange={(e) => update({ opacity: Number(e.target.value) / 100 } as Partial<DesignNode>)} />
                </label>
                <label style={{ width: 96 }}>Scale
                  <input type="number" step={0.05} min={0.1} max={3} value={Number((selected.scaleX ?? 1).toFixed(2))} onChange={(e) => update({ scaleX: Number(e.target.value), scaleY: Number(e.target.value) } as Partial<DesignNode>)} />
                </label>
              </div>
            )}
            <div className="row">
              <label style={{ width: 108 }}>X · print px
                <input type="number" value={Math.round((selected.x + (selected.width ?? 0) / 2) * kPx)} onChange={(e) => update({ x: Number(e.target.value) / kPx - (selected.width ?? 0) / 2 } as Partial<DesignNode>)} />
              </label>
              <label style={{ width: 108 }}>Y · print px
                <input type="number" value={Math.round(selected.y * kPx)} onChange={(e) => update({ y: Number(e.target.value) / kPx } as Partial<DesignNode>)} />
              </label>
              <button className="ghost" style={{ marginTop: 18 }} onClick={() => {
                const w = selected.width ?? 200;
                update({ x: Math.round((DESIGN_W - w) / 2), y: Math.round(ds.h * 0.3) } as Partial<DesignNode>);
              }}>Centre</button>
            </div>
          </div>
        )}

        <div className="sect">
          <div className="sect-title">Add</div>
          <div className="row">
            <input value={''} style={{ display: 'none' }} readOnly />
            <button className="primary" style={{ flex: 1 }} onClick={() => addText()}>Add text</button>
            <label className="upload">
              <input type="file" accept="image/*" hidden onChange={(e) => e.target.files && handleFiles([e.target.files[0]])} />
              Upload
            </label>
          </div>
          <div className="ai">
            <input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the artwork" />
            <button className="primary" disabled={aiBusy} onClick={generate}>{aiBusy ? 'Generating…' : 'Generate'}</button>
          </div>
        </div>

        <div className="sect">
          <div className="sect-title">Export</div>
          <button className="primary" onClick={exportPrint} disabled={busy === 'print'}>
            Download print file ({view.spec.widthPx}×{view.spec.heightPx})
          </button>
          <button className="ghost wide" onClick={exportMock} disabled={busy === 'mock'}>Download mockup</button>
          <div className="hint">Print file is artwork only, on the supplier grid. Mockup is the photo with art composited.</div>
        </div>

        <div className="sect">
          <div className="sect-title">Publish</div>
          <label>Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Kin Keeper Tee" />
          </label>
          <label>Description
            <textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What it is, who it's for" />
          </label>
          <label>Category
            <select value={cat} onChange={(e) => setCat(e.target.value)}>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <button className="primary" onClick={publish} disabled={busy === 'publish'}>
            {busy === 'publish' ? 'Publishing…' : 'Publish design'}
          </button>
          {publishLog && <div className={publishLog.ok ? 'note ok' : 'note bad'}>{publishLog.msg}</div>}
          <div className="hint">Posts the design, print file and mockup to /api/studio/publish on this domain.</div>
        </div>
      </aside>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
