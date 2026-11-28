import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'vite';

const [, , output, video] = process.argv;
if (!output || !video) throw new Error('Usage: node tools/preview/build.mjs OUTPUT VERIFIED_GUIDE_MP4');
const bytes = await readFile(video);
const expected = '61725c030928293f0952ec61d1baf9bb10530409baf909a27ace3b78fef953fd';
if (createHash('sha256').update(bytes).digest('hex') !== expected)
  throw new Error('The video must match the independently verified G08 99-second source segment.');

const carbon = 'tests/fixtures/miniature-preview/carbon.html';
const alloy = 'tests/fixtures/miniature-preview/alloy-candidate/index.html';
await mkdir(output); // A release always starts in a new directory.
await build({ build: { outDir: output, emptyOutDir: false, rollupOptions: { input: ['index.html', carbon, alloy] } } });
const alloyPage = await readFile(join(output, alloy), 'utf8');
await writeFile(join(output, 'alloy.html'), alloyPage.replace('</body>', '<script type="module" src="/alloy-selector.js"></script></body>'));
await copyFile(new URL('./index.html', import.meta.url), join(output, 'preview.html'));
await copyFile(new URL('./alloy-selector.js', import.meta.url), join(output, 'alloy-selector.js'));
await mkdir(join(output, 'watch'));
await writeFile(join(output, 'watch/guide-99.mp4'), bytes);
