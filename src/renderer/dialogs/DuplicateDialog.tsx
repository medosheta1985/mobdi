import { useState } from 'react';

import type { DuplicateChoice } from '../../core/duplicates';
import type { DuplicateCheck } from '../api';
import { t } from '../i18n';
import { CloseIcon, LinkIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';

interface DuplicateDialogProps {
  conflict: DuplicateCheck;
  /** Remembered answer from Options -> Downloads, used as the preselection. */
  remembered?: DuplicateChoice | 'ask';
  /** The chosen answer is being carried out; the buttons wait for it. */
  busy?: boolean;
  /** Why the answer could not be carried out, shown inside the prompt. */
  error?: string | null;
  onResolve: (choice: DuplicateChoice, remember: boolean) => void;
  onCancel: () => void;
}

const CHOICES: DuplicateChoice[] = ['rename', 'overwrite', 'open'];

/**
 * "ملف مكرر" — shown when a link or its target file/path already exists.
 * The chosen rule can be remembered in Options -> Downloads (or the dialog
 * can be turned off there), in which case it runs without asking.
 *
 * It renders as the panel itself (no second overlay): the window shows exactly
 * one dialog, so every click lands on the prompt the user is looking at.
 */
export function DuplicateDialog({
  conflict,
  remembered = 'ask',
  busy = false,
  error = null,
  onResolve,
  onCancel,
}: DuplicateDialogProps) {
  const [choice, setChoice] = useState<DuplicateChoice>(remembered === 'ask' ? 'rename' : remembered);
  const [remember, setRemember] = useState(false);

  return (
    <div className="popup dialog-fileinfo dialog-duplicate" role="dialog" aria-modal="true" aria-label={t('duplicate.title')}>
      <div className="popup-head">
        <span className="head-ico">
          <BrandIcon />
        </span>
        <span className="popup-title">
          {t('duplicate.title')}
          <span className="dup-help" title={t('duplicate.help')} aria-label={t('duplicate.help')}>
            ?
          </span>
        </span>
        <button type="button" className="x-btn" onClick={onCancel} disabled={busy} aria-label={t('common.cancel')}>
          <CloseIcon size={12} />
        </button>
      </div>

      <div className="popup-body">
        <div className="url-pill" title={conflict.url}>
          <LinkIcon size={12} />
          <span>{conflict.url}</span>
        </div>

        <div className="note">{t('duplicate.message')}</div>

        <div className="dup-file-line">
          <span className="dup-name" title={conflict.filename}>
            {conflict.filename}
          </span>
          <span className="dup-dir" title={conflict.savePath}>
            {conflict.dir}
          </span>
        </div>

        <div className="dup-choices" role="radiogroup" aria-label={t('duplicate.title')}>
          {CHOICES.map((item) => (
            <label key={item} className={`dup-choice${choice === item ? ' selected' : ''}`}>
              <input
                type="radio"
                name="dup-choice"
                value={item}
                checked={choice === item}
                disabled={busy}
                onChange={() => setChoice(item)}
              />
              <span>{t(`duplicate.choice.${item}`)}</span>
            </label>
          ))}
        </div>

        <div className="dup-remember">
          <label className="check">
            <input
              type="checkbox"
              checked={remember}
              disabled={busy}
              onChange={(event) => setRemember(event.target.checked)}
            />
            {t('duplicate.remember')}
          </label>
          <span className="hint">{t('duplicate.rememberHint')}</span>
        </div>

        {busy ? <div className="note">{t('duplicate.working')}</div> : null}
        {error ? (
          <div className="error-line" style={{ paddingInlineStart: 0 }}>
            {error}
          </div>
        ) : null}
      </div>

      <div className="popup-foot">
        <button type="button" className="btn primary" disabled={busy} onClick={() => onResolve(choice, remember)}>
          {t('duplicate.ok')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          {t('duplicate.cancel')}
        </button>
      </div>
    </div>
  );
}
