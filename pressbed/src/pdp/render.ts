/**
 * PixiJS renderer for unsaid's DesignNode tree.
 *
 * Parity rules copied from the Konva customizer:
 *  - node x/y is the node's anchor: top-left for text/rect/image/line,
 *    centre for circle (Konva semantics)
 *  - rotation is degrees, opacity 0..1, scaleX/scaleY multiply
 *  - the print file is the TRIM rect rendered at
 *    pixelRatio = spec.widthPx / trim.width (their exact export ratio)
 */
import { Application, Container, Graphics, Sprite, Text, Texture, Assets } from 'pixi.js';
import type { DesignNode, PdpStage, CustomizeTransform } from './types';

const imageCache = new Map<string, HTMLImageElement>();

export function loadNodeImage(src: string): Promise<HTMLImageElement> {
  const hit = imageCache.get(src);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { imageCache.set(src, img); resolve(img); };
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

const rad = (deg: number) => (deg * Math.PI) / 180;

function applyBase(c: Container, n: DesignNode) {
  c.position.set(n.x, n.y);
  c.rotation = rad(n.rotation || 0);
  c.alpha = n.opacity ?? 1;
  c.scale.set(n.scaleX ?? 1, n.scaleY ?? 1);
}

function polyline(points: number[], stroke: string, strokeWidth: number, arrow?: { l: number; w: number }) {
  const g = new Graphics();
  if (!points.length) return g;
  g.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) g.lineTo(points[i], points[i + 1]);
  g.stroke({ width: strokeWidth, color: stroke, cap: 'round', join: 'round' });
  if (arrow && points.length >= 4) {
    const n = points.length;
    const x2 = points[n - 2], y2 = points[n - 1];
    const x1 = points[n - 4], y1 = points[n - 3];
    const a = Math.atan2(y2 - y1, x2 - x1);
    const l = arrow.l, w = arrow.w;
    g.moveTo(x2 - l * Math.cos(a - w / 2), y2 - l * Math.sin(a - w / 2))
      .lineTo(x2, y2)
      .lineTo(x2 - l * Math.cos(a + w / 2), y2 - l * Math.sin(a + w / 2))
      .stroke({ width: strokeWidth, color: stroke, cap: 'round', join: 'round' });
  }
  return g;
}

/** Build one node. Images resolve asynchronously and are added when ready. */
export function nodeToPixi(n: DesignNode): Container {
  if (n.kind === 'group') {
    const g = new Container();
    applyBase(g, n);
    for (const child of n.children ?? []) g.addChild(nodeToPixi(child));
    return g;
  }
  if (n.kind === 'text') {
    const t = new Text({
      text: n.text ?? '',
      style: {
        fontFamily: n.fontFamily || 'DM Sans',
        fontSize: n.fontSize || 24,
        fill: n.fill || '#202126',
        fontStyle: (n.fontStyle || 'normal') as 'normal' | 'italic' | 'oblique',
        align: n.align || 'left',
        letterSpacing: n.letterSpacing ?? 0,
        lineHeight: (n.lineHeight ?? 1.2) * (n.fontSize || 24),
        // Konva wraps text inside its declared `width`; so must we, or
        // multi-line headlines come out as one clipped line.
        wordWrap: !!n.width,
        wordWrapWidth: n.width || 0,
        breakWords: true,
      },
    });
    applyBase(t, n);
    return t;
  }
  if (n.kind === 'rect') {
    const g = new Graphics();
    const r = Math.max(0, n.cornerRadius || 0);
    const w = n.width || 0, h = n.height || 0;
    if (r > 0) g.roundRect(0, 0, w, h, r); else g.rect(0, 0, w, h);
    if (n.fill && n.fill !== 'transparent') g.fill(n.fill);
    if (n.strokeWidth > 0 && n.stroke && n.stroke !== 'transparent') {
      g.stroke({ width: n.strokeWidth, color: n.stroke, alignment: 0 });
    }
    applyBase(g, n);
    return g;
  }
  if (n.kind === 'circle') {
    const g = new Graphics();
    g.circle(0, 0, n.radius || 0);
    if (n.fill && n.fill !== 'transparent') g.fill(n.fill);
    if (n.strokeWidth > 0 && n.stroke && n.stroke !== 'transparent') {
      g.stroke({ width: n.strokeWidth, color: n.stroke });
    }
    applyBase(g, n);
    return g;
  }
  if (n.kind === 'line' || n.kind === 'arrow') {
    const g = n.kind === 'arrow'
      ? polyline(n.points || [], n.stroke || '#202126', n.strokeWidth || 2, {
          l: n.pointerLength ?? (n.strokeWidth || 2) * 4,
          w: rad(n.pointerWidth ?? 30),
        })
      : polyline(n.points || [], n.stroke || '#202126', n.strokeWidth || 2);
    applyBase(g, n);
    return g;
  }

  // image
  const wrap = new Container();
  applyBase(wrap, n);
  const sprite = new Sprite({ texture: Texture.WHITE });
  sprite.width = n.width || 1;
  sprite.height = n.height || 1;
  sprite.visible = false;
  wrap.addChild(sprite);
  loadNodeImage(n.src)
    .then((img) => {
      const tex = Texture.from(img);
      sprite.texture = tex;
      sprite.visible = true;
    })
    .catch(() => {});
  return wrap;
}

export interface SceneOptions {
  stage: PdpStage;
  nodes: DesignNode[];
  transform: CustomizeTransform;
  /** Show the product photo under the artwork. */
  showMockup?: boolean;
  /** Guide rects (trim/safe) are never part of either export. */
  showGuides?: boolean;
}

/** Screen scene: photo (multiply artwork) + trim guides, sized to the card. */
export async function mountScene(
  host: HTMLElement,
  opts: SceneOptions,
  cssWidth: number,
): Promise<Application> {
  const app = new Application();
  await app.init({
    width: Math.max(1, Math.round(cssWidth)),
    height: Math.max(1, Math.round((cssWidth / 420) * 500)),
    backgroundAlpha: 0,
    antialias: true,
    resolution: Math.min(2, window.devicePixelRatio || 1),
    autoDensity: true,
  });
  host.appendChild(app.canvas);
  app.canvas.style.display = 'block';
  app.canvas.style.width = '100%';
  app.canvas.style.height = '100%';
  paintScene(app, opts);
  return app;
}

export interface SceneRefs {
  world: Container;
  art: Container;
  photo: Container | null;
  guides: Container | null;
}

export function paintScene(app: Application, opts: SceneOptions): SceneRefs {
  const { stage, nodes, transform, showMockup = true, showGuides = true } = opts;
  const world = new Container();
  const k = app.renderer.width / app.renderer.resolution / 420;
  world.scale.set(k);
  app.stage.removeChildren();
  app.stage.addChild(world);

  let photo: Container | null = null;
  let guides: Container | null = null;
  if (showMockup && stage.mockupUrl) {
    const photo = new Sprite({ texture: Texture.WHITE });
    photo.width = 420;
    photo.height = 500;
    world.addChild(photo);
    loadNodeImage(stage.mockupUrl)
      .then((img) => { photo!.texture = Texture.from(img); })
      .catch(() => {});
  } else {
    const fabric = new Graphics().rect(0, 0, 420, 500).fill(stage.garmentColor || '#ffffff');
    world.addChild(fabric);
    photo = fabric;
  }

  // The artwork layer is what /api/customize receives as print_file_data_url.
  const art = new Container();
  art.blendMode = 'multiply';
  const t = stage.trim;
  art.position.set(t.x + t.width / 2 + transform.offsetX, t.y + t.height / 2 + transform.offsetY);
  art.pivot.set(t.x + t.width / 2, t.y + t.height / 2);
  art.scale.set(transform.multiplier);
  for (const n of nodes) art.addChild(nodeToPixi(n));
  world.addChild(art);

  if (showGuides) {
    const g = new Graphics()
      .rect(t.x, t.y, t.width, t.height)
      .stroke({ width: 1, color: 0x7258e8, alpha: 0.9 });
    world.addChild(g);
    guides = g;
  }
  app.render();
  return { world, art, photo, guides };
}
