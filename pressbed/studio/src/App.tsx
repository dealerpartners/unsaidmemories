import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { animate } from 'animejs';
import { DesignStage, designSize, DESIGN_W } from '@pressbed/canvas';
import type { DesignNode, DesignStageHandle, DesignView } from '@pressbed/canvas';
import Spin3D from './Spin3D';
import CATALOG from './catalog2.json';
import TREE from './tree.json';

interface View extends DesignView { supplier?: string }
interface Product {
  id: string; slug: string; name: string; category: string | null; department: string | null;
  nodes: string[]; brand: string | null; description: string; features: string[];
  visibility: string; print: { w: number; h: number; dpi: number; placement: string } | null;
  views: View[]; personStyles: string[];
}
interface Dept { id: string; name: string; slug: string; count: number; kids: { id: string; name: string; slug: string; count: number }[] }

const PRODUCTS = CATALOG as unknown as Product[];
const DEPTS = TREE as unknown as Dept[];
const FONTS = ['Archivo Black', 'Space Grotesk', 'DM Sans'];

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

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsDataURL(b); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default function App() {
  const [screen, setScreen] = useState<'browse' | 'sheet' | 'canvas'>('browse');
  const [deptId, setDeptId] = useState<string>('all');
  const [sub, setSub] = useState<string>('all');
  const [q, setQ] = useState('');
  const [pi, setPi] = useState(0);
  const product = PRODUCTS[pi] ?? PRODUCTS[0];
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

  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [publishLog, setPublishLog] = useState<{ ok: boolean; msg: string } | null>(null);

  const [prompt, setPrompt] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  const [spin, setSpin] = useState<string | null>(null);
  const [person, setPerson] = useState<{ state: 'idle' | 'working' | 'done' | 'error'; url?: string; msg?: string }>({ state: 'idle' });

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3600); };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setStageW(Math.max(280, Math.min(620, Math.floor(e.contentRect.width)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [screen]);

  useEffect(() => {
    if (screen !== 'canvas') return;
    const el = stageRef.current;
    if (el) animate(el, { scale: [0.965, 1], opacity: [0, 1], duration: 520, ease: 'out(3)' });
  }, [screen, pi, vi]);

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
      const src = await blobToDataUrl(blob);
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
      // A wrap body needs the artwork on the supplier grid, not the photo.
      const b = view.flatWrap ? await ref.current!.exportPrint() : await ref.current!.exportMockup();
      download(b, `${product.slug}-${view.id}-mockup.jpg`);
      say('Mockup downloaded');
    } catch (e) { say(e instanceof Error ? e.message : 'Mockup failed'); }
    setBusy('');
  };

  const turn3d = async () => {
    if (!nodes.length) return say('Add artwork first');
    setBusy('spin');
    try {
      // A wrap body needs the artwork on the supplier grid, not the photo.
      const b = view.flatWrap ? await ref.current!.exportPrint() : await ref.current!.exportMockup();
      setSpin(URL.createObjectURL(b));
    } catch (e) { say(e instanceof Error ? e.message : 'Could not build the 3D body'); }
    setBusy('');
  };

  const renderPerson = async () => {
    if (!nodes.length) return setPerson({ state: 'error', msg: 'Add artwork first.' });
    setPerson({ state: 'working' });
    try {
      const print = await ref.current!.exportPrint();
      const image_data_url = await blobToDataUrl(print);
      const created = await fetch('/api/studio/mockup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          canonical_product_id: product.id,
          placement: view.id.replace(/\d+$/, ''),
          style_group: product.personStyles[0] ?? '',
          option: 'Front',
          image_data_url,
        }),
      });
      if (!created.ok) {
        const t = await created.text();
        let msg = `${created.status}`;
        try { msg = JSON.parse(t)?.error ?? msg; } catch { /* html */ }
        throw new Error(created.status === 404 ? 'This build is the static preview — person mockups run in the app server (/api/studio/mockup).' : msg);
      }
      const { task_key } = await created.json();
      for (let i = 0; i < 24; i++) {
        await sleep(2500);
        const poll = await fetch(`/api/studio/mockup?task_key=${encodeURIComponent(task_key)}`);
        if (!poll.ok) continue;
        const data = await poll.json();
        if (data.status === 'completed') {
          const first = data.mockups?.[0]?.url;
          if (!first) throw new Error('Printful returned no mockups');
          setPerson({ state: 'done', url: first });
          return;
        }
        if (data.status === 'failed') throw new Error(data.error ?? 'Printful could not render this one');
      }
      throw new Error('Timed out waiting for Printful');
    } catch (e) {
      setPerson({ state: 'error', msg: e instanceof Error ? e.message : 'Person mockup failed' });
    }
  };

  const publish = async () => {
    if (!nodes.length) return setPublishLog({ ok: false, msg: 'Nothing to publish yet.' });
    if (!title.trim()) return setPublishLog({ ok: false, msg: 'Give the design a title.' });
    setBusy('publish');
    setPublishLog(null);
    try {
      const print = await ref.current!.exportPrint();
      const mock = await ref.current!.exportMockup();
      const body = {
        title: title.trim(),
        description: desc.trim(),
        category: product.category ?? 'apparel',
        canonical_product_id: product.id,
        product_name: product.name,
        view: view.id,
        print_spec: view.spec,
        design: { app: 'pressbed-studio', version: 1, design_width: ds.w, design_height: ds.h, nodes },
        print_file_data_url: await blobToDataUrl(print),
        mockup_data_url: await blobToDataUrl(mock),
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

  const dept = DEPTS.find((d) => d.id === deptId) ?? null;
  const shown = PRODUCTS.map((p, i) => ({ p, i })).filter(({ p }) => {
    const inDept = !dept || p.department === dept.name || (sub !== 'all' && p.nodes.some((n) => n.startsWith(`${dept.name} / ${sub}`)));
    const inSub = sub === 'all' || p.nodes.some((n) => n.split(' / ')[1] === sub);
    const inQ = !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()) || (p.brand ?? '').toLowerCase().includes(q.trim().toLowerCase());
    return inDept && inSub && inQ;
  });

  const openProduct = (i: number) => { setPi(i); setVi(0); setScreen('sheet'); };

  const startCanvas = useCallback(() => {
    if (!nodes.length) {
      const n: DesignNode = { ...base, id: nid('t'), kind: 'text', name: 'UNSAID',
        x: Math.round((DESIGN_W - 820) / 2), y: Math.round(ds.h * 0.3),
        text: 'UNSAID', fontSize: 108, fontFamily: 'Archivo Black', fontStyle: 'normal',
        fill: '#202126', align: 'center', width: 820 } as DesignNode;
      setNodes([n]);
      setSel(n.id);
    }
    setScreen('canvas');
  }, [nodes.length, ds.h]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <b>Unsaid Studio</b>
          <span>Designable catalogue · {PRODUCTS.length} products with supplier print geometry, drawn from {DEPTS.length} taxonomy departments</span>
        </div>
        <nav className="steps">
          <button aria-pressed={screen === 'browse'} onClick={() => setScreen('browse')}>1 · Catalogue</button>
          <button aria-pressed={screen === 'sheet'} onClick={() => screen !== 'browse' && setScreen('sheet')} disabled={screen === 'browse'}>2 · Product</button>
          <button aria-pressed={screen === 'canvas'} onClick={() => screen !== 'browse' && startCanvas()} disabled={screen === 'browse'}>3 · Canvas</button>
        </nav>
      </header>

      {screen === 'browse' && (
        <section className="card browse">
          <div className="filters">
            <label className="deptsel">Department
              <select value={deptId} onChange={(e) => { setDeptId(e.target.value); setSub('all'); }}>
                <option value="all">All departments · {DEPTS.length}</option>
                {DEPTS.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.count}</option>)}
              </select>
            </label>
            <label className="searchbox">Search
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tee, hoodie, mug, brand" />
            </label>
          </div>

          {dept && (
            <div className="subcats" role="tablist" aria-label={`${dept.name} subcategories`}>
              <button role="tab" aria-selected={sub === 'all'} onClick={() => setSub('all')}>All {dept.name}</button>
              {dept.kids.map((k) => (
                <button key={k.id} role="tab" aria-selected={sub === k.name} onClick={() => setSub(k.name)}>
                  {k.name} <em>{k.count}</em>
                </button>
              ))}
            </div>
          )}

          <div className="cards">
            {shown.map(({ p, i }) => (
              <article key={p.id} className="pcard">
                <div className="pimg">
                  {p.views[0] ? <img src={p.views[0].imageUrl} alt={p.name} loading="lazy" /> : <span className="hint">no mockup</span>}
                </div>
                <div className="pbody">
                  <h3>{p.name}</h3>
                  <div className="pmeta">{p.brand ?? p.category ?? 'Supplier'} · {p.category ?? 'apparel'} · {p.views.length} view{p.views.length === 1 ? '' : 's'}</div>
                  {p.print && <div className="pspec">{p.print.w} × {p.print.h} px · {p.print.dpi} DPI · {p.print.placement.replace(/_/g, " ")}</div>}
                  <div className="prow">
                    <button className="ghost" onClick={() => openProduct(i)}>Details</button>
                    <button className="primary" onClick={() => { setPi(i); setVi(0); startCanvas(); }}>Design this</button>
                  </div>
                </div>
              </article>
            ))}
            {!shown.length && <div className="hint">Nothing printable in this node yet. Print geometry has landed on {PRODUCTS.length} products; the rest of the catalogue has no print area from the supplier feed.</div>}
          </div>
        </section>
      )}

      {screen === 'sheet' && (
        <section className="card sheet">
          <div className="sheet-media">
            <img src={view.imageUrl} alt={product.name} />
            <div className="viewtabs">
              {product.views.map((v, i) => (
                <button key={v.id + i} aria-pressed={i === vi} onClick={() => setVi(i)}>{v.label}</button>
              ))}
            </div>
          </div>
          <div className="sheet-info">
            <button className="mini" onClick={() => setScreen('browse')}>← Catalogue</button>
            <h2>{product.name}</h2>
            <div className="pmeta">{product.brand ?? product.category} · fulfilled by {product.print ? 'Printful' : 'supplier'}</div>

            <p className="desc">{product.description || 'The supplier feed has no description for this product yet.'}</p>

            <dl className="facts">
              <div><dt>Print file</dt><dd>{view.spec.widthPx} × {view.spec.heightPx} px @ {view.spec.dpi} DPI</dd></div>
              <div><dt>Print area</dt><dd>{(view.spec.widthPx / view.spec.dpi).toFixed(1)} × {(view.spec.heightPx / view.spec.dpi).toFixed(1)} in</dd></div>
              <div><dt>Placement</dt><dd>{view.label}</dd></div>
              <div><dt>Source</dt><dd>{product.supplier} · blueprint sync</dd></div>
              <div><dt>Taxonomy</dt><dd>{product.nodes[0] ?? 'unmapped'}</dd></div>
              <div><dt>Production</dt><dd>2–5 business days, then carrier transit</dd></div>
            </dl>

            {product.features.length > 0 && (
              <ul className="feats">{product.features.map((f) => <li key={f}>{f}</li>)}</ul>
            )}

            <div className="prow">
              <button className="primary" onClick={startCanvas}>Design this</button>
              <button className="ghost" onClick={() => setScreen('browse')}>Back</button>
            </div>
          </div>
        </section>
      )}

      {screen === 'canvas' && (
        <div className="editor">
          <section className="card stage">
            <div className="stagebar">
              <div>
                <h1>{product.name}</h1>
                <div className="sub">{view.label} · {product.department ?? product.category} · {product.views.length} views</div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="ghost" aria-pressed={guides} onClick={() => setGuides((g) => !g)}>{guides ? 'Hide guides' : 'Show guides'}</button>
                <button className="ghost" onClick={() => setScreen('sheet')}>Product</button>
              </div>
            </div>

            <div className="viewtabs left">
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
            <div className="hint">Click to select · drag to move · drop an image onto the garment</div>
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

            {product.category === 'apparel' && <div className="sect">
              <div className="sect-title">On a person</div>
              <button className="primary" onClick={renderPerson} disabled={person.state === 'working'}>
                {person.state === 'working' ? 'Rendering…' : 'Render on a person'}
              </button>
              {person.state === 'error' && <div className="note bad">{person.msg}</div>}
              {person.state === 'done' && person.url && (
                <>
                  <img className="person" src={person.url} alt="Mockup on a person" />
                  <div className="hint">Generated by Printful for this design and garment.</div>
                </>
              )}
              {person.state === 'idle' && (
                <>
                  <img className="person" src="/person-sample.jpg" alt="Verified person mockup from this store" />
                  <div className="hint">Last verified render from your store (blueprint 12, Women's 1 style) with a test design.</div>
                </>
              )}
            </div>}

            {(view.flatWrap || product.category === 'drinkware') && <div className="sect">
              <div className="sect-title">Turn it</div>
              <button className="ghost wide" onClick={turn3d} disabled={busy === 'spin'}>
                {busy === 'spin' ? 'Building…' : 'Open 3D body'}
              </button>
              {spin && <Spin3D src={spin} />}
              {!spin && <div className="hint">Drinkware spins as a solid of revolution with your live artwork as the texture.</div>}
            </div>}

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
                <input value={product.department ?? ''} readOnly />
              </label>
              <button className="primary" onClick={publish} disabled={busy === 'publish'}>
                {busy === 'publish' ? 'Publishing…' : 'Publish design'}
              </button>
              {publishLog && <div className={publishLog.ok ? 'note ok' : 'note bad'}>{publishLog.msg}</div>}
              <div className="hint">Writes a design row, print file and mockup through /api/studio/publish.</div>
            </div>
          </aside>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
