import { t } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import Button from '../components/Button';
import WheelPicker from '../components/WheelPicker';
import { windowMoveModes } from './actionWidgets';
import './MoveWindow.css';

const modeOptions = Object.entries(windowMoveModes).map(([value, label]) => ({ value, label }));
const actionLabels = {
  move: t("Move the active window to the touch bar’s display"),
  restore: t("Restore the moved window"),
  replace: t("Restore the previous window and move the active window"),
};

export function MoveWindowButton({ mode, context }) {
  const pending = useRef(false);
  const [status, setStatus] = useState({ action: 'move', target: null, recordId: null });
  const [icon, setIcon] = useState(null);
  const [error, setError] = useState('');
  const { handle, processId } = status.target ?? {};
  const iconKey = status.target ? `${processId}:${handle}` : null;

  useEffect(() => {
    if (!context.active || context.preview) return;
    let active = true;
    let unlisten;
    let request = 0;
    const readStatus = async () => {
      const current = ++request;
      try {
        const next = await invoke('get_move_window_status');
        if (active && current === request) {
          setStatus((previous) => (
            previous.action === next.action && previous.recordId === next.recordId ? previous : next
          ));
        }
      } catch (error) {
        console.error('Failed to read window placement status:', error);
      }
    };
    listen('move-window-status-changed', readStatus).then((stop) => {
      if (!active) {
        stop();
        return;
      }
      unlisten = stop;
      readStatus();
    }).catch((error) => console.error('Failed to subscribe to window placement updates:', error));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [context.active, context.preview]);

  useEffect(() => {
    if (!iconKey) return;
    let active = true;
    invoke('get_running_app_icons', { targets: [{ handle, processId }] }).then((icons) => {
      const bytes = icons[0]?.[1];
      if (!active || !bytes?.length) return;
      setIcon({ key: iconKey, url: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` });
    }).catch(() => { /* The window outline remains visible without an app icon. */ });
    return () => {
      active = false;
    };
  }, [handle, iconKey, processId]);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(''), 3000);
    return () => window.clearTimeout(timer);
  }, [error]);

  return <Button type="button" className={context.className} gridColumn={context.gridColumn}
    disabled={context.active === false || context.preview}
    aria-label={actionLabels[status.action]} title={error || actionLabels[status.action]}
    onClick={async () => {
      if (pending.current) return;
      pending.current = true;
      setError('');
      try {
        await invoke('toggle_foreground_window_placement', { mode, recordId: status.recordId });
      } catch (error) {
        setError(String(error));
      } finally {
        pending.current = false;
      }
    }}>
    {error ? <span role="status" aria-label={error}>{t("Unavailable")}</span> :
      <span className="move-window-art" data-action={status.action} aria-hidden="true">
        <span className="move-window-source" />
        <span className="move-window-arrows">
          {status.action !== 'restore' && <span className="move-window-arrow" />}
          {status.action !== 'move' && <span className="move-window-arrow move-window-arrow-left" />}
        </span>
        <span className="move-window-monitor">
          {status.target && (icon?.key === iconKey
            ? <img src={icon.url} alt="" draggable={false} />
            : <span className="move-window-fallback" />)}
        </span>
      </span>}
  </Button>;
}

export function MoveWindowEditor({ widget, onClose, busy, closing, errorMessage }) {
  const [mode, setMode] = useState(widget.settings.mode);
  return <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
    <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="move-window-editor-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onClose({ mode });
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !busy) { event.preventDefault(); onClose(); } }}>
      <h2 id="move-window-editor-title">{t("Edit Move Window")}</h2>
      <label className="widget-editor-field">
        <span>{t("Placement after moving")}</span>
        <WheelPicker label={t("Placement after moving")} value={mode} disabled={busy} onChange={setMode} options={modeOptions} />
      </label>
      <p>{t("Press again to restore the moved window to its original position. If another window is active, it will then be moved.")}</p>
      {errorMessage && <p role="alert">{errorMessage}</p>}
      <div className="layout-actions">
        <button type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
        <button type="submit" className="layout-done" disabled={busy}>{t("Apply")}</button>
      </div>
    </form>
  </div>;
}
