import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { animate } from 'animejs';

/**
 * Spin3D — a real Three.js body for drinkware.
 *
 * The mug is a lathed cylinder carrying the live Pixi render as a texture, so
 * turning it shows the same artwork that exports to the print file. No GLB is
 * needed because a mug is a solid of revolution; garments stay photographic
 * because those are the surfaces the supplier actually prints on.
 */
export default function Spin3D({ src, height = 300 }: { src: string | null; height?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const spin = useRef(0);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const el = host.current;
    if (!el || !src) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(el.clientWidth, height);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, el.clientWidth / height, 0.1, 100);
    camera.position.set(0, 0.2, 4.7);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(2.4, 3, 2.2);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xdfe3ff, 0.7);
    rim.position.set(-2.5, 0.8, -1.6);
    scene.add(rim);

    /**
     * The print file is transparent artwork on the supplier grid. Mapping it
     * straight onto the cylinder painted the transparent pixels black and
     * repeated the art all the way round. So the art is composited once onto a
     * body-coloured, 2:1 equirectangular sheet — centred on the front, at the
     * same proportion the print area occupies — and that sheet becomes the map.
     */
    const texture = new THREE.Texture();
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const W = 1600, H = 800;
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#f7f7f9';
      ctx.fillRect(0, 0, W, H);
      // Cylinder UV wraps u=0 at the camera-facing seam, so the print is drawn
      // centred on that seam (twice, so it reads continuously) rather than at
      // u=0.5, which sits on the back of the body.
      const artW = W * 0.42;
      const artH = artW * (img.height / img.width);
      ctx.drawImage(img, -artW / 2, (H - artH) / 2, artW, artH);
      ctx.drawImage(img, W - artW / 2, (H - artH) / 2, artW, artH);
      texture.image = cv;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      texture.needsUpdate = true;
      setEmpty(false);
    };
    img.src = src;

    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 1.9, 96, 1, true),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.34, metalness: 0.04 }),
    );
    scene.add(body);

    const inner = new THREE.Mesh(
      new THREE.CylinderGeometry(0.94, 0.94, 1.86, 64, 1, true),
      new THREE.MeshStandardMaterial({ color: 0xf3f3f5, side: THREE.BackSide, roughness: 0.6 }),
    );
    scene.add(inner);

    const lip = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.045, 16, 96),
      new THREE.MeshStandardMaterial({ color: 0xf7f7f9, roughness: 0.35 }),
    );
    lip.rotation.x = Math.PI / 2;
    lip.position.y = 0.95;
    scene.add(lip);

    const handle = new THREE.Mesh(
      new THREE.TorusGeometry(0.62, 0.1, 20, 64, Math.PI * 1.25),
      new THREE.MeshStandardMaterial({ color: 0xf7f7f9, roughness: 0.34 }),
    );
    handle.position.set(1.02, 0, 0);
    handle.rotation.z = Math.PI / 2;
    scene.add(handle);

    // Camera settles in on open, the same easing language the rest of the app uses.
    animate(camera.position, { z: 4.35, y: 0.1, duration: 1100, ease: 'out(3)' });
    animate(body.rotation, { y: 0.12, duration: 1200, ease: 'out(3)' });

    let dragging = false;
    let lastX = 0;
    const down = (e: PointerEvent) => { dragging = true; lastX = e.clientX; el.setPointerCapture(e.pointerId); };
    const up = () => { dragging = false; };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      spin.current += (e.clientX - lastX) * 0.012;
      lastX = e.clientX;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointermove', move);

    let raf = 0;
    const loop = () => {
      body.rotation.y = 0.12 + spin.current;
      inner.rotation.y = -0.02 + spin.current;
      handle.rotation.y = spin.current;
      handle.visible = true;
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    const onResize = () => {
      const w = el.clientWidth;
      renderer.setSize(w, height);
      camera.aspect = w / height;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(el);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointermove', move);
      renderer.dispose();
      texture.dispose();
      el.innerHTML = '';
    };
  }, [src, height]);

  return (
    <div className="spin3d" ref={host} style={{ height }} data-empty={empty}>
      {!src && <div className="hint">Add artwork, then turn it.</div>}
    </div>
  );
}
