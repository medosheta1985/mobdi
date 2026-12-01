import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DownloadEngine } from '../src/core/engine';
import { COMPLETE_DIALOG_ACTIONS, COMPLETE_DIALOG_LABELS, planCompletion } from '../src/core/lifecycle';
import { setLanguage, t } from '../src/renderer/i18n';
import { startBridge } from '../src/server/bridge';

describe('completion lifecycle', () => {
  it('closes the progress window and shows the dialog only for a clean completion', () => {
    expect(planCompletion({ status: 'completed' }, { showCompleteDialog: true })).toEqual({
      closeProgress: true,
      showComplete: true,
      playSound: true,
    });
    expect(planCompletion({ status: 'failed', error: 'HTTP 404' }, { showCompleteDialog: true })).toEqual({
      closeProgress: false,
      showComplete: false,
      playSound: false,
    });
    expect(planCompletion({ status: 'paused' }, { showCompleteDialog: true }).closeProgress).toBe(false);
  });

  it('keeps the progress window closing but hides the dialog when suppressed', () => {
    const plan = planCompletion({ status: 'completed' }, { showCompleteDialog: false });
    expect(plan.closeProgress).toBe(true);
    expect(plan.showComplete).toBe(false);
  });

  it('offers open, open with, open folder and close, translated in both languages', () => {
    expect([...COMPLETE_DIALOG_ACTIONS]).toEqual(['open', 'openWith', 'folder', 'close']);
    for (const language of ['en', 'ar'] as const) {
      setLanguage(language);
      for (const action of COMPLETE_DIALOG_ACTIONS) {
        const key = COMPLETE_DIALOG_LABELS[action];
        expect(t(key)).not.toBe(key);
      }
      for (const key of ['complete.title', 'complete.dontShow', 'complete.savedAs']) {
        expect(t(key)).not.toBe(key);
      }
      for (const key of ['duplicate.title', 'duplicate.message', 'duplicate.ok', 'duplicate.cancel', 'duplicate.remember']) {
        expect(t(key)).not.toBe(key);
      }
      for (const choice of ['rename', 'overwrite', 'open']) {
        expect(t(`duplicate.choice.${choice}`)).not.toBe(`duplicate.choice.${choice}`);
      }
    }
    setLanguage('en');
  });

  it('routes the completion dialog actions to the desktop host', async () => {
    const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mobdi-complete-'));
    const engine = new DownloadEngine({ stateDir: path.join(temp, 'state') });
    await engine.init();
    const calls: string[] = [];
    const bridge = await startBridge({
      engine,
      host: {
        openPath: async (target) => {
          calls.push(`open:${target}`);
          return '';
        },
        openWith: (target) => {
          calls.push(`openWith:${target}`);
        },
        showItemInFolder: (target) => {
          calls.push(`folder:${target}`);
        },
      },
    });
    try {
      const job = await engine.add({
        url: 'https://example.com/file.zip',
        dir: temp,
        filename: 'file.zip',
        startNow: false,
        defer: true,
      });
      for (const action of ['open', 'openWith', 'folder']) {
        const response = await fetch(`${bridge.origin}/api/downloads/${job.id}/${action}`, { method: 'POST', body: '{}' });
        expect(response.status).toBe(200);
      }
      expect(calls).toEqual([
        `open:${job.savePath}`,
        `openWith:${job.savePath}`,
        `folder:${job.savePath}`,
      ]);
    } finally {
      await bridge.close();
      await engine.dispose();
      await fsp.rm(temp, { recursive: true, force: true });
    }
  });
});
