import { useEffect, useState } from 'react';

import {
  extensionCopyPath,
  extensionInfo,
  extensionOpenFolder,
  extensionOpenPage,
  type ExtensionInfo,
} from '../api';
import { t } from '../i18n';

/**
 * The browser-extension wizard, embedded in Options → General. Browsers do not
 * let an application install an unpacked extension silently, so the wizard
 * prepares the folder, shows the exact folder path and opens the extensions
 * page where "Load unpacked" lives.
 */
export function ExtensionGuide() {
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    void extensionInfo().then((next) => {
      if (alive) setInfo(next);
    });
    return () => {
      alive = false;
    };
  }, []);

  const browsers = info?.browsers ?? [];

  return (
    <div className="ext-guide">
      <ol className="ext-steps">
        <li>{t('ext.step1')}</li>
        <li>{t('ext.step2')}</li>
        <li>{t('ext.step3')}</li>
      </ol>
      <div className="ext-path" dir="ltr">
        {info?.folder ?? t('ext.folderMissing')}
      </div>
      <div className="input-row">
        <button type="button" className="btn" onClick={() => void extensionOpenFolder()}>
          {t('ext.openFolder')}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void extensionCopyPath();
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }}
        >
          {copied ? t('ext.copied') : t('ext.copy')}
        </button>
      </div>
      <div className="ext-browsers">
        {browsers.length === 0 ? <span className="hint">{t('ext.noBrowser')}</span> : null}
        {browsers.map((browser) => (
          <button
            key={browser.id}
            type="button"
            className="btn"
            onClick={() => void extensionOpenPage(browser.id)}
          >
            {t('ext.openPage')} — {browser.name}
          </button>
        ))}
      </div>
      <div className="hint">{t('ext.after')}</div>
    </div>
  );
}
