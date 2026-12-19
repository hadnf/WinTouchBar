import { t } from '../i18n/index.js';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import WheelPicker from '../components/WheelPicker';
import { captureHotkey, formatHotkey, normalizeHotkey, hotkeyModifiers, navigationIcons } from './hotkeyWidget';
import { defaultIconFor, normalizeOpenApp, normalizeOpenWebsite } from './actionWidgets';
import { renderWidget } from './widgetRegistry';

export default function ActionWidgetEditor({ widget, onClose, busy, closing, errorMessage }) {
  const [settings, setSettings] = useState(widget.settings);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [binding, setBinding] = useState(false);
  const isOpenApp = widget.type === 'open-app';
  const isOpenWebsite = widget.type === 'open-website';
  const defaultIcon = defaultIconFor(widget);
  const [liveChord, setLiveChord] = useState(null);
  const capture = useRef(null);
  const stopBinding = () => {
    capture.current = null;
    setBinding(false);
    setLiveChord(null);
  };
  useEffect(() => {
    window.addEventListener('blur', stopBinding);
    return () => window.removeEventListener('blur', stopBinding);
  }, []);
  const recordStep = (event) => {
    const current = capture.current;
    if (!current) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.nativeEvent.isComposing || busy) return;
    current.down.add(event.code || event.key);
    const step = captureHotkey(event);
    if (step) current.keys.add(step.key);
    hotkeyModifiers.forEach(([id], index) => {
      if ([event.ctrlKey, event.altKey, event.shiftKey, event.metaKey][index]) current.modifiers.add(id);
    });
    setLiveChord({
      keys: [...current.keys].slice(0, 12),
      modifiers: hotkeyModifiers.map(([id]) => id).filter((id) => current.modifiers.has(id)),
    });
  };
  const releaseStep = (event) => {
    const current = capture.current;
    if (!current) return;
    event.preventDefault();
    event.stopPropagation();
    current.down.delete(event.code || event.key);
    if (current.down.size || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if (!current.keys.size) {
      current.modifiers.clear();
      setLiveChord(null);
      return;
    }
    update({ steps: normalizeHotkey({ steps: [{
      keys: [...current.keys], modifiers: [...current.modifiers],
    }] }).steps });
    stopBinding();
  };
  const update = (changes) => setSettings((previous) => ({ ...previous, ...changes }));
  const pickApplication = async () => {
    setError('');
    setLoading(true);
    try {
      const path = await invoke('pick_application', { currentPath: settings.path || null });
      if (path) update({ path });
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };
  const loadIcon = async () => {
    setError('');
    setLoading(true);
    try {
      const chosen = await invoke('pick_widget_icon', { currentPath: settings.iconPath ?? null });
      if (!chosen) return;
      const icon = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([Uint8Array.from(chosen.bytes)], { type: chosen.mime }));
      });
      const image = new Image();
      image.src = icon;
      await image.decode();
      update({ icon, iconPath: chosen.path });
    } catch (error) {
      setError(t("Could not load the image. {}", error));
    } finally {
      setLoading(false);
    }
  };

  const displayedSteps = binding && liveChord ? [liveChord] : settings.steps;

  return (
    <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
      <form className="widget-editor" role="dialog" aria-modal="true" aria-labelledby="widget-editor-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || loading) return;
          if (isOpenWebsite) {
            const website = normalizeOpenWebsite(settings);
            if (settings.url.trim() && !website.url) {
              setError(t("Enter a website URL starting with http:// or https://."));
              return;
            }
            onClose(website);
          } else {
            onClose(isOpenApp ? normalizeOpenApp(settings) : normalizeHotkey(settings));
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) { event.preventDefault(); onClose(); }
        }}>
        <h2 id="widget-editor-title">{isOpenWebsite ? t("Set the website to open") : isOpenApp ? t("Set the app to open") : t("Edit Hotkey")}</h2>
        <div className="widget-editor-preview" inert>{renderWidget({ ...widget, settings }, {})}</div>
        {isOpenApp ? (
          <div className="widget-editor-field">
            <span>{t("App")}</span>
            <div className="widget-icon-selection">
              <button type="button" disabled={busy || loading} onClick={pickApplication}>{t("Choose an app…")}</button>
              <span className="widget-icon-filename" title={settings.path || undefined}>
                {settings.path ? settings.path.split(/[\\/]/).at(-1) : t("Not set")}
              </span>
            </div>
          </div>
        ) : isOpenWebsite ? (
          <label className="widget-editor-field">
            <span>URL</span>
            <input type="text" inputMode="url" spellCheck={false} disabled={busy}
              value={settings.url} placeholder="https://example.com"
              onChange={(event) => { update({ url: event.target.value }); setError(''); }} />
          </label>
        ) : <fieldset className="hotkey-steps" disabled={busy}>
          <legend>{t("Key input")}</legend>
          <button type="button" onKeyDown={recordStep} onKeyUp={releaseStep} onBlur={stopBinding}
            aria-pressed={binding}
            disabled={busy || loading}
            onClick={(event) => {
              event.currentTarget.focus();
              update({ steps: [] });
              setLiveChord(null);
              capture.current = { down: new Set(), keys: new Set(), modifiers: new Set() };
              setBinding(true);
            }}>
            {binding ? t("Waiting for keys…") : t("Record keys…")}
          </button>
          <div className="hotkey-key-display" role="status">
            {displayedSteps.map((step, index) => <kbd key={index}>{formatHotkey(step)}</kbd>)}
          </div>
        </fieldset>}
        <div className="widget-editor-field" data-inactive={settings.labelPosition === 'center'}>
          <span>{t("Icon image")}</span>
          <div className="widget-icon-selection">
            <button type="button" disabled={busy || loading || settings.labelPosition === 'center'} onClick={loadIcon}>{t("Choose an image…")}</button>
            <span className="widget-icon-filename" title={settings.iconPath ?? undefined}>
              {settings.iconPath?.split(/[\\/]/).at(-1) ??
                (settings.icon === defaultIcon || Object.hasOwn(navigationIcons, settings.icon) ? `${settings.icon}.svg` : t("Saved icon"))}
            </span>
            {settings.icon !== defaultIcon && <button type="button" disabled={busy || loading || settings.labelPosition === 'center'}
              onClick={() => update({ icon: defaultIcon, iconPath: null })}>{t('Reset icon')}</button>}
          </div>
        </div>
        <label className="widget-editor-field">
          <span>{t("Label")}</span>
          <input maxLength={40} value={settings.label} onChange={(event) => update({ label: event.target.value })} />
        </label>
        <label className="widget-editor-field">
          <span>{t("Label position")}</span>
          <WheelPicker label={t("Label position")} value={settings.labelPosition} disabled={busy}
            onChange={(labelPosition) => update({ labelPosition })} options={[
              { value: 'top', label: t("Top") }, { value: 'center', label: t("Center") }, { value: 'bottom', label: t("Bottom") },
            ]} />
        </label>
        {(error || errorMessage) && <p role="alert">{errorMessage || error}</p>}
        <div className="layout-actions">
          <button type="button" disabled={busy} onClick={() => onClose()}>{t("Cancel")}</button>
          <button type="submit" className="layout-done" disabled={busy || loading}>{t("Apply")}</button>
        </div>
      </form>
    </div>
  );
}
