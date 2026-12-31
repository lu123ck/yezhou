import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, 'src');
const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'));

/** PDF.js 字符映射、标准字体、图像解码器和色彩配置均从扩展本地加载。 */
function copyPdfCmaps(): Plugin {
  return {
    name: 'copy-pdf-cmaps',
    apply: 'build',
    writeBundle(options) {
      for (const folder of ['cmaps','standard_fonts','wasm','iccs']) {
        const from = resolve(__dirname, 'node_modules/pdfjs-dist', folder);
        if (existsSync(from)) cpSync(from, resolve(options.dir!, 'pdfjs', folder), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: resolve(__dirname, 'public'),
  plugins: [react(), copyPdfCmaps(), {
    // 扩展仅面向 Chromium 120+，不重复打包同一套字体的 ttf、woff 后备格式。
    name: 'katex-woff2', enforce: 'pre',
    transform(css, id) {
      if (/\/katex\/dist\/katex(?:\.min)?\.css$/.test(id)) return css.replace(/,\s*url\([^)]+\.(?:woff|ttf)\)\s*format\([^)]+\)/g, '');
    },
  }],
  resolve: { alias: { '@': root } },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_ID__: JSON.stringify(process.env.AISP_BUILD_ID || `dev-${pkg.version}`),
  },
  server: { port: 5173, strictPort: true },
  worker: { format: 'es', rollupOptions: { output: {
    // 图表 Worker 按需启动，不把数百个解析器碎片散落在扩展安装目录。
    manualChunks(id) { if (/node_modules\/(?:mermaid|@mermaid-js)\//.test(id)) return 'mermaid'; },
  } } },
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'chrome120',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: {
        sidepanel: resolve(root, 'sidepanel.html'),
        reader: resolve(root, 'reader.html'),
        background: resolve(root, 'background/index.ts'),
      },
      output: {
        // 先用固定入口构建，发布脚本再同步两份清单和后台文件的版本号。
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
