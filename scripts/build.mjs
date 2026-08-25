import { build } from 'esbuild';
import { mkdir, copyFile, readdir } from 'node:fs/promises';

await mkdir('dist/web', { recursive: true });
await build({
  entryPoints: ['src/web/app.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  outfile: 'dist/web/app.js',
});
await copyFile('src/web/index.html', 'dist/web/index.html');
await copyFile('src/web/styles.css', 'dist/web/styles.css');
await mkdir('dist/web/fonts', { recursive: true });
for (const f of await readdir('src/web/fonts')) await copyFile(`src/web/fonts/${f}`, `dist/web/fonts/${f}`);
console.log('built dist/web');
