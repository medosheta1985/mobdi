/**
 * Standalone Native Messaging host executable (Node SEA).
 *
 * Browsers cannot talk stdio to an Electron GUI process on Windows, so the host
 * is built as its own small Node executable. It only relays messages to the
 * running Mobdi instance over the authenticated loopback bridge.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runNativeHost } from '../electron/native-host';

function appCandidates(): string[] {
  const list: string[] = [];
  if (process.env.MOBDI_APP) list.push(process.env.MOBDI_APP);
  if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Mobdi', 'Mobdi.exe'));
  if (process.env.PROGRAMFILES) list.push(path.join(process.env.PROGRAMFILES, 'Mobdi', 'Mobdi.exe'));
  return list;
}

const bridgeInfoPath = path.join(process.env.APPDATA ?? os.homedir(), 'Mobdi', 'engine', 'bridge.json');
const exePath = appCandidates().find((candidate) => fs.existsSync(candidate)) ?? '';

void runNativeHost({ exePath, bridgeInfoPath, appPath: '' }).finally(() => process.exit(0));
