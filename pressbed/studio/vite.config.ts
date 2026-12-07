import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
const nm = '/home/user/workspace/harness/node_modules';
export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    dedupe: ['react', 'react-dom', 'pixi.js'],
    alias: [
      { find: '@pressbed/canvas', replacement: resolve(__dirname, '../../pressbed/src/index.ts') },
      { find: /^pixi\.js$/, replacement: `${nm}/pixi.js/dist/pixi.mjs` },
    ],
  },
  server: { fs: { allow: ['/home/user/workspace'] } },
  build: { outDir: 'dist', assetsDir: 'assets' },
});
