import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  logLevel: 'info',
  sourcemap: false,
};

await build({
  ...common,
  entryPoints: ['src/electron/main.ts'],
  outfile: 'dist-electron/main.cjs',
});

await build({
  ...common,
  entryPoints: ['src/electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
});
