#!/usr/bin/env node
/**
 * One-command release for Mobdi: bump, build, tag and upload the installer to
 * GitHub — no CI round-trip and no manual steps.
 *
 *   npm run publish:update                 # patch bump (1.0.0 -> 1.0.1)
 *   npm run publish:update -- --minor      # 1.0.0 -> 1.1.0
 *   npm run publish:update -- --major      # 1.0.0 -> 2.0.0
 *   npm run publish:update -- --dry-run    # show the plan only
 *   npm run publish:update -- --notes "…"  # custom release notes
 *
 * The release body is what the in-app update dialog shows as "what's new".
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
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

// `gh release create` shells out to git, so both portable tools have to be on
// PATH for its child processes (the commands below use their absolute paths).
const toolDirs = [path.dirname(git), path.dirname(gh)].filter(Boolean);
process.env.PATH = `${toolDirs.join(path.delimiter)}${path.delimiter}${process.env.PATH ?? ''}`;

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const level = args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';

const run = (command, list, options = {}) => {
  console.log(`\n$ ${command} ${list.join(' ')}`);
  return execFileSync(command, list, { cwd: root, stdio: 'inherit', ...options });
};
// Windows exposes npm as a .cmd shim, which execFile cannot spawn directly.
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const runNpm = (list) => run(npmCommand, list, { shell: process.platform === 'win32' });
const capture = (command, list) =>
  execFileSync(command, list, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const [major, minor, patch] = String(pkg.version)
  .split('.')
  .map((part) => Number.parseInt(part, 10) || 0);
const next = level === 'major' ? `${major + 1}.0.0` : level === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;

// Only tracked modifications block a release. Untracked scratch files (a copied
// shortcut folder, screenshots, …) must not stop the publisher.
const status = capture(git, ['status', '--porcelain']);
const trackedChanges = status
  .split('\n')
  .map((line) => line.trimEnd())
  .filter(Boolean)
  .filter((line) => !line.startsWith('??'));
if (trackedChanges.length > 0) {
  console.error('✖ The working tree has uncommitted changes. Commit or discard them first:');
  for (const line of trackedChanges.slice(0, 20)) console.error(`  ${line}`);
  process.exit(1);
}
const untracked = status
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line.startsWith('??'));
if (untracked.length > 0) {
  console.warn('⚠ Untracked files are ignored (they are not part of the release):');
  for (const line of untracked.slice(0, 10)) console.warn(`  ${line}`);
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

// 1. Version bump.
runNpm(['version', level, '--no-git-tag-version']);

// 2. Build everything the installer needs (locally, using the shipped binaries).
runNpm(['run', 'build']);
runNpm(['run', 'build:host']);
if (!exists(path.join(root, 'build/bin/yt-dlp.exe'))) runNpm(['run', 'fetch:ytdlp']);
if (!exists(path.join(root, 'build/bin/aria2c.exe'))) runNpm(['run', 'fetch:aria2']);
run(process.execPath, [
  path.join(root, 'node_modules/electron-builder/out/cli/cli.js'),
  '--win',
  'nsis',
  '--publish',
  'never',
]);

const installer = path.join(root, 'release', `Mobdi-Setup-${next}.exe`);
if (!exists(installer)) {
  console.error(`✖ Installer not found: ${installer}`);
  process.exit(1);
}

// 3. Commit the version, push it, then publish the release (the tag is created
//    by GitHub at the pushed commit, so no CI workflow is required).
run(git, ['add', 'package.json', 'package-lock.json']);
run(git, ['commit', '-m', `Release v${next}`]);
run(git, ['push']);
try {
  run(git, ['tag', '-a', `v${next}`, '-m', `Mobdi ${next}`]);
} catch {
  /* a local tag already exists: the release below is what matters */
}
// Push the tag too: `gh release create` refuses a tag that only exists locally.
// The Release workflow is manual, so this does not trigger a second build.
run(git, ['push', 'origin', `v${next}`]);

const notesFile = path.join(os.tmpdir(), `mobdi-release-${next}.md`);
fs.writeFileSync(notesFile, `Mobdi ${next}\n\n${notes}\n`);
const releaseApi = `repos/medosheta1985/mobdi/releases/tags/v${next}`;
const assetName = path.basename(installer);

const readRelease = () => {
  try {
    return JSON.parse(capture(gh, ['api', releaseApi]));
  } catch {
    return null;
  }
};

let release = readRelease();
if (!release) {
  console.log('\nإنشاء إصدار GitHub...');
  run(gh, ['release', 'create', `v${next}`, '--title', `Mobdi ${next}`, '--notes-file', notesFile, '--latest']);
  release = readRelease();
}
if (!release) {
  console.error('✖ تعذّر إنشاء الإصدار على GitHub.');
  process.exit(1);
}

// A retried run may find the previous upload attached: replace it.
for (const asset of release.assets ?? []) {
  if (asset.name !== assetName) continue;
  try {
    capture(gh, ['api', '-X', 'DELETE', `repos/medosheta1985/mobdi/releases/assets/${asset.id}`]);
  } catch {
    /* it may already be gone */
  }
}

/** Uploads the installer with a live percentage (gh's own bar is not enough). */
function uploadWithProgress(releaseId) {
  const size = fs.statSync(installer).size;
  const token = capture(gh, ['auth', 'token']);
  console.log(`\nرفع المثبّت إلى GitHub  (${(size / 1048576).toFixed(1)} MB)...`);
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        hostname: 'uploads.github.com',
        path: `/repos/medosheta1985/mobdi/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'Mobdi-Publisher',
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/octet-stream',
          'Content-Length': size,
        },
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) resolve();
          else reject(new Error(`HTTP ${response.statusCode}: ${body.slice(0, 300)}`));
        });
      },
    );
    request.on('error', reject);
    let sent = 0;
    let lastPercent = -1;
    const stream = fs.createReadStream(installer);
    stream.on('data', (chunk) => {
      sent += chunk.length;
      const percent = Math.min(100, Math.floor((sent / size) * 100));
      if (percent >= lastPercent + 2 || percent === 100) {
        lastPercent = percent;
        console.log(
          `  الرفع: ${String(percent).padStart(3)}%   (${(sent / 1048576).toFixed(1)} / ${(size / 1048576).toFixed(1)} MB)`,
        );
      }
    });
    stream.on('error', reject);
    stream.pipe(request);
  });
}

try {
  await uploadWithProgress(release.id);
} catch (error) {
  console.error(
    `\nتعذّر الرفع المباشر (${error instanceof Error ? error.message : String(error)}). سأجرب رفع gh...`,
  );
  run(gh, ['release', 'upload', `v${next}`, installer, '--clobber']);
}

const live = readRelease();
const asset = live?.assets?.find((item) => item.name === assetName);
console.log(
  asset?.size
    ? `\n✔ اكتمل رفع الملف: ${assetName} (${(asset.size / 1048576).toFixed(1)} MB)`
    : `\n✔ اكتمل رفع الملف: ${assetName}`,
);
console.log(`✔ Release v${next} is live: https://github.com/medosheta1985/mobdi/releases/tag/v${next}`);
