import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { createHash } from 'node:crypto';

// The cascade layer order (src/styles/layers.css) is inlined first in every page's <head>, ahead of the
// appearance <link> and the bundles, so precedence never depends on which stylesheet arrives first.
const layerOrder = transformSync(readFileSync(resolve(import.meta.dirname, 'src/styles/layers.css'), 'utf8'), { loader: 'css', minify: true }).code.trim();

const appearances = Object.fromEntries(Object.entries({
  xueness: 'xueness-superposition.css', claudex: 'claudex-scheme.css',
}).map(([palette, file]) => {
  const source = transformSync(readFileSync(resolve(import.meta.dirname, 'src/styles', file), 'utf8'), { loader: 'css', minify: true }).code;
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 10);
  return [palette, { source, file, asset: `assets/appearance-${palette}-${hash}.css` }];
}));

// External classic pre-paint script: applies cached theme/palette/motion/language and appends the
// active appearance stylesheet via DOM APIs (no document.write, no inline <script>, CSP-compatible).
const APPEARANCE_LINK_BOOT = `(function(){var p=document.documentElement.dataset.xnPalette==='claudex'?'claudex':'xueness';var m=document.querySelector('meta[name="xn-appearance-'+p+'"]');if(m&&m.content&&!document.getElementById('xn-appearance')){var l=document.createElement('link');l.id='xn-appearance';l.rel='stylesheet';l.href=m.content;document.head.appendChild(l);}})();`;

function compileThemeBoot(): { source: string; asset: string } {
  const raw = readFileSync(resolve(import.meta.dirname, 'src/plugins/settings/themeBoot.ts'), 'utf8');
  const { code } = transformSync(raw, { loader: 'ts', format: 'iife', minify: true, target: 'es2020' });
  const source = `${code.trim()}\n${APPEARANCE_LINK_BOOT}\n`;
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 10);
  return { source, asset: `assets/theme-boot-${hash}.js` };
}

const themeBootAsset = compileThemeBoot();

// Marketplace plugins are not part of this build: their interfaces are built in the xueness-marketplace
// repository and load at runtime from the downloaded package (src/plugins/extensions/optionalFrontend.ts).

export default defineConfig({
  plugins: [react(), {
    name: 'xueness-prepaint-theme',
    configureServer(server) {
      server.middlewares.use('/assets/theme-boot.js', (_req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(compileThemeBoot().source);
      });
    },
    generateBundle() {
      for (const appearance of Object.values(appearances)) {
        this.emitFile({ type: 'asset', fileName: appearance.asset, source: appearance.source });
      }
      this.emitFile({ type: 'asset', fileName: themeBootAsset.asset, source: themeBootAsset.source });
    },
    transformIndexHtml(html, context) {
      const layers = { tag: 'style', children: layerOrder, injectTo: 'head-prepend' as const };
      if (/(?:tray|talk)\.html$/.test(context.filename)) return [layers];
      const hrefs = Object.fromEntries(Object.entries(appearances).map(([palette, appearance]) =>
        [palette, context.server ? `/src/styles/${appearance.file}` : `/${appearance.asset}`]));
      const bootSrc = context.server ? '/assets/theme-boot.js' : `/${themeBootAsset.asset}`;
      return [
        layers,
        ...Object.entries(hrefs).map(([palette, href]) => ({ tag: 'meta', attrs: { name: `xn-appearance-${palette}`, content: href }, injectTo: 'head' as const })),
        { tag: 'script', attrs: { src: bootSrc }, injectTo: 'head' },
      ];
    },
  }],
  build: { rollupOptions: {
    input: { workbench: resolve(import.meta.dirname, 'index.html'), tray: resolve(import.meta.dirname, 'tray.html'), talk: resolve(import.meta.dirname, 'talk.html'), mobile: resolve(import.meta.dirname, 'mobile.html') },
    output: { onlyExplicitManualChunks: true, manualChunks(id) {
      // Give the shared React runtime a stable cache identity across plugin chunks.
      if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-vendor';
      if (/node_modules\/(micromark|mdast|unist|unified|vfile|hast|property-information|remark|react-markdown)/.test(id)) return 'markdown-vendor';
      if (/node_modules\/(@radix-ui|@floating-ui)/.test(id)) return 'radix-vendor';
    } },
  } },
  // Keep ES workers enabled for the dynamically loaded Office/PPTX renderer.
  worker: {
    format: "es",
    rollupOptions: {
      treeshake: false,
    },
  },
  server: {
    port: 5174,
    // 本地开发时把 /api 转发到真正的后端（compose 容器 8137）。
    // 没有它时 vite 会用 index.html 兜底，`response.json()` 抛 SyntaxError，
    // 前端一律降级成空结果——那样就复现不出“后端有数据”时的真实启动路径。
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8137",
        changeOrigin: false,
      },
    },
  },
});
