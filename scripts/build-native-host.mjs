import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { build } from 'esbuild';
import postject from 'postject';

const outDir = 'build';
fs.mkdirSync(outDir, { recursive: true });

const bundle = path.join(outDir, 'native-host.cjs');
await build({
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  entryPoints: ['src/host/runner.ts'],
  outfile: bundle,
  logLevel: 'error',
});

const configPath = path.join(outDir, 'sea-config.json');
const blobPath = path.join(outDir, 'native-host.blob');
fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      main: path.resolve(bundle),
      output: path.resolve(blobPath),
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ),
);

execFileSync(process.execPath, ['--experimental-sea-config', configPath], { stdio: 'inherit' });

const target = path.join(outDir, 'mobdi-host.exe');
fs.copyFileSync(process.execPath, target);
const blob = fs.readFileSync(blobPath);
await postject.inject(target, 'NODE_SEA_BLOB', blob, {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
});
console.log(`Native messaging host built: ${target} (${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} MB)`);
