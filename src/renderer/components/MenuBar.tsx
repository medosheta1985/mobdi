import { useEffect, useRef, useState } from 'react';

import { t, type Lang } from '../i18n';
import { CheckIcon, ChevronRightIcon } from './Icons';

export interface ColumnVisibility {
  size: boolean;
  status: boolean;
  progress: boolean;
  speed: boolean;
}

interface MenuBarProps {
  language: Lang;
  theme: 'dark' | 'light';
  columns: ColumnVisibility;
  sidebarOpen: boolean;
  onAction: (action: string) => void;
}

interface MenuChild {
  label: string;
  action: string;
  checked?: boolean;
}

interface MenuEntry {
  kind: 'item' | 'sep';
  label?: string;
  action?: string;
  shortcut?: string;
  checked?: boolean;
  children?: MenuChild[];
}

export function MenuBar({ language, theme, columns, sidebarOpen, onAction }: MenuBarProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Closing waits a moment so crossing the gap to the dropdown never closes it. */
  const closeTimer = useRef<number | null>(null);

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      setOpen(null);
      setOpenSub(null);
    }, 180);
  };

  useEffect(() => () => cancelClose(), []);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpen(null);
        setOpenSub(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(null);
        setOpenSub(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const menus: { key: string; label: string; items: MenuEntry[] }[] = [
    {
      key: 'tasks',
      label: t('menu.tasks'),
      items: [
        { kind: 'item', label: t('menu.addUrl'), action: 'addUrl', shortcut: 'Ctrl+N' },
        { kind: 'item', label: t('menu.addBatch'), action: 'addBatch' },
        { kind: 'item', label: t('menu.grabber'), action: 'grabber' },
        { kind: 'item', label: t('menu.queueManager'), action: 'queueManager' },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.start'), action: 'start' },
        { kind: 'item', label: t('menu.stop'), action: 'stop' },
        { kind: 'item', label: t('menu.stopAll'), action: 'stopAll' },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.removeCompleted'), action: 'removeCompleted' },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.exit'), action: 'exit' },
      ],
    },
    {
      key: 'file',
      label: t('menu.file'),
      items: [
        { kind: 'item', label: t('menu.newDownload'), action: 'addUrl', shortcut: 'Ctrl+N' },
        { kind: 'item', label: t('menu.openFolder'), action: 'openFolder' },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.properties'), action: 'properties' },
      ],
    },
    {
      key: 'downloads',
      label: t('menu.downloads'),
      items: [
        { kind: 'item', label: t('menu.start'), action: 'start' },
        { kind: 'item', label: t('menu.stop'), action: 'stop' },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.refreshAddress'), action: 'refresh' },
        { kind: 'item', label: t('menu.remove'), action: 'remove' },
      ],
    },
    {
      key: 'view',
      label: t('menu.view'),
      items: [
        { kind: 'item', label: t('table.size'), action: 'col:size', checked: columns.size },
        { kind: 'item', label: t('table.status'), action: 'col:status', checked: columns.status },
        { kind: 'item', label: t('table.progress'), action: 'col:progress', checked: columns.progress },
        { kind: 'item', label: t('table.speed'), action: 'col:speed', checked: columns.speed },
        { kind: 'sep' },
        { kind: 'item', label: t('menu.categories'), action: 'toggle:sidebar', checked: sidebarOpen },
        { kind: 'sep' },
        {
          kind: 'item',
          label: t('menu.themes'),
          children: [
            { label: t('opt.theme.dark'), action: 'theme:dark', checked: theme === 'dark' },
            { label: t('opt.theme.light'), action: 'theme:light', checked: theme === 'light' },
          ],
        },
        {
          kind: 'item',
          label: t('menu.language'),
          children: [
            { label: t('lang.english'), action: 'lang:en', checked: language === 'en' },
            { label: t('lang.arabic'), action: 'lang:ar', checked: language === 'ar' },
          ],
        },
      ],
    },
    {
      key: 'help',
      label: t('menu.help'),
      items: [
        { kind: 'item', label: t('menu.helpItem'), action: 'help' },
        { kind: 'item', label: t('menu.checkUpdates'), action: 'checkUpdates' },
        { kind: 'item', label: t('menu.about'), action: 'about' },
      ],
    },
    {
      key: 'registration',
      label: t('menu.registration'),
      items: [
        { kind: 'item', label: t('menu.register'), action: 'register' },
        { kind: 'item', label: t('menu.registrationStatus'), action: 'regStatus' },
      ],
    },
  ];

  return (
    <div className="menubar" ref={barRef} onMouseEnter={cancelClose} onMouseLeave={scheduleClose}>
      {menus.map((menu) => (
        <div key={menu.key} className={`menu${open === menu.key ? ' open' : ''}`}>
          <button
            type="button"
            className="menu-trigger"
            aria-haspopup="menu"
            aria-expanded={open === menu.key}
            onMouseEnter={() => {
              // Like a classic Windows menu bar: the first menu opens on click,
              // then sliding over its neighbours switches without another click.
              if (!open) return;
              cancelClose();
              if (open !== menu.key) {
                setOpenSub(null);
                setOpen(menu.key);
              }
            }}
            onClick={() => {
              setOpenSub(null);
              setOpen((current) => (current === menu.key ? null : menu.key));
            }}
          >
            {menu.label}
          </button>
          {open === menu.key && (
            <div className="menu-pop" role="menu" onMouseEnter={cancelClose} onMouseLeave={scheduleClose}>
              {menu.items.map((item, index) =>
                item.kind === 'sep' ? (
                  <div key={`sep-${index}`} className="menu-sep" />
                ) : item.children ? (
                  <div key={`${item.label}-${index}`} className="menu-parent">
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      aria-haspopup="menu"
                      aria-expanded={openSub === item.label}
                      onClick={() => setOpenSub((current) => (current === item.label ? null : item.label ?? null))}
                    >
                      <span className="tick" />
                      <span>{item.label}</span>
                      <span className="menu-chevron">
                        <ChevronRightIcon size={11} />
                      </span>
                    </button>
                    {openSub === item.label ? (
                      <div className="menu-flyout" role="menu">
                        {item.children.map((child) => (
                          <button
                            key={child.action}
                            type="button"
                            role="menuitem"
                            className="menu-item"
                            onClick={() => {
                              setOpen(null);
                              setOpenSub(null);
                              onAction(child.action);
                            }}
                          >
                            <span className="tick">{child.checked ? <CheckIcon size={12} /> : null}</span>
                            <span>{child.label}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <button
                    key={`${item.action}-${index}`}
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setOpen(null);
                      setOpenSub(null);
                      if (item.action) onAction(item.action);
                    }}
                  >
                    <span className="tick">{item.checked ? <CheckIcon size={12} /> : null}</span>
                    <span>{item.label}</span>
                    {item.shortcut ? <span className="shortcut">{item.shortcut}</span> : null}
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
