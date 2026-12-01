import { useEffect, useState } from 'react';

import { bridgeOrigin } from '../api';
import type { GlobalStats, Settings } from '../api';
import { formatSpeed } from '../format';
import { t } from '../i18n';

interface StatusBarProps {
  stats: GlobalStats;
  settings: Settings;
  online: boolean;
  onToggleLimit: () => void;
  onLimitChange: (kbps: number) => void;
}

export function StatusBar({ stats, settings, online, onToggleLimit, onLimitChange }: StatusBarProps) {
  const [limit, setLimit] = useState(settings.limitKbps ? String(settings.limitKbps) : '');
  const port = bridgeOrigin.replace(/^https?:\/\//, '');

  useEffect(() => {
    setLimit(settings.limitKbps ? String(settings.limitKbps) : '');
  }, [settings.limitKbps]);

  const commit = () => {
    const value = Number(limit);
    onLimitChange(Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
  };

  return (
    <footer className="statusbar">
      <span className="txt">{stats.queueRunning ? t('status.running') : t('status.stopped')}</span>
      <span className="sb-sep2" />
      <span className="counters">
        <span>
          <b>{stats.active}</b> {t('status.active')}
        </span>
        <span>
          <b>{stats.queued}</b> {t('status.queued')}
        </span>
        <span>
          <b>{stats.paused}</b> {t('status.paused')}
        </span>
        <span>
          <b>{stats.done}</b> {t('status.done')}
        </span>
        <span>
          <b>{stats.total}</b> {t('status.total')}
        </span>
      </span>
      <span className={`bridge${online ? '' : ' offline'}`}>
        <span className="led" />
        {port}
        <span style={{ opacity: 0.6 }}>·</span>
        {online ? t('status.ready') : t('status.offline')}
      </span>
      <span className="sb-sep2" />
      <span className="limit-box">
        <button
          type="button"
          className={`limit-toggle${settings.limitEnabled ? ' on' : ''}`}
          onClick={onToggleLimit}
          title={t('options.limit')}
        >
          {settings.limitEnabled ? `${settings.limitKbps || 0} KB/s` : t('status.off')}
        </button>
        <span>{t('status.limit')}:</span>
        <input
          className="limit-input"
          value={limit}
          inputMode="numeric"
          aria-label={t('options.limitKbps')}
          onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ''))}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
          }}
        />
      </span>
      <span className="speed-live">
        {t('status.speed')}: <b>{formatSpeed(stats.speed)}</b>
      </span>
    </footer>
  );
}
