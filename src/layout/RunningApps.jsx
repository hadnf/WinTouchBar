import { t } from '../i18n/index.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import fileIcon from '../assets/icon/file.svg';
import WheelPicker from '../components/WheelPicker';
import { runningAppsAlignments, runningAppsTemplate } from './actionWidgets';
import './RunningApps.css';

const REFRESH_INTERVAL = 1200;
const APP_FADE_DURATION = 180;
const APP_REORDER_DURATION = 180;
const alignmentOptions = Object.entries(runningAppsAlignments).map(([value, label]) => ({ value, label }));
const targetKey = ({ processId, handle }) => `${processId}:${handle}`;
const iconKey = ({ groupId, target }) => groupId ?? targetKey(target);
const scrollHorizontally = (event) => {
  if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
};
const groupByApp = (windows) => {
  const groups = new Map();
  for (const window of windows) {
    const key = window.groupId ?? window.target.processId;
    const group = groups.get(key) ?? [];
    group.push(window);
    groups.set(key, group);
  }
  return groups;
};

function updateApps(previous, groups, alignment, closedAt) {
  const existing = new Set(previous?.map(({ groupKey }) => groupKey));
  const retained = (previous ?? []).flatMap((app) => {
    const items = groups.get(app.groupKey);
    if (items) return [{ groupKey: app.groupKey, items }];
    if (closedAt === null) return [];
    return [{ ...app, closedAt: app.closedAt ?? closedAt }];
  });
  const added = Array.from(groups, ([groupKey, items]) => ({ groupKey, items }))
    .filter(({ groupKey }) => !existing.has(groupKey));
  return alignment === 'right' ? [...added, ...retained] : [...retained, ...added];
}

export default function RunningApps({ alignment = runningAppsTemplate.settings.alignment, context }) {
  const strip = useRef(null);
  const appRow = useRef(null);
  const positionsBeforeRemoval = useRef(null);
  const [appEntries, setAppEntries] = useState(null);
  const [icons, setIcons] = useState(new Map());
  const iconCache = useRef(new Map());
  const previousIconKeys = useRef(new Set());
  const [openApp, setOpenApp] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = !!context.active;
  const visible = context.visible ?? active;
  const { exiting, exitKey, onExitComplete } = context;
  const placeholder = context.preview ? t("Running Apps")
    : appEntries === null && (visible || exiting) ? t("Loading…") : null;

  useLayoutEffect(() => {
    if (!exitKey) return;
    const fade = strip.current.getAnimations().find(({ transitionProperty }) => transitionProperty === 'opacity');
    if (!fade) {
      onExitComplete(exitKey);
      return;
    }
    let disposed = false;
    const finish = () => { if (!disposed) onExitComplete(exitKey); };
    fade.finished.then(finish, finish);
    return () => { disposed = true; };
  }, [exitKey, onExitComplete]);

  useEffect(() => {
    if (!visible) {
      if (!exiting) {
        setOpenApp(null);
        setError('');
      }
      return;
    }

    let disposed = false;
    let timer;
    const refresh = async () => {
      try {
        const groups = groupByApp(await invoke('list_running_apps'));
        if (disposed) return;
        const closedAt = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? null : Date.now();
        setAppEntries((previous) => updateApps(previous, groups, alignment, closedAt));
        setOpenApp((current) => groups.has(current) ? current : null);
        const representatives = Array.from(groups.values(), ([window]) => window);
        const keys = new Set(representatives.map(iconKey));
        // Keep the previous icons available while closed apps fade out.
        const cached = new Map([...iconCache.current].filter(([key]) => keys.has(key) || previousIconKeys.current.has(key)));
        const missing = representatives.filter((window) => !cached.has(iconKey(window))).slice(0, 32);
        if (missing.length) {
          const targets = missing.map(({ target }) => target);
          const images = new Map(await invoke('get_running_app_icons', { targets }).catch(() => []));
          for (const item of missing) {
            const { target } = item;
            if (!images.has(target.handle)) continue;
            const bytes = images.get(target.handle);
            cached.set(iconKey(item), bytes ? `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` : null);
          }
        }
        if (!disposed) {
          iconCache.current = cached;
          previousIconKeys.current = keys;
          setIcons(cached);
        }
      } catch (error) {
        if (!disposed) setError(String(error));
      } finally {
        if (!disposed) timer = window.setTimeout(refresh, REFRESH_INTERVAL);
      }
    };
    refresh();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [visible, alignment, exiting]);

  const nextRemoval = (appEntries ?? []).reduce((earliest, { closedAt }) => closedAt === undefined
    ? earliest : Math.min(earliest, closedAt + APP_FADE_DURATION), Infinity);
  useEffect(() => {
    if (exiting || !Number.isFinite(nextRemoval)) return;
    const timer = window.setTimeout(() => {
      const row = appRow.current;
      if (!row) return;
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const movingItems = row.querySelectorAll(
          '.running-app-icon[data-closing="false"], .running-app-indicator[data-visible="true"]',
        );
        positionsBeforeRemoval.current = new Map(Array.from(movingItems, (item) => [
          item, item.getBoundingClientRect().left,
        ]));
      }
      setAppEntries((previous) => previous.filter(({ closedAt }) =>
        closedAt === undefined || closedAt + APP_FADE_DURATION > nextRemoval));
    }, Math.max(0, nextRemoval - Date.now()));
    return () => window.clearTimeout(timer);
  }, [exiting, nextRemoval]);

  useLayoutEffect(() => {
    const previous = positionsBeforeRemoval.current;
    if (!previous) return;
    positionsBeforeRemoval.current = null;
    for (const [item, left] of previous) {
      if (!item.isConnected) continue;
      item.getAnimations().find(({ id }) => id === 'running-app-reorder')?.cancel();
      const offset = left - item.getBoundingClientRect().left;
      if (Math.abs(offset) < 0.5) continue;
      const slide = item.animate(
        [{ transform: `translateX(${offset}px)` }, { transform: 'none' }],
        { duration: APP_REORDER_DURATION, easing: 'cubic-bezier(.2, .75, .25, 1)' },
      );
      slide.id = 'running-app-reorder';
    }
  }, [appEntries]);

  const expanded = (visible || exiting) &&
    appEntries?.find(({ groupKey, closedAt }) => groupKey === openApp && closedAt === undefined)?.items;
  const toggleWindow = async (target) => {
    if (!active || busy) return;
    setBusy(true);
    setError('');
    try {
      const focused = await invoke('toggle_running_app_window', { target });
      const key = targetKey(target);
      setAppEntries((current) => current.map((app) => ({
        ...app,
        items: app.items.map((item) => ({
          ...item,
          active: targetKey(item.target) === key ? focused : !focused && item.active,
        })),
      })));
      setOpenApp(null);
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const foregroundAppIndex = appEntries?.findIndex(({ items, closedAt }) =>
    closedAt === undefined && items.some((item) => item.active)) ?? -1;
  const previousIndicator = useRef({ index: 0, visible: false });
  const indicatorVisible = foregroundAppIndex >= 0;
  const indicatorIndex = indicatorVisible ? foregroundAppIndex : previousIndicator.current.index;
  const indicatorSliding = indicatorVisible && previousIndicator.current.visible && !positionsBeforeRemoval.current;
  useLayoutEffect(() => {
    previousIndicator.current = { index: indicatorIndex, visible: indicatorVisible };
  }, [indicatorIndex, indicatorVisible]);

  const apps = (appEntries ?? []).map(({ groupKey, items, closedAt }) => {
    const closing = closedAt !== undefined;
    const current = !closing && items.find((item) => item.active);
    const [{ target, title }] = items;
    const label = items.length === 1 ? title : t("{} ({} windows)", current?.title ?? title, items.length);
    return <button key={groupKey} type="button" className="running-app-icon" data-closing={closing}
      disabled={!active || busy || closing} aria-hidden={closing || undefined}
      title={label} aria-label={label} aria-current={current ? 'true' : undefined}
      aria-expanded={items.length > 1 ? openApp === groupKey : undefined} onClick={() => {
        setError('');
        if (items.length === 1) toggleWindow(target);
        else setOpenApp(groupKey);
      }}>
      <img alt="" src={icons.get(iconKey(items[0])) ?? fileIcon} />
      {items.length > 1 && <span className="running-app-count" aria-hidden="true">{items.length}</span>}
    </button>;
  });

  return <section ref={strip} className={['running-apps', context.className].filter(Boolean).join(' ')}
    style={{ gridColumn: context.gridColumn, '--running-app-fade-duration': `${APP_FADE_DURATION}ms` }}
    aria-label={t("Running Apps")} data-alignment={alignment} data-expanded={!!expanded} inert={exiting}>
    {expanded && <button type="button" className="running-app-close" aria-label={t("Close the window list")} disabled={!active}
      onClick={() => { setOpenApp(null); setError(''); }}>✕</button>}
    <div className="running-app-scroll running-app-list"
      onWheel={scrollHorizontally}>
      <div className="running-app-row" ref={appRow}>
        {placeholder ? <span className="running-app-empty">{placeholder}</span> : apps}
        {!context.preview && <span className="running-app-indicator" data-visible={indicatorVisible}
          data-sliding={indicatorSliding} style={{ '--running-app-index': indicatorIndex }} aria-hidden="true" />}
      </div>
    </div>
    {expanded && <div className="running-app-scroll running-app-window-list" key={openApp} onWheel={scrollHorizontally}>
      {expanded.map(({ target, title, active: foreground }) =>
        <button type="button" className="running-app-window" key={targetKey(target)} title={title}
          disabled={!active || busy} aria-current={foreground ? 'true' : undefined}
          onClick={() => toggleWindow(target)}>
          {title}
        </button>)}
    </div>}
    {error && <span className="running-app-error" role="status">{error}</span>}
  </section>;
}

export function RunningAppsEditor({ widget, onClose, busy, closing, errorMessage }) {
  const [alignment, setAlignment] = useState(widget.settings.alignment);
  return <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
    <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="running-apps-editor-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onClose({ alignment });
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !busy) { event.preventDefault(); onClose(); } }}>
      <h2 id="running-apps-editor-title">{t("Edit Running Apps")}</h2>
      <label className="widget-editor-field">
        <span>{t("Icon alignment")}</span>
        <WheelPicker label={t("Icon alignment")} value={alignment} disabled={busy} onChange={setAlignment}
          options={alignmentOptions} />
      </label>
      {errorMessage && <p role="alert">{errorMessage}</p>}
      <div className="layout-actions">
        <button type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
        <button type="submit" className="layout-done" disabled={busy}>{t("Apply")}</button>
      </div>
    </form>
  </div>;
}
