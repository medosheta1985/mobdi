import { t } from '../i18n';
import { CloseIcon, DownloadIcon, GearIcon, CheckIcon } from '../components/Icons';

export type InfoKind = 'help' | 'about' | 'registration';

interface InfoDialogProps {
  kind: InfoKind;
  version: string;
  bridge: string;
  onClose: () => void;
}

export function InfoDialog({ kind, version, bridge, onClose }: InfoDialogProps) {
  const title = t(`info.${kind === 'help' ? 'helpTitle' : kind === 'about' ? 'aboutTitle' : 'registrationTitle'}`);
  const icon = kind === 'about' ? <DownloadIcon size={15} /> : kind === 'help' ? <GearIcon size={15} /> : <CheckIcon size={15} />;

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="popup" role="dialog" aria-modal="true" aria-label={title} style={{ width: 'min(560px, 100%)' }}>
        <div className="popup-head">
          <span className="head-ico">{icon}</span>
          <span className="popup-title">{title}</span>
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>

        <div className="popup-body">
          {kind === 'help' ? (
            <div className="stack info-body">
              <p>{t('info.helpBody')}</p>
              <p className="note">{t('info.helpShortcuts')}</p>
            </div>
          ) : null}

          {kind === 'about' ? (
            <div className="stack info-body">
              <p>{t('info.aboutBody')}</p>
              <div className="info-grid">
                <span>{t('info.version')}</span>
                <b>{version}</b>
                <span>{t('info.engine')}</span>
                <b>TypeScript · 1–32 HTTP ranges</b>
                <span>{t('info.bridge')}</span>
                <b>{bridge}</b>
              </div>
            </div>
          ) : null}

          {kind === 'registration' ? (
            <div className="stack info-body">
              <p>{t('info.registrationBody')}</p>
            </div>
          ) : null}
        </div>

        <div className="popup-foot">
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
