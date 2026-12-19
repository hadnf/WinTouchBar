import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { locale, t } from '../i18n';
import { jsonSettings, validPluginGrants } from './pluginDefinitions';
import { settingsPolicy } from './pluginRuntime';
import { PluginAction } from './PluginAction';
import { PluginPalette } from './PluginPalette';

function PluginPreview({ widget, gameActive, gameKnown }) {
  const [simulatedGame, setSimulatedGame] = useState(false);
  const [span, setSpan] = useState(widget.placement.span);
  const [menu, setMenu] = useState(null);
  const locked = simulatedGame || gameActive || !gameKnown;
  useEffect(() => { if (locked) setMenu(null); }, [locked]);
  const updateMenu = useCallback((owner, { items, title }) => {
    setMenu((current) => current?.owner === owner
      ? { ...current, revision: current.revision + 1, plugin: { ...current.plugin, palette: items, menuTitle: title } } : current);
  }, []);
  const context = {
    active: !locked, visible: true, gameKnown, gameActive: simulatedGame || gameActive,
    preview: true, interactivePreview: true, span, menuOwner: menu?.owner, menuOpen: !!menu && !locked,
    onOpenPalette: (plugin, { owner, onSelect }) => setMenu({ plugin, onSelect, owner, revision: 0 }),
    onUpdatePalette: updateMenu,
  };
  return <section className="plugin-editor-preview">
    <div className="layout-plugin-controls">
      <label><input type="checkbox" checked={simulatedGame} onChange={(event) => setSimulatedGame(event.target.checked)} />
        Simulate Game Mode</label>
      <label>Width <input type="number" min={widget.plugin.min} max={widget.plugin.max} value={span}
        onChange={(event) => {
          const value = event.target.valueAsNumber;
          if (Number.isInteger(value) && value >= widget.plugin.min && value <= widget.plugin.max) setSpan(value);
        }} /></label>
    </div>
    <div className="plugin-editor-preview-tile" style={{ width: `min(100%, ${Math.max(48, span * 34)}px)` }}>
      <PluginAction widget={{ ...widget, grants: [] }} context={context} />
    </div>
    {!locked && menu && <PluginPalette key={menu.revision} {...menu} onClose={() => setMenu(null)} />}
  </section>;
}

function CustomSettings({ plugin, settings, onChange }) {
  const frame = useRef(null);
  const [channel] = useState(() => crypto.randomUUID());
  const document = useMemo(() => `${settingsPolicy}
<script>
  let settings;
  let locale;
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
    Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  }
  window.touchBar = Object.freeze({
    get locale() { return locale; },
    getSettings: () => structuredClone(settings),
    setSettings(value) {
      settings = structuredClone(value);
      parent.postMessage({ channel: '${channel}', settings }, '*');
    }
  });
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.channel !== '${channel}' || locale !== undefined) return;
    locale = data.locale;
    settings = data.settings;
    dispatchEvent(new Event('touchbar-ready'));
  });
</script>${plugin.editor}`, [channel, plugin.editor]);
  useEffect(() => {
    const receive = (event) => {
      if (event.source === frame.current?.contentWindow && event.data?.channel === channel) {
        onChange(event.data.settings);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [channel, onChange]);
  return <iframe ref={frame} title={plugin.name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={document}
    onLoad={() => frame.current?.contentWindow?.postMessage({ channel, settings, locale }, '*')} />;
}

export function LocalPluginEditor({ widget, busy, closing, errorMessage, onClose, gameActive, gameKnown }) {
  const { plugin } = widget;
  const [settings, setSettings] = useState(widget.settings);
  const [grants, setGrants] = useState(() => validPluginGrants(plugin, widget.grants));
  const [preview, setPreview] = useState(false);
  const normalized = jsonSettings(settings);
  const set = (key, value) => setSettings((previous) => ({ ...previous, [key]: value }));

  return <div className="widget-editor-backdrop" data-closing={closing} inert={closing}>
    <form className="widget-editor local-plugin-editor" role="dialog" aria-modal="true" aria-labelledby="plugin-editor-title"
      onSubmit={(event) => { event.preventDefault(); if (!busy && normalized) onClose(normalized, grants); }}>
      <h2 id="plugin-editor-title">{plugin.name}</h2>
      {plugin.editor ? <CustomSettings plugin={plugin} settings={widget.settings} onChange={setSettings} /> :
        Object.entries(plugin.settingsFields).map(([key, { label, type, options, min, max, step }]) => (
          <label className="widget-editor-field" key={key}>
            <span>{label}</span>
            {type === 'select' ? <select disabled={busy} value={settings[key] ?? ''} required
              onChange={(event) => set(key, event.target.value)}>
              {!options.some(({ value }) => value === settings[key]) && <option value="" disabled />}
              {options.map(({ value, label }) => <option value={value} key={value}>{label}</option>)}
            </select> : type === 'boolean' ? <input type="checkbox" disabled={busy} checked={!!settings[key]}
              onChange={(event) => set(key, event.target.checked)} /> :
              <input type={type} value={settings[key] ?? ''} disabled={busy} min={min} max={max} step={step ?? 'any'}
                required={type === 'number'} onChange={(event) => set(key, type === 'number'
                  ? (event.target.value === '' ? '' : event.target.valueAsNumber) : event.target.value)} />}
          </label>
        ))}
      {plugin.permissions.length > 0 && <fieldset disabled={busy}>
        <legend>Plugin permissions</legend>
        {plugin.permissions.map((permission) => <label className="widget-editor-field" key={permission}>
          <span>{permission}</span>
          <input type="checkbox" checked={grants.includes(permission)} onChange={(event) => {
            setGrants(event.target.checked ? [...grants, permission] : grants.filter((item) => item !== permission));
          }} />
        </label>)}
      </fieldset>}
      {(!normalized || errorMessage) && <p role="alert">{errorMessage || t("Settings must be a JSON object no larger than 32 KB.")}</p>}
      <button type="button" disabled={busy} onClick={() => setPreview((open) => !open)}>
        {preview ? 'Close Preview' : 'Preview Action'}
      </button>
      {preview && normalized && !closing &&
        <PluginPreview widget={{ ...widget, settings: normalized }} gameActive={gameActive} gameKnown={gameKnown} />}
      <div className="layout-actions">
        <button type="button" onClick={() => onClose()} disabled={busy}>{t("Cancel")}</button>
        <button type="submit" className="layout-done" disabled={busy || !normalized}>{t("Apply")}</button>
      </div>
    </form>
  </div>;
}
