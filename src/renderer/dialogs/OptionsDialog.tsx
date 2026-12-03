import { useState } from 'react';

import { CATEGORY_FOLDERS } from '../../core/options';
import { api } from '../api';
import type { Options, Settings } from '../api';
import { t } from '../i18n';
import { CloseIcon, FolderIcon } from '../components/Icons';
import { BrandIcon } from '../components/BrandIcon';
import { ExtensionGuide } from './ExtensionGuide';

interface OptionsDialogProps {
  options: Options;
  settings: Settings;
  onClose: () => void;
  onSaved: () => void;
  onDesktopOnly: () => void;
  /** True inside its own OS window (no modal overlay). */
  standalone?: boolean;
}

type TabId = 'general' | 'types' | 'saveTo' | 'downloads' | 'connection' | 'proxy' | 'logins' | 'dialup' | 'sounds';

const TABS: TabId[] = ['general', 'types', 'saveTo', 'downloads', 'connection', 'proxy', 'logins', 'dialup', 'sounds'];

const CATEGORY_IDS = ['compressed', 'documents', 'music', 'programs', 'video', 'general', 'other'];
const BROWSERS = ['chrome', 'edge', 'firefox', 'opera', 'brave', 'vivaldi'];

const KEYS = ['none', 'alt', 'ctrl', 'shift'] as const;
const PRESETS = ['dialup', 'dsl', 'cable', 'fiber', 'custom'] as const;
const PROXY_KINDS = ['http', 'https', 'ftp', 'socks4', 'socks5'] as const;

const LINES = (value: string) => value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean);

function FilePicker({ value, onChange, onBrowse }: { value: string; onChange: (value: string) => void; onBrowse: () => void }) {
  return (
    <div className="input-row">
      <input className="input" value={value} style={{ direction: 'ltr' }} onChange={(event) => onChange(event.target.value)} />
      <button type="button" className="btn icon" onClick={onBrowse} aria-label={t('common.browse')}>
        <FolderIcon size={14} />
      </button>
    </div>
  );
}

export function OptionsDialog({ options, settings, onClose, onSaved, onDesktopOnly, standalone = false }: OptionsDialogProps) {
  const [tab, setTab] = useState<TabId>('general');
  const [draft, setDraft] = useState<Options>(() => structuredClone(options));
  const [glass, setGlass] = useState(settings.glass);
  const [theme, setTheme] = useState<Settings['theme']>(settings.theme);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** The browser-extension wizard is collapsed until asked for. */
  const [extOpen, setExtOpen] = useState(false);

  const patch = <K extends keyof Options>(section: K, values: Partial<Options[K]> | ((current: Options[K]) => Options[K])) => {
    setDraft((current) => ({
      ...current,
      [section]:
        typeof values === 'function'
          ? (values as (input: Options[K]) => Options[K])(current[section])
          : { ...current[section], ...values },
    }));
  };

  const pickDir = async (apply: (path: string) => void, initial: string) => {
    const result = await api.pick('dir', initial).catch(() => null);
    if (!result || result.unsupported || !result.path) {
      onDesktopOnly();
      return;
    }
    apply(result.path);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.updateOptions(draft);
      await api.updateSettings({
        maxConnections: draft.connection.maxConnections,
        showCompleteDialog: draft.downloads.showCompleteDialog,
        glass,
        theme,
      });
      onSaved();
      onClose();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : String(issue));
    } finally {
      setBusy(false);
    }
  };

  const panel = (
    <div className={`popup opt-window${standalone ? ' standalone' : ''}`} role="dialog" aria-modal={standalone ? undefined : true} aria-label={t('options.title')}>
      <div className="popup-head">
        <span className="head-ico">
          <BrandIcon />
        </span>
        <span className="popup-title">{t('options.title')}</span>
        <div className="pw-controls">
          <button type="button" className="x-btn" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={12} />
          </button>
        </div>
      </div>

      <div className="opt-layout">
        <div className="opt-tabs" role="tablist">
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`opt-tab${tab === id ? ' active' : ''}`}
              onClick={() => setTab(id)}
            >
              {t(`opt.tabs.${id}`)}
            </button>
          ))}
        </div>

        <div className="opt-body">
          {tab === 'general' ? (
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={draft.general.launchOnStartup} onChange={(e) => patch('general', { launchOnStartup: e.target.checked })} />
                {t('opt.launch')}
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.general.startMinimized} onChange={(e) => patch('general', { startMinimized: e.target.checked })} />
                {t('opt.startMinimized')}
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.general.browserIntegration}
                  onChange={(e) => patch('general', { browserIntegration: e.target.checked })}
                />
                {t('opt.browserIntegration')}
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.general.monitorClipboard} onChange={(e) => patch('general', { monitorClipboard: e.target.checked })} />
                {t('opt.clipboard')}
              </label>

              <div className="field">
                <label>{t('opt.theme')}</label>
                <div className="opt-chips">
                  {(['dark', 'light'] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`day-chip${theme === id ? ' active' : ''}`}
                      aria-pressed={theme === id}
                      onClick={() => setTheme(id)}
                    >
                      {t(`opt.theme.${id}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label htmlFor="opt-glass">
                  {t('opt.glass')} — {glass}%
                </label>
                <input
                  id="opt-glass"
                  className="glass-range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={glass}
                  onChange={(event) => setGlass(Number(event.target.value))}
                />
                <span className="hint">{t('opt.glassHint')}</span>
              </div>

              <div className="field">
                <label>{t('opt.browsers')}</label>
                <div className="opt-chips">
                  {BROWSERS.map((browser) => {
                    const active = draft.general.browsers.includes(browser);
                    return (
                      <button
                        key={browser}
                        type="button"
                        className={`day-chip${active ? ' active' : ''}`}
                        aria-pressed={active}
                        onClick={() =>
                          patch('general', {
                            browsers: active ? draft.general.browsers.filter((item) => item !== browser) : [...draft.general.browsers, browser],
                          })
                        }
                      >
                        {browser}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="field">
                <label>{t('opt.extensionToken')}</label>
                <div className="input-row">
                  <input
                    className="input"
                    readOnly
                    value={draft.general.extensionToken}
                    style={{ direction: 'ltr' }}
                    onFocus={(event) => event.target.select()}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void navigator.clipboard?.writeText(draft.general.extensionToken);
                    }}
                  >
                    {t('opt.copy')}
                  </button>
                </div>
                <span className="hint">{t('opt.extensionTokenHint')}</span>
              </div>

              <div className="field">
                <label>{t('opt.browserExtension')}</label>
                <button type="button" className="btn" onClick={() => setExtOpen((value) => !value)}>
                  {extOpen ? t('ext.hide') : t('ext.install')}
                </button>
                <span className="hint">{t('ext.shortHint')}</span>
              </div>
              {extOpen ? <ExtensionGuide /> : null}

              <div className="field">
                <label htmlFor="opt-update-url">{t('opt.updateUrl')}</label>
                <div className="input-row">
                  <input
                    id="opt-update-url"
                    className="input"
                    value={draft.general.updateUrl}
                    placeholder="https://api.github.com/repos/…/releases/latest"
                    style={{ direction: 'ltr' }}
                    spellCheck={false}
                    onChange={(event) => patch('general', { updateUrl: event.target.value })}
                  />
                  <button type="button" className="btn" onClick={() => void window.mobdi?.checkUpdates?.()}>
                    {t('opt.checkNow')}
                  </button>
                </div>
                <span className="hint">{t('opt.updateUrlHint')}</span>
              </div>

              <div className="opt-grid2">
                <label className="field">
                  <span>{t('opt.suppressKey')}</span>
                  <select className="input" value={draft.general.suppressKey} onChange={(e) => patch('general', { suppressKey: e.target.value as Options['general']['suppressKey'] })}>
                    {KEYS.map((key) => (
                      <option key={key} value={key}>
                        {t(`opt.key.${key}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>{t('opt.forceKey')}</span>
                  <select className="input" value={draft.general.forceKey} onChange={(e) => patch('general', { forceKey: e.target.value as Options['general']['forceKey'] })}>
                    {KEYS.map((key) => (
                      <option key={key} value={key}>
                        {t(`opt.key.${key}`)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          ) : null}

          {tab === 'types' ? (
            <div className="stack">
              <label className="field">
                <span>{t('opt.extensions')}</span>
                <textarea
                  className="input opt-textarea"
                  value={draft.fileTypes.extensions.join(', ')}
                  onChange={(e) => patch('fileTypes', { extensions: LINES(e.target.value).map((item) => item.replace(/^\./, '').toUpperCase()) })}
                />
                <span className="hint">{t('opt.extensionsHint')}</span>
              </label>
              <label className="field">
                <span>{t('opt.excluded')}</span>
                <textarea
                  className="input opt-textarea"
                  value={draft.fileTypes.excludedUrls.join('\n')}
                  onChange={(e) => patch('fileTypes', { excludedUrls: LINES(e.target.value) })}
                />
                <span className="hint">{t('opt.excludedHint')}</span>
              </label>
            </div>
          ) : null}

          {tab === 'saveTo' ? (
            <div className="stack">
              <div className="opt-section-title">{t('opt.categoryDirs')}</div>
              <div className="hint">{t('opt.categoryDirsHint')}</div>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void pickDir((base) => {
                    const categoryDirs = { ...draft.saveTo.categoryDirs };
                    const clean = base.replace(/[\\/]+$/, '');
                    for (const id of CATEGORY_IDS) {
                      const folder = id === 'general' ? '' : CATEGORY_FOLDERS[id] ?? id;
                      categoryDirs[id] = folder ? `${clean}\\${folder}` : clean;
                    }
                    patch('saveTo', { categoryDirs });
                  }, draft.saveTo.categoryDirs.general ?? settings.lastDir)
                }
              >
                {t('opt.changeAllDirs')}
              </button>
              {CATEGORY_IDS.map((id) => (
                <div className="field" key={id}>
                  <label>{t(`category.${id}`)}</label>
                  <FilePicker
                    value={draft.saveTo.categoryDirs[id] ?? ''}
                    onChange={(value) => patch('saveTo', { categoryDirs: { ...draft.saveTo.categoryDirs, [id]: value } })}
                    onBrowse={() =>
                      void pickDir(
                        (path) => patch('saveTo', { categoryDirs: { ...draft.saveTo.categoryDirs, [id]: path } }),
                        draft.saveTo.categoryDirs[id] ?? draft.saveTo.categoryDirs.general ?? settings.lastDir,
                      )
                    }
                  />
                </div>
              ))}

              <div className="opt-section-title">{t('opt.customCategories')}</div>
              {draft.saveTo.categories.length === 0 ? <div className="hint">{t('opt.emptyList')}</div> : null}
              {draft.saveTo.categories.map((category, index) => (
                <div className="opt-category" key={`${category.name}-${index}`}>
                  <input
                    className="input"
                    value={category.name}
                    placeholder={t('opt.categoryName')}
                    onChange={(e) =>
                      patch('saveTo', {
                        categories: draft.saveTo.categories.map((item, i) => (i === index ? { ...item, name: e.target.value } : item)),
                      })
                    }
                  />
                  <input
                    className="input"
                    value={category.extensions.join(', ')}
                    placeholder={t('opt.categoryExts')}
                    onChange={(e) =>
                      patch('saveTo', {
                        categories: draft.saveTo.categories.map((item, i) =>
                          i === index
                            ? {
                                ...item,
                                extensions: LINES(e.target.value).map((ext) => ext.replace(/^\./, '').toUpperCase()),
                              }
                            : item,
                        ),
                      })
                    }
                  />
                  <input
                    className="input"
                    value={category.dir}
                    placeholder={t('opt.categoryDir')}
                    style={{ direction: 'ltr' }}
                    onChange={(e) =>
                      patch('saveTo', {
                        categories: draft.saveTo.categories.map((item, i) => (i === index ? { ...item, dir: e.target.value } : item)),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="x-btn"
                    aria-label={t('common.remove')}
                    onClick={() => patch('saveTo', { categories: draft.saveTo.categories.filter((_, i) => i !== index) })}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn"
                onClick={() =>
                  patch('saveTo', {
                    categories: [...draft.saveTo.categories, { name: '', extensions: [], dir: '' }],
                  })
                }
              >
                {t('opt.addCategory')}
              </button>

              <div className="field">
                <label>{t('opt.tempDir')}</label>
                <FilePicker
                  value={draft.saveTo.tempDir}
                  onChange={(value) => patch('saveTo', { tempDir: value })}
                  onBrowse={() => void pickDir((path) => patch('saveTo', { tempDir: path }), draft.saveTo.tempDir)}
                />
              </div>
            </div>
          ) : null}

          {tab === 'downloads' ? (
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={draft.downloads.showStartDialog} onChange={(e) => patch('downloads', { showStartDialog: e.target.checked })} />
                {t('opt.showStart')}
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.downloads.showCompleteDialog} onChange={(e) => patch('downloads', { showCompleteDialog: e.target.checked })} />
                {t('opt.showComplete')}
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.downloads.backgroundStart} onChange={(e) => patch('downloads', { backgroundStart: e.target.checked })} />
                {t('opt.backgroundStart')}
              </label>

              <div className="field">
                <label>{t('opt.duplicate')}</label>
                <select className="input" value={draft.downloads.duplicate} onChange={(e) =>
                    patch('downloads', {
                      duplicate: e.target.value as Options['downloads']['duplicate'],
                      duplicateSet: true,
                    })
                  }>
                  <option value="prompt">{t('opt.dup.prompt')}</option>
                  <option value="rename">{t('opt.dup.rename')}</option>
                  <option value="overwrite">{t('opt.dup.overwrite')}</option>
                  <option value="open">{t('opt.dup.open')}</option>
                </select>
              </div>

              <div className="field">
                <label>{t('opt.streamFormat')}</label>
                <select
                  className="input"
                  value={draft.downloads.streamFormat}
                  onChange={(e) => patch('downloads', { streamFormat: e.target.value as Options['downloads']['streamFormat'] })}
                >
                  <option value="mp4">MP4</option>
                  <option value="mkv">MKV</option>
                </select>
              </div>

              <label className="check">
                <input type="checkbox" checked={draft.downloads.antivirusEnabled} onChange={(e) => patch('downloads', { antivirusEnabled: e.target.checked })} />
                {t('opt.antivirus')}
              </label>
              <div className="field">
                <label>{t('opt.antivirusPath')}</label>
                <FilePicker
                  value={draft.downloads.antivirusPath}
                  onChange={(value) => patch('downloads', { antivirusPath: value })}
                  onBrowse={() => void pickDir((path) => patch('downloads', { antivirusPath: path }), draft.downloads.antivirusPath)}
                />
              </div>
            </div>
          ) : null}

          {tab === 'connection' ? (
            <div className="stack">
              <div className="opt-grid2">
                <label className="field">
                  <span>{t('opt.preset')}</span>
                  <select className="input" value={draft.connection.preset} onChange={(e) => patch('connection', { preset: e.target.value as Options['connection']['preset'] })}>
                    {PRESETS.map((preset) => (
                      <option key={preset} value={preset}>
                        {t(`opt.preset.${preset}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>{t('options.maxConnections')}</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={32}
                    value={draft.connection.maxConnections}
                    style={{ direction: 'ltr', textAlign: 'end' }}
                    onChange={(e) => patch('connection', { maxConnections: Math.max(1, Math.min(32, Number(e.target.value) || 1)) })}
                  />
                </label>
              </div>

              <div className="opt-section-title">{t('opt.perHost')}</div>
              {draft.connection.perHost.map((entry, index) => (
                <div className="opt-category opt-category-host" key={`${entry.host}-${index}`}>
                  <input
                    className="input"
                    value={entry.host}
                    placeholder={t('opt.host')}
                    style={{ direction: 'ltr' }}
                    onChange={(e) =>
                      patch('connection', {
                        perHost: draft.connection.perHost.map((item, i) => (i === index ? { ...item, host: e.target.value } : item)),
                      })
                    }
                  />
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={32}
                    value={entry.max}
                    style={{ direction: 'ltr', textAlign: 'end' }}
                    onChange={(e) =>
                      patch('connection', {
                        perHost: draft.connection.perHost.map((item, i) =>
                          i === index ? { ...item, max: Math.max(1, Math.min(32, Number(e.target.value) || 1)) } : item,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="x-btn"
                    aria-label={t('common.remove')}
                    onClick={() => patch('connection', { perHost: draft.connection.perHost.filter((_, i) => i !== index) })}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn"
                onClick={() => patch('connection', { perHost: [...draft.connection.perHost, { host: '', max: 8 }] })}
              >
                {t('common.add')}
              </button>
            </div>
          ) : null}

          {tab === 'proxy' ? (
            <div className="stack">
              <div className="field">
                <label>{t('opt.proxyMode')}</label>
                <select className="input" value={draft.proxy.mode} onChange={(e) => patch('proxy', { mode: e.target.value as Options['proxy']['mode'] })}>
                  <option value="none">{t('opt.proxy.none')}</option>
                  <option value="system">{t('opt.proxy.system')}</option>
                  <option value="custom">{t('opt.proxy.custom')}</option>
                </select>
              </div>
              {PROXY_KINDS.map((kind) => (
                <div className="opt-proxy" key={kind}>
                  <div className="opt-section-title">{kind.toUpperCase()}</div>
                  <div className="opt-proxy-row">
                    <input
                      className="input"
                      value={draft.proxy[kind].host}
                      placeholder={t('opt.host')}
                      style={{ direction: 'ltr' }}
                      disabled={draft.proxy.mode !== 'custom'}
                      onChange={(e) => patch('proxy', { [kind]: { ...draft.proxy[kind], host: e.target.value } } as Partial<Options['proxy']>)}
                    />
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={65535}
                      value={draft.proxy[kind].port || ''}
                      placeholder={t('opt.port')}
                      style={{ direction: 'ltr', textAlign: 'end' }}
                      disabled={draft.proxy.mode !== 'custom'}
                      onChange={(e) => patch('proxy', { [kind]: { ...draft.proxy[kind], port: Number(e.target.value) || 0 } } as Partial<Options['proxy']>)}
                    />
                    <input
                      className="input"
                      value={draft.proxy[kind].username}
                      placeholder={t('opt.username')}
                      disabled={draft.proxy.mode !== 'custom'}
                      onChange={(e) => patch('proxy', { [kind]: { ...draft.proxy[kind], username: e.target.value } } as Partial<Options['proxy']>)}
                    />
                    <input
                      className="input"
                      type="password"
                      value={draft.proxy[kind].password}
                      placeholder={t('opt.password')}
                      disabled={draft.proxy.mode !== 'custom'}
                      onChange={(e) => patch('proxy', { [kind]: { ...draft.proxy[kind], password: e.target.value } } as Partial<Options['proxy']>)}
                    />
                  </div>
                </div>
              ))}
              <div className="note">{t('opt.proxyNote')}</div>
            </div>
          ) : null}

          {tab === 'logins' ? (
            <div className="stack">
              {draft.siteLogins.length === 0 ? <div className="hint">{t('opt.emptyList')}</div> : null}
              {draft.siteLogins.map((login, index) => (
                <div className="opt-category opt-login" key={`${login.host}-${index}`}>
                  <input
                    className="input"
                    value={login.host}
                    placeholder={t('opt.loginHost')}
                    style={{ direction: 'ltr' }}
                    onChange={(e) =>
                      patch('siteLogins', draft.siteLogins.map((item, i) => (i === index ? { ...item, host: e.target.value } : item)))
                    }
                  />
                  <input
                    className="input"
                    value={login.username}
                    placeholder={t('opt.username')}
                    onChange={(e) =>
                      patch('siteLogins', draft.siteLogins.map((item, i) => (i === index ? { ...item, username: e.target.value } : item)))
                    }
                  />
                  <input
                    className="input"
                    type="password"
                    value={login.password}
                    placeholder={t('opt.password')}
                    onChange={(e) =>
                      patch('siteLogins', draft.siteLogins.map((item, i) => (i === index ? { ...item, password: e.target.value } : item)))
                    }
                  />
                  <button
                    type="button"
                    className="x-btn"
                    aria-label={t('common.remove')}
                    onClick={() => patch('siteLogins', draft.siteLogins.filter((_, i) => i !== index))}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="btn"
                onClick={() => patch('siteLogins', [...draft.siteLogins, { host: '', username: '', password: '' }])}
              >
                {t('opt.addLogin')}
              </button>
            </div>
          ) : null}

          {tab === 'dialup' ? (
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={draft.dialup.autoConnect} onChange={(e) => patch('dialup', { autoConnect: e.target.checked })} />
                {t('opt.autoConnect')}
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.dialup.reconnect} onChange={(e) => patch('dialup', { reconnect: e.target.checked })} />
                {t('opt.reconnect')}
              </label>
              <label className="field">
                <span>{t('opt.connectionName')}</span>
                <input
                  className="input"
                  value={draft.dialup.connectionName}
                  style={{ direction: 'ltr' }}
                  onChange={(e) => patch('dialup', { connectionName: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{t('opt.retries')}</span>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={20}
                  value={draft.dialup.retries}
                  style={{ direction: 'ltr', textAlign: 'end' }}
                  onChange={(e) => patch('dialup', { retries: Math.max(0, Math.min(20, Number(e.target.value) || 0)) })}
                />
              </label>
            </div>
          ) : null}

          {tab === 'sounds' ? (
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={draft.sounds.enabled} onChange={(e) => patch('sounds', { enabled: e.target.checked })} />
                {t('opt.soundsEnabled')}
              </label>
              {(['started', 'completed', 'failed', 'queueDone'] as const).map((key) => (
                <div className="field" key={key}>
                  <label>{t(`opt.sound.${key}`)}</label>
                  <FilePicker
                    value={draft.sounds[key]}
                    onChange={(value) => patch('sounds', { [key]: value } as Partial<Options['sounds']>)}
                    onBrowse={() => void pickDir((path) => patch('sounds', { [key]: path } as Partial<Options['sounds']>), draft.sounds[key])}
                  />
                </div>
              ))}
              <div className="hint">{t('opt.soundsHint')}</div>
            </div>
          ) : null}

          {error ? <div className="note" style={{ color: '#ff8fa3' }}>{error}</div> : null}
        </div>
      </div>

      <div className="popup-foot">
        <span className="spacer" />
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );

  if (standalone) return panel;
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      {panel}
    </div>
  );
}
