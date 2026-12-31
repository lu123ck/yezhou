import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'));

// 事件入口、划词和按需注入的正文提取器分别构建成独立经典脚本。
export default defineConfig(({ mode }) => {
  const entry = mode === 'selection' || mode === 'early' || mode === 'media' ? mode : 'extractor';
  return {
    publicDir: false,
    resolve: { alias: { '@': resolve(__dirname, 'src') } },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __BUILD_ID__: JSON.stringify(process.env.AISP_BUILD_ID || `dev-${pkg.version}`),
    },
    build: {
      outDir: resolve(__dirname, 'dist/inject'),
      emptyOutDir: false,
      target: 'chrome120',
      minify: true,
      lib: {
        entry: resolve(__dirname, `src/inject/${entry}.ts`),
        formats: ['iife'],
        name: `__AISP_${entry.toUpperCase()}_BUNDLE__`,
        fileName: () => `${entry}.js`,
      },
    },
  };
});
