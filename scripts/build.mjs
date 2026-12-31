// 两个入口共用版本号。dist 可独立发布，根目录入口保留已安装扩展的 ID 和存储。
import { build } from 'vite';
import { readFile, writeFile, access, readdir, rename, copyFile } from 'node:fs/promises';

process.env.AISP_BUILD_ID = Date.now().toString(36);
await build({ configFile: 'vite.config.ts' });
await build({ configFile: 'vite.inject.config.ts' });
await build({ configFile: 'vite.inject.config.ts', mode: 'selection' });
await build({ configFile: 'vite.inject.config.ts', mode: 'early' });
await build({ configFile: 'vite.inject.config.ts', mode: 'media' });
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const licenses = [`@ffmpeg/core ${pkg.dependencies['@ffmpeg/core']} (GPL-2.0-or-later)\nFFmpeg and contributors · https://ffmpeg.org/\nWebAssembly core and build sources: https://github.com/ffmpegwasm/ffmpeg.wasm\n\n${await readFile('scripts/GPL-2.0.txt', 'utf8')}`];
for (const name of [...Object.keys(pkg.dependencies), '@jitl/quickjs-ffi-types', 'scheduler', '@mixmark-io/domino']) {
  const directory = `node_modules/${name}`;
  const file = (await readdir(directory)).find(s => /^license(?:\.md|\.txt)?$/i.test(s));
  if (file) licenses.push(`${name}\n\n${await readFile(`${directory}/${file}`, 'utf8')}`);
}
licenses.push(await readFile('node_modules/mermaid/THIRD_PARTY_NOTICES', 'utf8'));
licenses.push(await readFile('src/core/pdf/mathFonts.txt', 'utf8'));
const notice = `页舟 · Yezhou ${pkg.version}
Copyright (C) 2026 Yezhou contributors
SPDX-License-Identifier: ${pkg.license}

Yezhou is free software: you may redistribute it and/or modify it under the terms of the GNU General Public License, version 3 only, as published by the Free Software Foundation. It is distributed WITHOUT ANY WARRANTY, including the implied warranties of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See LICENSE for the full terms.

Third-party components retain their respective copyrights and licenses.`;
await copyFile('LICENSE', 'dist/LICENSE');
await writeFile('dist/THIRD-PARTY-NOTICES.txt', [notice, ...licenses].join('\n\n----------------\n\n'));
const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
// Edge 原路径升级时可能沿用同名后台脚本的缓存，即使 getManifest() 已是新版。
if (manifest.version !== pkg.version || manifest.background.service_worker !== 'background.js') throw new Error('请核对扩展版本与后台构建入口。');
manifest.background.service_worker = `background-${pkg.version}.js`;
await rename('dist/background.js', `dist/${manifest.background.service_worker}`);
await writeFile('dist/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
const paths = [manifest.background.service_worker, manifest.side_panel.default_path, 'reader.html', 'inject/extractor.js', 'inject/media.js',
  ...manifest.content_scripts.flatMap(script => script.js), ...Object.values(manifest.icons)];
await Promise.all(paths.map(path => access(`dist/${path}`)));
for (const script of manifest.content_scripts) script.js = script.js.map(path => `dist/${path}`);
for (const key in manifest.icons) manifest.icons[key] = `dist/${manifest.icons[key]}`;
manifest.background.service_worker = `dist/${manifest.background.service_worker}`;
manifest.side_panel.default_path = `dist/${manifest.side_panel.default_path}`;
await writeFile('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('构建完成。原安装可在 Edge 中重新加载；全新安装可选择 dist/。');
