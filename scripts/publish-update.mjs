#!/usr/bin/env node
/**
 * One-command release for Mobdi.
 *
 * Bumps the version, commits it, pushes an annotated tag and lets the GitHub
 * "Release" workflow build the NSIS installer and attach it to the release.
 * The in-app updater reads that same release, so a published version reaches
 * every installation on its next launch.
 *
 *   npm run publish:update                 # patch bump (1.0.0 -> 1.0.1)
 *   npm run publish:update -- --minor      # 1.0.0 -> 1.1.0
 *   npm run publish:update -- --major      # 1.0.0 -> 2.0.0
 *   npm run publish:update -- --dry-run    # show the plan only
 *   npm run publish:update -- --notes "…"  # custom release notes
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const exists = (candidate) => {
  try {
    fs.accessSync(candidate);
    return true;
  } catch {
    return false;
  }
};

const git =
  process.env.GIT_BIN && exists(process.env.GIT_BIN)
    ? process.env.GIT_BIN
    : exists('D:/tools/git-portable/cmd/git.exe')
      ? 'D:/tools/git-portable/cmd/git.exe'
      : 'git';
const gh =
  process.env.GH_BIN && exists(process.env.GH_BIN)
    ? process.env.GH_BIN
    : exists('D:/tools/gh/bin/gh.exe')
      ? 'D:/tools/gh/bin/gh.exe'
      : 'gh';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const level = args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';

const run = (command, list) => {
  console.log(`\n$ ${command} ${list.join(' ')}`);
  return execFileSync(command, list, { cwd: root, stdio: 'inherit' });
};
// Windows exposes npm as a .cmd shim, which execFile cannot spawn directly.
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const runNpm = (list) => {
  console.log(`\n$ ${npm} ${list.join(' ')}`);
  return execFileSync(npm, list, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
};
const capture = (command, list) =>
  execFileSync(command, list, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const [major, minor, patch] = String(pkg.version)
  .split('.')
  .map((part) => Number.parseInt(part, 10) || 0);
const next = level === 'major' ? `${major + 1}.0.0` : level === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;

const status = capture(git, ['status', '--porcelain']);
if (status) {
  console.error('✖ The working tree is not clean. Commit or discard your changes first.');
  process.exit(1);
}

let previousTag = '';
try {
  previousTag = capture(git, ['describe', '--tags', '--abbrev=0']);
} catch {
  /* no tag yet: use the whole history */
}
const noteIndex = args.indexOf('--notes');
let notes = noteIndex >= 0 ? String(args[noteIndex + 1] ?? '') : '';
if (!notes) {
  try {
    notes = capture(git, ['log', `${previousTag || 'HEAD'}..HEAD`, '--pretty=format:- %s']);
  } catch {
    notes = '';
  }
}
if (!notes) notes = '- Maintenance release.';

console.log(`Mobdi ${pkg.version} → ${next} (${level})`);
console.log('Release notes:\n' + notes);
if (dry) {
  console.log('\n(dry run: nothing was changed)');
  process.exit(0);
}

runNpm(['version', level, '--no-git-tag-version']);
run(git, ['add', 'package.json', 'package-lock.json']);
run(git, ['commit', '-m', `Release v${next}`]);
run(git, ['tag', '-a', `v${next}`, '-m', `Mobdi ${next}`]);
run(git, ['push']);
run(git, ['push', 'origin', `v${next}`]);

console.log(`\nTag v${next} pushed. The Release workflow is building the installer…`);
const deadline = Date.now() + 25 * 60 * 1000;
for (;;) {
  try {
    const data = JSON.parse(capture(gh, ['release', 'view', `v${next}`, '--json', 'url,assets']));
    if (Array.isArray(data.assets) && data.assets.some((asset) => String(asset.name).endsWith('.exe'))) {
      console.log(`\n✔ Release is live: ${data.url}`);
      process.exit(0);
    }
  } catch {
    /* the release does not exist yet */
  }
  if (Date.now() > deadline) {
    console.error('\n✖ Timed out waiting for the release asset. Check the Actions tab.');
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 15000));
}
