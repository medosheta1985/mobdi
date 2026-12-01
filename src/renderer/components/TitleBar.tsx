import { isDesktop, minimizeToTray, minimizeWindow } from '../api';
import { t } from '../i18n';
import { CloseIcon, DownloadIcon, MinimizeIcon } from './Icons';

export function TitleBar() {
  return (
    <header className="titlebar" onDoubleClick={() => undefined}>
      <div className="brand">
        <span className="brand-badge">
          <DownloadIcon size={13} />
        </span>
        <span className="brand-name">مبدع</span>
        <span className="brand-latin">Mobdi</span>
        <span className="brand-sep" />
        <span className="brand-tagline">{t('app.tagline')}</span>
      </div>
      <div className="win-controls">
        <button
          type="button"
          className="win-btn"
          title={t('common.minimize')}
          aria-label={t('common.minimize')}
          onClick={() => {
            if (isDesktop) minimizeWindow();
          }}
        >
          <MinimizeIcon size={13} />
        </button>
        <button
          type="button"
          className="win-btn win-close"
          title={t('common.hideToTray')}
          aria-label={t('common.hideToTray')}
          onClick={() => {
            if (isDesktop) minimizeToTray();
            else window.close();
          }}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    </header>
  );
}
