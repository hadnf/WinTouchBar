import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { locale, t } from '../i18n';
import { useMediaStatus, useSystemUsage } from '../SystemStatusContext';
import { PluginSlider } from './PluginSlider';
import { PluginPaletteButton } from './PluginPalette';
import { isPaletteList, resolvePaletteItems } from './paletteItems';
import { normalizeDisplay, runtimeDocument } from './pluginRuntime';
import { requestPluginUrl } from './pluginRequests';
import { PluginTile } from './PluginTile';
import { jsonSettings } from './pluginDefinitions';

const noGrants = [];
const sharedSettingsEvent = 'touchbar-plugin-shared-settings';

const imageSource = (svg) => svg && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

function useAppearance() {
  const [scheme, setScheme] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setScheme(query.matches ? 'dark' : 'light');
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return scheme;
}

function PluginWorker({ script, snapshot, run, onMessage, bridge }) {
  const [channel] = useState(() => crypto.randomUUID());
  const [mounted, setMounted] = useState(run);
  const frame = useRef(null);
  const ready = useRef(false);
  const pendingEvents = useRef([]);
  const stopping = useRef(false);
  const sentSnapshot = useRef(null);
  const latest = useRef({ snapshot, run, onMessage });
  const deadline = useRef(null);
  const document = useMemo(() => runtimeDocument(script, channel), [script, channel]);
  const send = (data) => frame.current?.contentWindow?.postMessage({ ...data, channel }, '*');

  const stop = () => {
    clearTimeout(deadline.current);
    ready.current = false;
    pendingEvents.current = [];
    sentSnapshot.current = null;
    setMounted(false);
  };
  useLayoutEffect(() => {
    latest.current = { snapshot, run, onMessage };
    if (!mounted) {
      stopping.current = false;
      if (run) setMounted(true);
    } else if (!run && !stopping.current) {
      stopping.current = true;
      const cancelled = bridge.current.sliderPending;
      bridge.current.sliderPending = false;
      if (ready.current) {
        send({ kind: 'suspend', context: snapshot, cancelled });
        deadline.current = setTimeout(stop, 100);
      } else stop();
    } else if (run && ready.current && !stopping.current && sentSnapshot.current !== snapshot) {
      sentSnapshot.current = snapshot;
      send({ kind: 'update', context: snapshot });
    }
  }, [mounted, onMessage, run, snapshot]);

  useLayoutEffect(() => {
    const receive = (event) => {
      if (!frame.current || event.source !== frame.current.contentWindow || event.data?.channel !== channel) return;
      const data = event.data;
      if (data.kind === 'stopped' && stopping.current) {
        stop();
        return;
      }
      if (!latest.current.run || stopping.current) return;
      if (data.kind === 'ready' && !ready.current) {
        ready.current = true;
        sentSnapshot.current = latest.current.snapshot;
        send({ kind: 'initialize', context: sentSnapshot.current });
        for (const pending of pendingEvents.current) {
          if (latest.current.snapshot.interaction.enabled) send(pending);
        }
        pendingEvents.current = [];
        return;
      }
      if (data.kind === 'error' || ready.current) {
        const target = event.source;
        latest.current.onMessage(data, (response) => {
          if (frame.current?.contentWindow === target && latest.current.run && !stopping.current) {
            target.postMessage({ ...response, channel }, '*');
          }
        });
      }
    };
    window.addEventListener('message', receive);
    bridge.current.send = (data) => {
      if (!latest.current.run || stopping.current ||
          (!latest.current.snapshot.interaction.enabled && data.name !== 'cancel')) return;
      if (ready.current) send(data);
      else if (pendingEvents.current.length < 8) pendingEvents.current.push(data);
    };
    return () => {
      clearTimeout(deadline.current);
      bridge.current.send = null;
      window.removeEventListener('message', receive);
    };
  }, [bridge, channel]);

  return mounted && <iframe ref={frame} title="Plugin runtime" hidden sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={document} />;
}

export function PluginAction({ widget, context }) {
  if (!widget.plugin) return <PluginTile kind="indicator" context={context} title={widget.pluginId}
    display={{ title: t("Plugin not found") }} />;
  const span = context.span ?? widget.placement.span;
  if (span < widget.plugin.min || span > widget.plugin.max) {
    return <PluginTile kind="indicator" context={context} title={widget.plugin.name}
      display={{ title: widget.plugin.name, subtitle: 'Resize this action' }} />;
  }
  return <ConnectedPluginAction widget={widget} context={context} />;
}

function ConnectedPluginAction({ widget, context }) {
  const { plugin, settings, grants = noGrants, id } = widget;
  const paletteDefaults = useMemo(() => resolvePaletteItems(plugin.palette, settings), [plugin.palette, settings]);
  const [display, setDisplay] = useState({});
  const [menu, setMenu] = useState(null);
  const [sliderValue, setSliderValue] = useState(undefined);
  const [error, setError] = useState('');
  const sharedKey = `touchbar.plugin-settings:${plugin.packageId}`;
  const readSharedSettings = () => {
    try { return jsonSettings(JSON.parse(localStorage.getItem(sharedKey))) ?? {}; }
    catch { return {}; }
  };
  const [sharedSettings, setSharedSettings] = useState(readSharedSettings);
  const bridge = useRef({ send: null, sliderPending: false });
  const requests = useRef(new Map());
  const lastLog = useRef(0);
  const scheme = useAppearance();
  const usage = useSystemUsage();
  const media = useMediaStatus()?.metadata;
  const covered = context.mediaOpen || (context.menuOpen && context.menuOwner !== id) ||
    (context.sliderOpen && context.sliderOwner !== id);
  const visible = !!context.visible;
  const previewAllowed = !context.preview || context.interactivePreview;
  const enabled = !!context.active && !covered && previewAllowed && !error;
  const reason = context.gameActive ? 'gameMode' : !context.gameKnown && previewAllowed ? 'initializing' :
    !previewAllowed ? 'preview' : !visible ? 'hidden' : error ? 'error' :
    covered ? 'covered' : !enabled ? 'inactive' : null;
  const run = visible && !context.gameActive && context.gameKnown && previewAllowed && !error;
  const snapshot = useMemo(() => ({
    instanceId: id, locale, settings, settingsVersion: widget.settingsVersion, sharedSettings, permissions: grants,
    layout: { span: context.span ?? widget.placement.span },
    gameMode: { active: !!context.gameActive },
    interaction: { enabled, visible, reason },
    appearance: { scheme },
    profileId: grants.includes('profile.read') ? context.profileId : undefined,
    system: {
      ...(grants.includes('system.usage') && { usage: { cpu: usage.cpu ?? null, memory: usage.memory ?? null } }),
      ...(grants.includes('audio.read') && { audio: context.audioStatus ?? null }),
      ...(grants.includes('media.read') && { media: { playing: typeof context.playing === 'boolean' ? context.playing : null,
        title: typeof media?.title === 'string' ? media.title : '', artist: typeof media?.artist === 'string' ? media.artist : '' } }),
    },
    preview: !!context.preview,
  }), [context.audioStatus, context.gameActive, context.playing, context.preview, context.profileId, context.span,
    enabled, grants, id, media?.artist, media?.title, reason, scheme, settings, sharedSettings, usage.cpu, usage.memory,
    visible, widget.placement.span, widget.settingsVersion]);

  useLayoutEffect(() => {
    return () => {
      for (const controller of requests.current.values()) controller.abort();
      requests.current.clear();
    };
  }, [enabled, grants]);
  useEffect(() => {
    if (menu) context.onUpdatePalette?.(id, menu);
  }, [context.onUpdatePalette, id, menu]);
  useEffect(() => {
    if (!plugin.script || context.preview) return;
    const update = (event) => {
      if (event.detail === sharedKey) setSharedSettings(readSharedSettings());
    };
    window.addEventListener(sharedSettingsEvent, update);
    return () => window.removeEventListener(sharedSettingsEvent, update);
  }, [context.preview, plugin.script, sharedKey]);

  const onMessage = (message, send) => {
    switch (message.kind) {
      case 'display': {
        const next = normalizeDisplay(message.value);
        if (next) setDisplay((current) => ({ ...current, ...next }));
        break;
      }
      case 'menu':
        if (plugin.kind === 'menu' && isPaletteList(message.value, true)) {
          const title = typeof message.title === 'string' ? message.title.trim().slice(0, 64) : '';
          setMenu({ items: message.value, title });
        }
        break;
      case 'sharedSettings': {
        const value = enabled && jsonSettings(message.value);
        if (!value || context.preview) break;
        try {
          const stored = JSON.stringify(value);
          if (localStorage.getItem(sharedKey) === stored) break;
          localStorage.setItem(sharedKey, stored);
          window.dispatchEvent(new CustomEvent(sharedSettingsEvent, { detail: sharedKey }));
        } catch {
          console.warn(`[${plugin.id}] Could not save shared settings.`);
        }
        break;
      }
      case 'value':
        if (plugin.kind === 'slider' && Number.isFinite(message.value)) setSliderValue({ value: message.value });
        break;
      case 'error':
        if (typeof message.value === 'string') {
          console.warn(`[${plugin.id}]`, message.value.slice(0, 200));
          setError(t("Runtime error"));
        }
        break;
      case 'log':
        if (typeof message.value === 'string' && Date.now() - lastLog.current >= 250) {
          lastLog.current = Date.now();
          console.info(`[${plugin.id}]`, message.value.slice(0, 400));
        }
        break;
      case 'request': {
        if (!Number.isSafeInteger(message.id) || requests.current.has(message.id)) break;
        if (!enabled || requests.current.size >= 4) {
          send({ kind: 'response', id: message.id, error: 'Action inactive or request limit exceeded.' });
          break;
        }
        const controller = new AbortController();
        requests.current.set(message.id, controller);
        requestPluginUrl(message, grants, controller.signal).then(
          (value) => { if (!controller.signal.aborted) send({ kind: 'response', id: message.id, value }); },
          (error) => send({ kind: 'response', id: message.id, error: String(error).slice(0, 200) }),
        ).finally(() => {
          if (requests.current.get(message.id) === controller) requests.current.delete(message.id);
        });
        break;
      }
    }
  };
  const emit = (name, payload) => bridge.current.send?.({ kind: 'event', name, payload });
  const title = error || widget.displayLabel || plugin.name;
  const actionContext = { ...context, active: enabled };
  const iconSource = display.image !== undefined
    ? imageSource(plugin.images && Object.hasOwn(plugin.images, display.image) ? plugin.images[display.image] : null)
    : display.icon === undefined ? imageSource(plugin.iconSvg) : undefined;
  let tile;
  if (plugin.kind === 'slider') {
    tile = <PluginSlider widget={widget} context={actionContext}
      display={error ? { title: error } : display} iconSource={iconSource} externalValue={sliderValue}
      onGesture={(kind, payload) => {
        if (kind !== 'cancel' || run) bridge.current.sliderPending = kind === 'start' || kind === 'change';
        if (kind !== 'start') emit(kind, payload);
      }} />;
  } else if (plugin.kind === 'menu') {
    tile = <PluginPaletteButton plugin={{ ...plugin, name: error || display.title || title, icon: display.icon ?? plugin.icon }}
      context={actionContext} display={display} iconSource={iconSource}
      items={menu?.items ?? paletteDefaults} menuTitle={menu?.title} owner={id} textAllowed={grants.includes('text.insert')}
      onOpen={() => emit('menuOpen')} onSelect={(id) => emit('menuSelect', { id })} />;
  } else {
    tile = <PluginTile kind={plugin.kind} context={actionContext} title={title}
      display={{ icon: plugin.icon, ...display, ...(error && { title: error }) }}
      iconSource={iconSource}
      onTap={plugin.kind === 'button' && plugin.script ? () => emit('tap') : undefined}
      onLongPress={plugin.longPress ? () => emit('longPress') : undefined} />;
  }
  return <>
    {tile}
    {plugin.script && <PluginWorker key={plugin.script} script={plugin.script} snapshot={snapshot}
      run={run} bridge={bridge} onMessage={onMessage} />}
  </>;
}
